//! Voice preference persistence.
//!
//! These settings live in the main `config.toml` under a `[voice]` section so
//! Luma keeps one preferences file, the same convention as the model config.
//! Validation happens on load so a corrupt or stale section degrades to
//! defaults without losing unrelated configuration.

use serde::{Deserialize, Serialize};

/// The stored slice of Luma configuration owned by the voice subsystem.
///
/// Nullable fields mean "not yet chosen" and never overwrite a previously
/// saved value when a client saves partial settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "snake_case")]
pub struct VoiceConfig {
    /// STT engine: `whisper_cpp`.
    pub stt_provider: String,
    /// Path to a whisper.cpp `ggml-*.bin` model, or the name of an installed one.
    pub stt_model: Option<String>,
    /// Directory that holds installed STT models.
    pub stt_model_dir: Option<String>,
    /// Recognition language, e.g. `en`/`auto`.
    pub recognition_language: String,

    /// TTS engine: `piper` or `system`.
    pub tts_provider: String,
    /// Path to a Piper `.onnx` voice model.
    pub tts_model: Option<String>,
    /// Directory that holds installed TTS voices.
    pub tts_voice_dir: Option<String>,
    /// Selected Piper voice id (a `.onnx` file or a voice name).
    pub voice: Option<String>,
    /// Synthesis language, e.g. `en_US`.
    pub synthesis_language: String,
    /// Speech speed multiplier.
    pub speech_speed: f32,

    /// Selected audio input device (a stable device name).
    pub audio_input: Option<String>,
    /// Selected audio output device (a stable device name).
    pub audio_output: Option<String>,
}

impl Default for VoiceConfig {
    fn default() -> Self {
        Self {
            stt_provider: "whisper_cpp".into(),
            stt_model: None,
            stt_model_dir: None,
            recognition_language: "auto".into(),
            tts_provider: "system".into(),
            tts_model: None,
            tts_voice_dir: None,
            voice: None,
            synthesis_language: "en_US".into(),
            speech_speed: 1.0,
            audio_input: None,
            audio_output: None,
        }
    }
}

impl VoiceConfig {
    /// Merge a partial update into saved settings without clobbering existing
    /// values. `None` fields are ignored; `Some` values replace the current
    /// setting.
    pub fn apply(&mut self, update: &VoiceConfig) {
        macro_rules! replace {
            ($field:ident) => {
                if update.$field != VoiceConfig::default().$field {
                    self.$field = update.$field.clone();
                }
            };
        }
        replace!(stt_provider);
        replace!(recognition_language);
        replace!(tts_provider);
        replace!(synthesis_language);

        self.stt_model = update.stt_model.clone().or_else(|| self.stt_model.clone());
        self.stt_model_dir = update
            .stt_model_dir
            .clone()
            .or_else(|| self.stt_model_dir.clone());
        self.tts_model = update.tts_model.clone().or_else(|| self.tts_model.clone());
        self.tts_voice_dir = update
            .tts_voice_dir
            .clone()
            .or_else(|| self.tts_voice_dir.clone());
        self.voice = update.voice.clone().or_else(|| self.voice.clone());
        self.audio_input = update
            .audio_input
            .clone()
            .or_else(|| self.audio_input.clone());
        self.audio_output = update
            .audio_output
            .clone()
            .or_else(|| self.audio_output.clone());

        if update.speech_speed != VoiceConfig::default().speech_speed {
            self.speech_speed = update.speech_speed;
        }
    }

    /// Sanitize values that would otherwise produce confusing errors.
    pub fn normalize(&mut self) {
        if self.recognition_language.trim().is_empty() {
            self.recognition_language = "auto".into();
        }
        if self.synthesis_language.trim().is_empty() {
            self.synthesis_language = "en_US".into();
        }
        if !self.speech_speed.is_finite() || self.speech_speed <= 0.0 {
            self.speech_speed = 1.0;
        }
        if self.stt_provider.trim().is_empty() {
            self.stt_provider = "whisper_cpp".into();
        }
        if self.tts_provider.trim().is_empty() {
            self.tts_provider = "system".into();
        }
        // A chosen Piper voice means Piper speaks. Without this the voice
        // picker saved the name but macOS `say` kept talking.
        let has_voice = self
            .voice
            .as_deref()
            .is_some_and(|voice| !voice.trim().is_empty());
        if has_voice && matches!(self.tts_provider.as_str(), "system" | "say") {
            self.tts_provider = "piper".into();
        } else if !has_voice && self.tts_provider == "piper" && self.tts_model.is_none() {
            self.tts_provider = "system".into();
        }
    }
}

/// Read the voice settings from the on-disk config, merging any saved values
/// over the defaults.
pub fn load() -> VoiceConfig {
    let mut voice = crate::config::load_or_default()
        .map(|config| config.load_voice())
        .unwrap_or_default();
    voice.normalize();
    voice
}

/// Save voice settings into the on-disk config without touching anything else.
pub fn save(settings: &VoiceConfig) -> anyhow::Result<()> {
    let mut config = crate::config::load_or_default()?;
    config.set_voice(settings);
    crate::config::save(&config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_keeps_saved_values_when_update_is_partial() {
        let saved = VoiceConfig {
            stt_model: Some("model.bin".into()),
            recognition_language: "en".into(),
            ..VoiceConfig::default()
        };
        let mut updated = saved.clone();
        // A partial update (all defaults except a chosen language) must not
        // clear already-saved settings.
        let partial = VoiceConfig {
            recognition_language: "fr".into(),
            ..VoiceConfig::default()
        };
        updated.apply(&partial);
        assert_eq!(updated.stt_model.as_deref(), Some("model.bin"));
        assert_eq!(updated.recognition_language, "fr");
    }

    #[test]
    fn apply_overwrites_when_update_provides_a_value() {
        let mut config = VoiceConfig {
            voice: Some("old.onnx".into()),
            ..VoiceConfig::default()
        };
        let update = VoiceConfig {
            voice: Some("new.onnx".into()),
            ..VoiceConfig::default()
        };
        config.apply(&update);
        assert_eq!(config.voice.as_deref(), Some("new.onnx"));
    }

    #[test]
    fn normalize_fixes_bad_speed_and_empty_language() {
        let mut config = VoiceConfig {
            speech_speed: -3.0,
            recognition_language: " ".into(),
            synthesis_language: String::new(),
            ..VoiceConfig::default()
        };
        config.normalize();
        assert_eq!(config.speech_speed, 1.0);
        assert_eq!(config.recognition_language, "auto");
        assert_eq!(config.synthesis_language, "en_US");
    }
}
