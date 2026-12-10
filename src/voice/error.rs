//! Voice subsystem error types.
//!
//! Voice errors are classified so clients can render actionable states
//! (missing model, device gone, provider not installed) instead of a generic
//! failure string.
#![allow(dead_code)] // part of the extensible voice platform API

use std::fmt;

/// A categorized error produced anywhere in the voice subsystem.
///
/// The `kind` drives UI messaging; the formatted `Display` carries the
/// human-readable detail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceError {
    pub kind: VoiceErrorKind,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceErrorKind {
    /// The engine binary (whisper.cpp, piper) is not installed or not on PATH.
    EngineMissing,
    /// A configured model or voice file does not exist / is invalid.
    ModelMissing,
    /// The audio device could not be opened or was disconnected.
    Device,
    /// Capturing from the microphone failed.
    Capture,
    /// Playback failed.
    Playback,
    /// Synthesis failed.
    Synthesis,
    /// Recognition failed.
    Recognition,
    /// The provider rejected its configuration.
    Configuration,
    /// An operation was requested while the resource was in use.
    Busy,
    /// The operation was cancelled (barge-in, user stop, session ended).
    Cancelled,
    /// Some other failure with a message.
    Other,
}

impl VoiceError {
    pub fn new(kind: VoiceErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    pub fn engine_missing(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::EngineMissing, message)
    }

    pub fn model_missing(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::ModelMissing, message)
    }

    pub fn device(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Device, message)
    }

    pub fn capture(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Capture, message)
    }

    pub fn playback(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Playback, message)
    }

    pub fn synthesis(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Synthesis, message)
    }

    pub fn recognition(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Recognition, message)
    }

    pub fn configuration(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Configuration, message)
    }

    pub fn busy(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Busy, message)
    }

    pub fn cancelled(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Cancelled, message)
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::new(VoiceErrorKind::Other, message)
    }

    pub fn is_cancelled(&self) -> bool {
        self.kind == VoiceErrorKind::Cancelled
    }
}

impl fmt::Display for VoiceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.message)
    }
}

impl std::error::Error for VoiceError {}

impl From<std::io::Error> for VoiceError {
    fn from(error: std::io::Error) -> Self {
        VoiceError::engine_missing(error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_errors_are_detectable() {
        assert!(VoiceError::cancelled("stop").is_cancelled());
        assert!(!VoiceError::synthesis("boom").is_cancelled());
    }

    #[test]
    fn error_kind_knows_its_category() {
        let error = VoiceError::model_missing("no model");
        assert_eq!(error.kind, VoiceErrorKind::ModelMissing);
    }
}
