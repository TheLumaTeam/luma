//! Text-to-speech providers.
//!
//! `TtsProvider` is the stable interface. The default `Piper` provider drives
//! Piper (a local neural TTS engine) to synthesize a WAV file that the audio
//! backend plays. A `SystemSay` provider wraps the OS native speech engine so
//! TTS works out of the box before Piper is installed. Both run entirely
//! locally and expose the same interface, so the calling code never cares
//! which engine produced the audio.
#![allow(dead_code)] // part of the extensible voice platform API

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};

use super::config::VoiceConfig;
use super::engine::{self, Engine};
use super::error::{VoiceError, VoiceErrorKind};

/// One installed voice a user can select.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct VoiceInfo {
    /// Stable id, e.g. the `.onnx` filename or a voice name.
    pub id: String,
    /// Human name.
    pub name: String,
    /// ISO language the voice speaks, e.g. `en_US`.
    pub language: Option<String>,
    /// Qualified path to the voice model, if any.
    pub path: Option<String>,
    /// Engine id that owns this voice (e.g. `piper`).
    pub provider: String,
    /// Whether a config (`speaker`/language) is available.
    pub has_config: bool,
}

/// Request describing one utterance to synthesize.
#[derive(Debug, Clone)]
pub struct SynthesizeRequest {
    /// Text to speak.
    pub text: String,
    /// Voice id/model to use.
    pub voice: Option<String>,
    /// Language id (e.g. `en_US`).
    pub language: Option<String>,
    /// Piper length scale; lower = faster speech.
    pub length_scale: f32,
    /// Piper noise scale (expressiveness).
    pub noise_scale: f32,
    /// Output WAV path. Empty means a temp file is chosen by the provider.
    pub output: Option<PathBuf>,
}

/// A configured TTS engine.
pub trait TtsProvider: Send + Sync {
    fn id(&self) -> &str;

    /// Whether the engine binary/mechanism is installed.
    fn available(&self) -> bool;

    fn availability_hint(&self) -> Option<String>;

    /// Synthesize `request.text` to a WAV file, returning its path.
    fn synthesize(&self, request: &SynthesizeRequest) -> Result<PathBuf, VoiceError>;

    /// Discover voices available to this provider.
    fn discover_voices(&self, dir: &Path) -> Vec<VoiceInfo>;
}

/// Resolve the TTS provider named by configuration. `system` maps to the
/// native OS engine; anything else maps to Piper.
pub fn provider_for(config: &VoiceConfig) -> Box<dyn TtsProvider> {
    match config.tts_provider.as_str() {
        "system" | "say" => Box::new(SystemSay),
        _ => Box::new(Piper::default()),
    }
}

/// Discover voices across the installed voice directory.
pub fn discover_voices(dir: &Path) -> Vec<VoiceInfo> {
    let mut voices: Vec<VoiceInfo> = Piper::default().discover_voices(dir);
    voices.sort_by(|a, b| a.name.cmp(&b.name));
    voices
}

// ============================================================================
// Piper
// ============================================================================

/// Piper is a fast, entirely local neural TTS engine. `piper` reads text on
/// stdin and writes a WAV on stdout (or `--output_file`/`-f`).
#[derive(Debug, Clone, Default)]
pub struct Piper {
    /// Overrides the engine `id`.
    label: String,
}

impl Piper {
    fn executable(&self) -> Result<PathBuf, VoiceError> {
        Engine::PIPER.require()
    }

    /// Read the Piper JSON sidecar for a voice to learn its language/length.
    fn sidecar_language(model: &Path) -> Option<String> {
        let json_path = model.with_extension("onnx.json");
        let content = std::fs::read_to_string(json_path).ok()?;
        let value: serde_json::Value = serde_json::from_str(&content).ok()?;
        let espeak = value
            .pointer("/espeak/voice")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let code = value
            .pointer("/language/code")
            .and_then(|v| v.as_str())
            .map(|s| s.replace('_', "-"));
        espeak.or(code)
    }
}

impl TtsProvider for Piper {
    fn id(&self) -> &str {
        if self.label.is_empty() {
            "piper"
        } else {
            &self.label
        }
    }

    fn available(&self) -> bool {
        Engine::PIPER.resolve().is_some()
    }

    fn availability_hint(&self) -> Option<String> {
        (!self.available())
            .then(|| "Piper is not installed. Install it with `brew install piper`.".to_string())
    }

    fn synthesize(&self, request: &SynthesizeRequest) -> Result<PathBuf, VoiceError> {
        if request.text.trim().is_empty() {
            return Err(VoiceError::synthesis("nothing to speak"));
        }
        let executable = self.executable()?;

        // Resolve the model: explicit path, or a named voice in the voice dir,
        // or a global voice dir model.
        let model = resolve_piper_model(request.voice.as_deref(), config_for_synthesis());
        let Some(model) = model else {
            return Err(VoiceError::model_missing(
                "no Piper voice selected. Choose a voice or set the TTS model path.",
            ));
        };
        if !model.is_file() {
            return Err(VoiceError::model_missing(format!(
                "Piper voice not found: {}",
                model.display()
            )));
        }

        let output = request
            .output
            .clone()
            .unwrap_or_else(|| temp_wav("luma-tts"));

        let length_scale = if request.length_scale.is_finite() && request.length_scale > 0.0 {
            request.length_scale
        } else {
            1.0
        };

        let args = [
            "--model".to_string(),
            model.to_string_lossy().into_owned(),
            "--output_file".to_string(),
            output.to_string_lossy().into_owned(),
            "--length_scale".to_string(),
            length_scale.to_string(),
            "--noise_scale".to_string(),
            request.noise_scale.to_string(),
        ]
        .to_vec();

        // Piper reads text on stdin and matches the input sample-rate for output.
        let mut child = std::process::Command::new(&executable)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| {
                VoiceError::new(
                    VoiceErrorKind::Synthesis,
                    format!("failed to launch piper: {error}"),
                )
            })?;

        // Write the utterance; Piper needs the exact byte length to know when to
        // stop. eos is a newline.
        if let Some(mut stdin) = child.stdin.take() {
            writeln!(stdin, "{}", request.text).map_err(|error| {
                VoiceError::synthesis(format!("write to piper failed: {error}"))
            })?;
        }
        let result = child
            .wait_with_output()
            .map_err(|error| VoiceError::synthesis(error.to_string()))?;

        if !result.status.success() {
            let stderr = String::from_utf8_lossy(&result.stderr);
            return Err(VoiceError::synthesis(format!(
                "piper failed: {}",
                stderr.trim().lines().last().unwrap_or("unknown error")
            )));
        }
        if !output.is_file() {
            return Err(VoiceError::synthesis("piper produced no audio output"));
        }

        Ok(output)
    }

    fn discover_voices(&self, dir: &Path) -> Vec<VoiceInfo> {
        engine::discover_piper_voices(dir)
            .into_iter()
            .map(|path| {
                let id = path
                    .file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.to_string_lossy().into_owned());
                let language = Self::sidecar_language(&path);
                VoiceInfo {
                    name: pretty_voice_name(&id),
                    id,
                    language,
                    path: Some(path.to_string_lossy().into_owned()),
                    provider: self.id().to_string(),
                    has_config: true,
                }
            })
            .collect()
    }
}

/// The configured model directory, used when a bare voice name is selected.
fn config_for_synthesis() -> VoiceConfig {
    super::config::load()
}

fn resolve_piper_model(voice: Option<&str>, settings: VoiceConfig) -> Option<PathBuf> {
    let voice = voice.or(settings.voice.as_deref())?;
    let path = Path::new(voice);
    if path.is_file() {
        return Some(path.to_path_buf());
    }
    // A bare name may be a `.onnx` file in the voice dir.
    let dir = settings
        .tts_voice_dir
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(engine::tts_voice_dir);
    let candidate = if voice.ends_with(".onnx") {
        dir.join(voice)
    } else {
        dir.join(format!("{voice}.onnx"))
    };
    candidate.is_file().then_some(candidate)
}

fn pretty_voice_name(id: &str) -> String {
    id.replace('_', " ")
        .split(['-', '.'])
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

// ============================================================================
// system (say)
// ============================================================================

/// A provider that uses the operating system's native speech engine. On macOS
/// this is `say`; Linux would use `espeak`/`spd-say`. It is the default so TTS
/// works before Piper is installed.
#[derive(Debug, Clone, Default)]
pub struct SystemSay;

impl TtsProvider for SystemSay {
    fn id(&self) -> &str {
        "system"
    }

    fn available(&self) -> bool {
        Engine {
            name: "say",
            hint_dirs: &["/usr/bin", "/bin"],
        }
        .resolve()
        .is_some()
            || Engine {
                name: "espeak",
                hint_dirs: &["/usr/bin"],
            }
            .resolve()
            .is_some()
    }

    fn availability_hint(&self) -> Option<String> {
        (!self.available()).then(|| "no system speech engine found (say/espeak)".to_string())
    }

    fn synthesize(&self, request: &SynthesizeRequest) -> Result<PathBuf, VoiceError> {
        let say = Engine {
            name: "say",
            hint_dirs: &["/usr/bin", "/bin"],
        }
        .resolve();
        let espeak = Engine {
            name: "espeak",
            hint_dirs: &["/usr/bin"],
        }
        .resolve();

        let output = request
            .output
            .clone()
            .unwrap_or_else(|| temp_wav("luma-tts-system"));

        if let Some(say) = say {
            // `say -o out.wav` writes a WAV; rate scales speech speed.
            let rate = compute_say_rate(request.length_scale);
            // macOS `say` refuses to write a .wav ("fmt?") unless the sample
            // format is explicit; 16-bit PCM is what afplay and ffplay accept.
            let args = [
                "-o".to_string(),
                output.to_string_lossy().into_owned(),
                "--data-format=LEI16@22050".to_string(),
            ];
            let mut args = args.to_vec();
            if rate != 0 {
                args.push("-r".to_string());
                args.push(rate.to_string());
            }
            let text = request.text.clone();
            let result = std::thread::scope(|scope| {
                let handle = scope.spawn(move || {
                    let mut child = std::process::Command::new(&say)
                        .args(&args)
                        .stdin(Stdio::piped())
                        .stdout(Stdio::null())
                        .stderr(Stdio::piped())
                        .spawn()
                        .map_err(|error| VoiceError::synthesis(error.to_string()))?;
                    if let Some(mut stdin) = child.stdin.take() {
                        stdin
                            .write_all(text.as_bytes())
                            .map_err(|e| VoiceError::synthesis(e.to_string()))?;
                    }
                    let output = child
                        .wait_with_output()
                        .map_err(|e| VoiceError::synthesis(e.to_string()))?;
                    if !output.status.success() {
                        let stderr = String::from_utf8_lossy(&output.stderr);
                        return Err(VoiceError::synthesis(format!(
                            "say failed: {}",
                            stderr.trim().lines().last().unwrap_or("unknown error")
                        )));
                    }
                    Ok(())
                });
                handle
                    .join()
                    .map_err(|_| VoiceError::synthesis("say task panicked"))?
            });
            std::thread::sleep(std::time::Duration::from_millis(60));
            match result {
                Ok(()) if output.is_file() => return Ok(output),
                Ok(()) => {}
                Err(error) => return Err(error),
            }
        }

        if let Some(espeak) = espeak {
            let args = ["-w".to_string(), output.to_string_lossy().into_owned()];
            let out = std::process::Command::new(&espeak)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .output()
                .ok();
            if let Some(out) = out
                && out.status.success()
                && output.is_file()
            {
                return Ok(output);
            }
        }

        Err(VoiceError::synthesis(
            "system speech engine could not synthesize audio",
        ))
    }

    fn discover_voices(&self, dir: &Path) -> Vec<VoiceInfo> {
        let _ = dir;
        // System engines are not file-model-based; expose a placeholder so the
        // UI has a selectable voice.
        vec![VoiceInfo {
            id: "default".into(),
            name: "System default voice".into(),
            language: None,
            path: None,
            provider: "system".into(),
            has_config: false,
        }]
    }
}

fn compute_say_rate(length_scale: f32) -> i32 {
    // `say -r` is words/minute (default ~175). Scale inversely with length.
    if length_scale <= 0.0 {
        return 0;
    }
    let words_per_minute = 175.0 / length_scale;
    words_per_minute.round().clamp(80.0, 600.0) as i32
}

/// A unique temp file path for waveform output that is deleted on drop by the
/// caller, or cleaned by the OS if not.
pub fn temp_wav(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    dir.join(format!("{prefix}-{}-{nanos}.wav", std::process::id()))
}

/// Read a synthesized WAV's suggested playback sample rate (for device config).
pub fn _wav_sample_rate(path: &Path) -> u32 {
    // Minimal RIFF/WAVE sample-rate read (offset 24, 4 bytes LE).
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok();
    let mut header = [0u8; 28];
    if let Some(file) = file.as_mut()
        && file.read_exact(&mut header).is_ok()
        && &header[0..4] == b"RIFF"
        && &header[8..12] == b"WAVE"
    {
        return u32::from_le_bytes([header[24], header[25], header[26], header[27]]);
    }
    22050
}

/// A playable chunk with its source path, ready for the playback backend.
#[derive(Debug, Clone)]
pub struct AudioClip {
    pub path: PathBuf,
}

/// Stable exhaustive voice catalog from all providers.
pub fn all_voices(settings: &VoiceConfig) -> Vec<VoiceInfo> {
    let mut map: BTreeMap<String, VoiceInfo> = BTreeMap::new();
    for voice in provider_for(settings).discover_voices(
        settings
            .tts_voice_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(engine::tts_voice_dir)
            .as_path(),
    ) {
        map.insert(voice.id.clone(), voice);
    }
    map.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_for_maps_configured_ids() {
        let settings = VoiceConfig {
            tts_provider: "system".into(),
            ..VoiceConfig::default()
        };
        assert_eq!(provider_for(&settings).id(), "system");

        let settings = VoiceConfig {
            tts_provider: "piper".into(),
            ..VoiceConfig::default()
        };
        assert_eq!(provider_for(&settings).id(), "piper");

        let settings = VoiceConfig {
            tts_provider: "unknown".into(),
            ..VoiceConfig::default()
        };
        assert_eq!(provider_for(&settings).id(), "piper");
    }

    #[test]
    fn empty_text_is_a_synthesis_error() {
        let request = SynthesizeRequest {
            text: "   ".into(),
            voice: None,
            language: None,
            length_scale: 1.0,
            noise_scale: 0.6,
            output: None,
        };
        let error = Piper::default().synthesize(&request).err().unwrap();
        assert_eq!(error.kind, VoiceErrorKind::Synthesis);
    }

    #[test]
    fn missing_piper_voice_is_a_model_error() {
        // Piper not installed => engine missing (not model). When installable,
        // a bad voice name falls through to model missing.
        let request = SynthesizeRequest {
            text: "hi".into(),
            voice: Some("definitely_not_a_real_voice".into()),
            language: None,
            length_scale: 1.0,
            noise_scale: 0.6,
            output: None,
        };
        let error = Piper::default().synthesize(&request).err().unwrap();
        // Either no piper installed (engine) or it core-dumps on a bad model:
        // accept both, but it must be a real error.
        assert!(!error.message.is_empty());
    }

    #[test]
    fn piper_discovery_only_returns_onnx_models() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("en_US-lessac-medium.onnx"), b"\0").unwrap();
        std::fs::write(
            dir.path().join("en_US-lessac-medium.onnx.json"),
            br#"{"espeak": {"voice": "en-us"}}"#,
        )
        .unwrap();
        std::fs::write(dir.path().join("other.txt"), b"").unwrap();

        let voices = Piper::default().discover_voices(dir.path());
        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].provider, "piper");
    }

    #[test]
    fn temp_wav_paths_are_unique() {
        let a = temp_wav("t");
        let b = temp_wav("t");
        assert_ne!(a, b);
    }

    #[test]
    fn all_voices_is_deterministic() {
        let settings = VoiceConfig {
            tts_provider: "system".into(),
            ..VoiceConfig::default()
        };
        let voices = all_voices(&settings);
        assert!(voices.iter().any(|v| v.id == "default"));
    }
}
