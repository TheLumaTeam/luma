//! Live Voices: the local speech platform.
//!
//! Provides standalone speech-to-text (STT), text-to-speech (TTS), and a live
//! voice conversation loop that ties Luma's agent to the microphone and the
//! speaker. Everything runs locally:
//!
//! - **Audio**: `audio` provides capture, playback and device discovery.
//! - **STT**: `stt` defines `SttProvider` and the whisper.cpp backend.
//! - **TTS**: `tts` defines `TtsProvider`, plus Piper and system backends.
//! - **Live**: `live` orchestrates a continuous, interruptible session.
//! - **Config**: `config` persists providers, models, voices and devices.
//!
//! The core owns the pipeline; the CLI and desktop client both call into these
//! modules over the protocol and never re-implement speech.
#![allow(dead_code)] // extensible platform API: consumers use these selectively

pub mod audio;
pub mod config;
pub mod download;
pub mod engine;
pub mod error;
pub mod live;
pub mod stt;
pub mod tts;

pub use error::VoiceError;

/// A small, synchronous handle into the speech platform that protocols use to
/// answer voice requests with discrete results (list devices, catalog models,
/// transcribe a file, synthesize text) without a running session.
#[derive(Debug, Clone, Default)]
pub struct VoiceService;

impl VoiceService {
    pub fn new() -> Self {
        Self
    }

    /// The configured voice preferences (merged over defaults).
    pub fn config(&self) -> config::VoiceConfig {
        config::load()
    }

    /// Save voice preferences without touching other configuration.
    pub fn save_config(&self, settings: &config::VoiceConfig) -> anyhow::Result<()> {
        config::save(settings)
    }

    /// Enumerate input or output devices via the active audio backend.
    pub fn devices(&self, kind: audio::DeviceKind) -> Vec<audio::DeviceInfo> {
        audio::default_backend().list_devices(kind)
    }

    /// Scan the model/voice directories for installed STT models and TTS voices.
    pub fn catalog(&self) -> stt::ModelCatalog {
        stt::ModelCatalog::scan(&self.config())
    }

    /// Transcribe a recorded audio file with the configured STT provider.
    pub fn transcribe_file(
        &self,
        audio: &std::path::Path,
        model: Option<String>,
        language: Option<String>,
    ) -> Result<stt::Transcription, VoiceError> {
        let settings = self.config();
        let provider = stt::provider_for(&settings);
        let request = stt::TranscribeRequest {
            audio: audio.to_path_buf(),
            model: model.or(settings.stt_model),
            language: language.or_else(|| {
                if settings.recognition_language == "auto" {
                    None
                } else {
                    Some(settings.recognition_language.clone())
                }
            }),
            with_timestamps: true,
            max_len: None,
            threads: 4,
        };
        provider.transcribe(&request)
    }

    /// Synthesize `text` with the configured TTS provider and return the WAV path.
    pub fn synthesize(
        &self,
        text: &str,
        voice: Option<String>,
        output: Option<std::path::PathBuf>,
    ) -> Result<std::path::PathBuf, VoiceError> {
        let settings = self.config();
        let provider = tts::provider_for(&settings);
        let request = tts::SynthesizeRequest {
            text: text.to_string(),
            voice: voice.or(settings.voice.clone()),
            language: Some(settings.synthesis_language.clone()),
            length_scale: 1.0 / settings.speech_speed.max(0.1),
            noise_scale: 0.6,
            output,
        };
        provider.synthesize(&request)
    }
}
