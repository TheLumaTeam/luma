//! Speech-to-text providers.
//!
//! `SttProvider` is the stable interface the rest of Luma uses. The default
//! implementation, `WhisperCpp`, drives whisper.cpp's `whisper-cli` over the
//! local WAV file produced by the audio backend. Providers are replaceable:
//! a different local engine implements the same trait.
#![allow(dead_code)] // part of the extensible voice platform API

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::config::VoiceConfig;
use super::engine::{self, Engine};
use super::error::VoiceError;

/// One recognized utterance with optional timing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Transcription {
    pub text: String,
    /// Recognized language when the engine reports one (`en`, `de`, ... ).
    pub language: Option<String>,
    /// Recognition status for the API.
    pub status: RecognitionStatus,
    /// Segment timestamps in seconds when available.
    pub segments: Vec<Segment>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecognitionStatus {
    Ok,
    NoSpeech,
    Error,
}

/// A time-stamped slice of a transcription.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// Everything a caller can ask the STT layer to configure for one job.
#[derive(Debug, Clone)]
pub struct TranscribeRequest {
    /// A local WAV (or other engine-supported) audio file.
    pub audio: PathBuf,
    /// Model path or name. `None` uses Luma's configured model.
    pub model: Option<String>,
    /// ISO recognition language, e.g. `en`; `auto` auto-detects.
    pub language: Option<String>,
    /// Whether to keep text-timestamps (whisper.cpp can emit VTT/SRT).
    pub with_timestamps: bool,
    /// Max length of the recognized text in characters, when the provider caps it.
    pub max_len: Option<usize>,
    /// Threads for inference; fewer on modest hardware.
    pub threads: usize,
}

/// A configured, ready-to-use STT engine. Implementations are cheap to build
/// and may be concurrent; heavy resources (models) load on demand.
pub trait SttProvider: Send + Sync {
    /// Stable provider id (e.g. `whisper_cpp`).
    fn id(&self) -> &str;

    /// Whether an engine binary is installed and usable right now.
    fn available(&self) -> bool;

    /// Human explanation of what is missing, for an unavailable provider.
    fn availability_hint(&self) -> Option<String>;

    /// Transcribe a complete utterance from a recorded audio file.
    fn transcribe(&self, request: &TranscribeRequest) -> Result<Transcription, VoiceError>;

    /// Discover STT models under a configured directory. Returns `id -> path`.
    fn discover_models(&self, dir: &Path) -> Vec<ModelInfo>;

    /// Validate that a model path/name is usable.
    fn validate_model(&self, model: &str, dir: &Path) -> Result<(), VoiceError>;
}

/// Minimal metadata about an installed STT model for UI listing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ModelInfo {
    pub id: String,
    pub path: String,
    /// `true` when the file looks like a whisper.cpp model.
    pub compatible: bool,
}

/// Resolve the provider named by configuration.
pub fn provider_for(config: &VoiceConfig) -> Box<dyn SttProvider> {
    match config.stt_provider.as_str() {
        "whisper_cpp" => Box::new(WhisperCpp::with_model_dir(
            config
                .stt_model_dir
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(engine::stt_model_dir),
        )),
        other => Box::new(WhisperCpp {
            label: other.to_string(),
            model_dir: config.stt_model_dir.as_ref().map(PathBuf::from),
        }),
    }
}

// ============================================================================
// whisper.cpp
// ============================================================================

/// The default STT provider, wrapping whisper.cpp's `whisper-cli`.
#[derive(Debug, Clone, Default)]
pub struct WhisperCpp {
    /// Overrides the engine `id` (used for unknown provider ids that still
    /// resolve to whisper.cpp under the hood).
    label: String,
    /// Where installed models live; bare model names resolve against it.
    model_dir: Option<PathBuf>,
}

/// Models in the order a default is chosen when none is selected: accurate
/// enough for conversation without being slow.
const PREFERRED_MODELS: &[&str] = &[
    "ggml-base.en.bin",
    "ggml-base.bin",
    "ggml-small.en.bin",
    "ggml-small.bin",
    "ggml-tiny.en.bin",
    "ggml-tiny.bin",
];

impl WhisperCpp {
    fn executable(&self) -> Result<PathBuf, VoiceError> {
        Engine::WHISPER_CPP.require()
    }

    pub fn with_model_dir(model_dir: PathBuf) -> Self {
        Self {
            label: String::new(),
            model_dir: Some(model_dir),
        }
    }

    /// The model file to run: the selected one (a path, or a name inside the
    /// model folder), otherwise the best installed one. Fails with an
    /// actionable error instead of letting whisper-cli fall back to a default
    /// path that does not exist.
    pub fn resolve_model(&self, requested: Option<&str>) -> Result<PathBuf, VoiceError> {
        let dir = self.model_dir.clone().unwrap_or_else(engine::stt_model_dir);
        if let Some(name) = requested.filter(|name| !name.trim().is_empty()) {
            let direct = Path::new(name);
            if direct.is_file() {
                return Ok(direct.to_path_buf());
            }
            let inside = dir.join(name);
            if inside.is_file() {
                return Ok(inside);
            }
            return Err(VoiceError::model_missing(format!(
                "The speech recognition model \"{name}\" was not found. Choose another or download one in Settings → Voice."
            )));
        }
        let installed = engine::discover_stt_models(&dir);
        for preferred in PREFERRED_MODELS {
            if let Some(found) = installed
                .iter()
                .find(|path| path.file_name().is_some_and(|name| name == *preferred))
            {
                return Ok(found.clone());
            }
        }
        installed.into_iter().min().ok_or_else(|| {
            VoiceError::model_missing(
                "No speech recognition model is installed. Open Settings → Voice and download one.",
            )
        })
    }
}

impl SttProvider for WhisperCpp {
    fn id(&self) -> &str {
        if self.label.is_empty() {
            "whisper_cpp"
        } else {
            &self.label
        }
    }

    fn available(&self) -> bool {
        Engine::WHISPER_CPP.resolve().is_some()
    }

    fn availability_hint(&self) -> Option<String> {
        (!self.available()).then(|| {
            "whisper.cpp is not installed. Install it with `brew install whisper-cpp`.".to_string()
        })
    }

    fn transcribe(&self, request: &TranscribeRequest) -> Result<Transcription, VoiceError> {
        let executable = self.executable()?;
        let audio = request.audio.to_string_lossy();

        if !request.audio.is_file() {
            return Err(VoiceError::recognition(format!(
                "audio file not found: {}",
                request.audio.display()
            )));
        }

        let model = self.resolve_model(request.model.as_deref())?;

        // whisper-cli writes JSON to `<output-file>.json`, not to stdout.
        let scratch = tempfile::Builder::new()
            .prefix("luma-stt-")
            .tempdir()
            .map_err(|error| {
                VoiceError::recognition(format!("could not create a temp folder: {error}"))
            })?;
        let output_base = scratch.path().join("result");

        let mut args: Vec<String> = vec![
            "--file".to_string(),
            audio.to_string(),
            "--model".to_string(),
            model.to_string_lossy().into_owned(),
            "--no-prints".to_string(),
            "--output-json".to_string(),
            "--output-file".to_string(),
            output_base.to_string_lossy().into_owned(),
            "--threads".to_string(),
            request.threads.to_string(),
        ];
        if let Some(language) = request.language.as_deref()
            && !language.is_empty()
            && language != "auto"
            && language != "auto=1"
        {
            args.push("--language".to_string());
            args.push(language.to_string());
        }
        if let Some(max_len) = request.max_len {
            args.push("--max-len".to_string());
            args.push(max_len.to_string());
        }

        engine::run_capture(&executable, &args)
            .map_err(|error| VoiceError::recognition(error.message))?;

        let json = std::fs::read(output_base.with_extension("json")).map_err(|error| {
            VoiceError::recognition(format!("whisper.cpp produced no transcript: {error}"))
        })?;
        parse_whisper_json(&json)
    }

    fn discover_models(&self, dir: &Path) -> Vec<ModelInfo> {
        engine::discover_stt_models(dir)
            .into_iter()
            .map(|path| ModelInfo {
                id: path
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.to_string_lossy().into_owned()),
                path: path.to_string_lossy().into_owned(),
                compatible: true,
            })
            .collect()
    }

    fn validate_model(&self, model: &str, dir: &Path) -> Result<(), VoiceError> {
        let candidate = Path::new(model);
        if candidate.is_file() {
            return Ok(());
        }
        // A bare name may live in the model directory.
        let in_dir = dir.join(model);
        if in_dir.is_file() {
            return Ok(());
        }
        Err(VoiceError::model_missing(format!(
            "whisper.cpp model not found at {model} (looked in {} and {})",
            candidate.display(),
            in_dir.display()
        )))
    }
}

/// Parse whisper.cpp's `--output-json` document into a [`Transcription`].
///
/// The doc has the shape `{"language": "en", "segments": [{"start":..,
/// "end":.., "text":..}]}`. Missing or malformed fields degrade gracefully.
fn parse_whisper_json(bytes: &[u8]) -> Result<Transcription, VoiceError> {
    let text = std::str::from_utf8(bytes).unwrap_or("");
    let value: serde_json::Value = serde_json::from_str(text).map_err(|error| {
        VoiceError::recognition(format!("whisper.cpp returned unreadable JSON: {error}"))
    })?;

    let mut full = String::new();
    let mut segments: Vec<Segment> = Vec::new();
    // whisper.cpp writes `transcription: [{offsets: {from, to} (ms), text}]`;
    // other engines use `segments: [{start, end (s), text}]`.
    let (list, whisper_cpp_shape) = match value.get("transcription").and_then(|s| s.as_array()) {
        Some(list) => (Some(list), true),
        None => (value.get("segments").and_then(|s| s.as_array()), false),
    };
    if let Some(list) = list {
        for item in list {
            let text = item
                .get("text")
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if text.is_empty() {
                continue;
            }
            let (start, end) = if whisper_cpp_shape {
                let offset = |key: &str| {
                    item.get("offsets")
                        .and_then(|o| o.get(key))
                        .and_then(|n| n.as_f64())
                        .unwrap_or(0.0)
                        / 1000.0
                };
                (offset("from"), offset("to"))
            } else {
                let start = item.get("start").and_then(|n| n.as_f64()).unwrap_or(0.0);
                (
                    start,
                    item.get("end").and_then(|n| n.as_f64()).unwrap_or(start),
                )
            };
            full.push_str(&text);
            full.push(' ');
            segments.push(Segment { start, end, text });
        }
    }
    let full = full.trim().to_string();

    let language = value
        .get("language")
        .or_else(|| value.get("result").and_then(|r| r.get("language")))
        .and_then(|l| l.as_str())
        .map(str::to_string);

    // No speech is a first-class soft failure.
    let has_segments = !segments.is_empty();
    let status = if !has_segments {
        RecognitionStatus::NoSpeech
    } else {
        RecognitionStatus::Ok
    };

    Ok(Transcription {
        text: full,
        language,
        status,
        segments,
    })
}

/// Aggregate voice model catalogs for UI consumption: STT models and TTS voices
/// grouped by configured provider.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct ModelCatalog {
    pub stt_models: Vec<ModelInfo>,
    pub tts_voices: Vec<super::tts::VoiceInfo>,
}

impl ModelCatalog {
    /// Scan the configured model/voice directories.
    pub fn scan(settings: &VoiceConfig) -> Self {
        let stt_dir = settings
            .stt_model_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(engine::stt_model_dir);
        let tts_dir = settings
            .tts_voice_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(engine::tts_voice_dir);

        let stt = provider_for(settings).discover_models(&stt_dir);
        Self {
            stt_models: stt,
            tts_voices: super::tts::discover_voices(&tts_dir),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_whisper_output_json() {
        let doc = br#"{
            "language": "en",
            "segments": [
                {"start": 0.0, "end": 1.1, "text": " Hello "},
                {"start": 1.1, "end": 2.3, "text": "world."}
            ]
        }"#;
        let transcription = parse_whisper_json(doc).unwrap();
        assert_eq!(transcription.text, "Hello world.");
        assert_eq!(transcription.language.as_deref(), Some("en"));
        assert_eq!(transcription.segments.len(), 2);
        assert_eq!(transcription.status, RecognitionStatus::Ok);
    }

    #[test]
    fn parses_the_whisper_cpp_json_shape() {
        let doc = br#"{
            "result": {"language": "en"},
            "transcription": [
                {"offsets": {"from": 0, "to": 1100}, "text": " Hello"},
                {"offsets": {"from": 1100, "to": 2300}, "text": " world."}
            ]
        }"#;
        let transcription = parse_whisper_json(doc).unwrap();
        assert_eq!(transcription.text, "Hello world.");
        assert_eq!(transcription.language.as_deref(), Some("en"));
        assert_eq!(transcription.segments[1].start, 1.1);
        assert_eq!(transcription.segments[1].end, 2.3);
    }

    #[test]
    fn no_installed_model_is_an_actionable_model_error() {
        let dir = tempfile::tempdir().unwrap();
        let provider = WhisperCpp::with_model_dir(dir.path().to_path_buf());
        let error = provider.resolve_model(None).unwrap_err();
        assert_eq!(
            error.kind,
            super::super::error::VoiceErrorKind::ModelMissing
        );
        assert!(error.message.contains("Settings → Voice"));
    }

    #[test]
    fn model_names_resolve_inside_the_model_folder_and_defaults_prefer_base() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["ggml-small.bin", "ggml-base.en.bin", "ggml-tiny.bin"] {
            std::fs::write(dir.path().join(name), b"\0").unwrap();
        }
        let provider = WhisperCpp::with_model_dir(dir.path().to_path_buf());
        assert_eq!(
            provider.resolve_model(Some("ggml-small.bin")).unwrap(),
            dir.path().join("ggml-small.bin")
        );
        assert_eq!(
            provider.resolve_model(None).unwrap(),
            dir.path().join("ggml-base.en.bin")
        );
        assert!(provider.resolve_model(Some("ggml-missing.bin")).is_err());
    }

    #[test]
    fn empty_results_are_no_speech_not_error() {
        let doc = br#"{"language": "en", "segments": []}"#;
        let transcription = parse_whisper_json(doc).unwrap();
        assert_eq!(transcription.text, "");
        assert_eq!(transcription.status, RecognitionStatus::NoSpeech);
    }

    #[test]
    fn malformed_json_is_a_recognition_error() {
        let transcription = parse_whisper_json(b"not json");
        assert!(
            matches!(transcription, Err(ref e) if e.kind == super::super::error::VoiceErrorKind::Recognition)
        );
    }

    #[test]
    fn provider_for_resolves_whisper_cpp() {
        let settings = VoiceConfig {
            stt_provider: "whisper_cpp".into(),
            ..VoiceConfig::default()
        };
        assert_eq!(provider_for(&settings).id(), "whisper_cpp");
    }

    #[test]
    fn validate_model_accepts_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let model = dir.path().join("ggml-base.bin");
        std::fs::write(&model, b"\0").unwrap();
        let provider = WhisperCpp::default();
        assert!(
            provider
                .validate_model(&model.to_string_lossy(), dir.path())
                .is_ok()
        );
    }

    #[test]
    fn validate_model_rejects_a_missing_model() {
        let dir = tempfile::tempdir().unwrap();
        let provider = WhisperCpp::default();
        assert!(
            provider
                .validate_model("ggml-ghost.bin", dir.path())
                .is_err()
        );
    }
}
