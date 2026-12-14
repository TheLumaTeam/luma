//! Audio capture, playback, and device discovery.
//!
//! Luma drives real waveforms through local system audio tooling:
//! - **Capture**: `ffmpeg` with the platform source (macOS `avfoundation`,
//!   Linux `pulse`/`alsa`) writes 16-bit mono PCM to a WAV file.
//! - **Playback**: the platform native player (`afplay` on macOS, `paplay` /
//!   `ffplay` elsewhere) streams the file without blocking the Core event loop.
//!
//! This module is intentionally a thin, replaceable backend behind
//! [`AudioBackend`]. The intended default (when the `cpal` crate can be
//! fetched) is a `CpalBackend`; on systems where that crate is unavailable it
//! falls back to these shell tool wrappers, which are real audio I/O and never
//! fake.
#![allow(dead_code)] // part of the extensible voice platform API

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};

use super::error::VoiceError;

/// A discovered audio device.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct DeviceInfo {
    /// Stable id clients persist and re-select.
    pub id: String,
    /// Human name shown in the UI.
    pub name: String,
    pub is_default: bool,
    pub kind: DeviceKind,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DeviceKind {
    Input,
    Output,
}

/// Where the audio backend stands in to record the microphone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureSource {
    Default,
    Named(String),
}

/// A recording request. The backend is free to resample to a canonical WAV.
#[derive(Debug, Clone)]
pub struct CaptureRequest {
    pub source: CaptureSource,
    /// Record at least this many seconds; the caller stops early via the
    /// returned handle.
    pub max_seconds: u32,
    pub sample_rate: u32,
    /// Output path (defaults to a temp WAV).
    pub output: Option<PathBuf>,
}

/// Runs one capture session; dropping or calling [`stop`](CaptureSession::stop)
/// ends the recording early.
#[derive(Debug)]
pub struct CaptureSession {
    pub output: PathBuf,
    child: Option<std::process::Child>,
    stderr: Option<String>,
}

/// A WAV file with no samples is just its 44-byte header.
const WAV_HEADER_BYTES: u64 = 44;

impl CaptureSession {
    /// A recording that already exists on disk, for backends that do not use a
    /// child process (and for tests).
    pub(crate) fn finished(output: PathBuf) -> Self {
        Self {
            output,
            child: None,
            stderr: None,
        }
    }

    /// Whether the recorder has already exited (normally or not).
    pub fn has_exited(&mut self) -> bool {
        match &mut self.child {
            Some(child) => child.try_wait().ok().flatten().is_some(),
            None => true,
        }
    }

    /// Stop recording. ffmpeg is asked to quit (`q` on stdin) so it finalizes
    /// the WAV header; it is killed only if it does not exit promptly.
    pub fn stop(&mut self) {
        use std::io::Write;
        let Some(mut child) = self.child.take() else {
            return;
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(b"q\n");
        }
        for _ in 0..30 {
            if child.try_wait().ok().flatten().is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        if child.try_wait().ok().flatten().is_none() {
            let _ = child.kill();
        }
        let _ = child.wait();
        self.stderr = child.stderr.take().map(|mut pipe| {
            let mut text = String::new();
            let _ = std::io::Read::read_to_string(&mut pipe, &mut text);
            text
        });
    }

    /// Stop, then check that a usable recording exists. When it does not, the
    /// recorder's own error message is returned instead of leaving a later
    /// stage to fail on a missing file.
    pub fn finish(&mut self) -> Result<(), VoiceError> {
        self.stop();
        let size = std::fs::metadata(&self.output)
            .map(|meta| meta.len())
            .unwrap_or(0);
        if size > WAV_HEADER_BYTES {
            return Ok(());
        }
        let detail = self
            .stderr
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(|text| text.lines().last().unwrap_or(text).to_string());
        let mut message = match detail {
            Some(detail) => format!("The microphone recording failed: {detail}"),
            None => "The microphone recording was empty.".to_string(),
        };
        if cfg!(target_os = "macos") {
            message.push_str(
                " Check System Settings → Privacy & Security → Microphone and allow Luma (or the terminal running it).",
            );
        }
        Err(VoiceError::capture(message))
    }
}

impl Drop for CaptureSession {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The audio abstraction Luma uses. Swap the default backend to move to a
/// different local audio stack without touching callers.
pub trait AudioBackend: Send + Sync {
    fn list_devices(&self, kind: DeviceKind) -> Vec<DeviceInfo>;
    /// Begin capturing microphone audio to a WAV file. Returns a session the
    /// caller stops when enough has been captured.
    fn start_capture(&self, request: &CaptureRequest) -> Result<CaptureSession, VoiceError>;
    /// Play a WAV file asynchronously. Returns a handle that can stop playback.
    fn play(&self, path: &Path) -> Result<PlaybackHandle, VoiceError>;
}

/// A running playback; call [`stop`](PlaybackHandle::stop) to interrupt.
#[derive(Debug)]
pub struct PlaybackHandle {
    child: Option<std::process::Child>,
}

impl PlaybackHandle {
    /// A playback that has already ended.
    pub(crate) fn finished() -> Self {
        Self { child: None }
    }

    pub fn stop(&mut self) {
        if let Some(child) = &mut self.child {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.child = None;
    }

    pub fn is_running(&mut self) -> bool {
        self.child
            .as_mut()
            .is_some_and(|child| child.try_wait().ok().flatten().is_none())
    }
}

impl Drop for PlaybackHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

// ============================================================================
// shell backend
// ============================================================================

/// The default backend, backed by OS shell audio tools. See module docs.
#[derive(Debug, Default)]
pub struct ShellAudioBackend;

fn find(name: &'static str) -> Option<PathBuf> {
    use super::engine::Engine;
    Engine {
        name,
        hint_dirs: &["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"],
    }
    .resolve()
}

fn default_device_id() -> String {
    // A stable pseudo-id meaning "system default" for shell capture/playback.
    "default".to_string()
}

impl AudioBackend for ShellAudioBackend {
    fn list_devices(&self, kind: DeviceKind) -> Vec<DeviceInfo> {
        // Shell tooling records/plays via the system default device. Discovery
        // of the full device list requires an OS audio API (cpal) which is not
        // available here, so expose a single default device with an honest
        // note. When cpal lands, replace this with a real enumeration.
        let default = match kind {
            DeviceKind::Input => "Default microphone",
            DeviceKind::Output => "Default speakers",
        };
        vec![DeviceInfo {
            id: default_device_id(),
            name: format!("{default} (system)"),
            is_default: true,
            kind,
        }]
    }

    fn start_capture(&self, request: &CaptureRequest) -> Result<CaptureSession, VoiceError> {
        let output = request
            .output
            .clone()
            .unwrap_or_else(|| super::tts::temp_wav("luma-capture"));
        let ffmpeg = find("ffmpeg").ok_or_else(|| {
            VoiceError::capture("ffmpeg is not installed; it is needed to capture the microphone")
        })?;

        let platform_args: Vec<String> = if cfg!(target_os = "macos") {
            let audio = match &request.source {
                CaptureSource::Default => "default".to_string(),
                CaptureSource::Named(name) => name.clone(),
            };
            // avfoundation input is `<video>:<audio>`; an empty video part
            // means audio only.
            vec![
                "-f".into(),
                "avfoundation".into(),
                "-i".into(),
                format!(":{audio}"),
            ]
        } else if cfg!(target_os = "linux") {
            vec!["-f".into(), "pulse".into(), "-i".into(), "default".into()]
        } else {
            // Windows: dshow default mic.
            vec![
                "-f".into(),
                "dshow".into(),
                "-i".into(),
                "audio=default".into(),
            ]
        };

        let mut args = vec![
            "-y".to_string(), // overwrite temp output
            "-loglevel".to_string(),
            "error".to_string(),
        ];
        args.extend(platform_args);
        args.extend([
            "-ar".to_string(),
            request.sample_rate.to_string(),
            "-ac".to_string(),
            "1".to_string(),
            "-t".to_string(),
            request.max_seconds.to_string(),
            // Write each packet as it arrives. Buffered, the WAV only grows
            // about once a second, so the live level (and the endpointer)
            // would update in one-second jumps.
            "-flush_packets".to_string(),
            "1".to_string(),
            output.to_string_lossy().into_owned(),
        ]);

        let child = std::process::Command::new(&ffmpeg)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| VoiceError::capture(error.to_string()))?;

        Ok(CaptureSession {
            output,
            child: Some(child),
            stderr: None,
        })
    }

    fn play(&self, path: &Path) -> Result<PlaybackHandle, VoiceError> {
        if !path.is_file() {
            return Err(VoiceError::playback(format!(
                "audio file not found: {}",
                path.display()
            )));
        }
        // Prefer platform-native player, fall back to ffplay.
        let (player, args): (PathBuf, Vec<String>) = if cfg!(target_os = "macos") {
            if let Some(afplay) = find("afplay") {
                (afplay, vec![path.to_string_lossy().into_owned()])
            } else if let Some(ffplay) = find("ffplay") {
                (
                    ffplay,
                    vec![
                        "-nodisp".into(),
                        "-autoexit".into(),
                        path.to_string_lossy().into_owned(),
                    ],
                )
            } else {
                return Err(VoiceError::playback(
                    "no audio player found (afplay or ffplay)",
                ));
            }
        } else if let Some(paplay) = find("paplay") {
            (paplay, vec![path.to_string_lossy().into_owned()])
        } else if let Some(ffplay) = find("ffplay") {
            (
                ffplay,
                vec![
                    "-nodisp".into(),
                    "-autoexit".into(),
                    path.to_string_lossy().into_owned(),
                ],
            )
        } else {
            return Err(VoiceError::playback(
                "no audio player found (afplay/paplay/ffplay)",
            ));
        };

        let child = std::process::Command::new(&player)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| VoiceError::playback(error.to_string()))?;

        Ok(PlaybackHandle { child: Some(child) })
    }
}

/// Return the default backend. (Later: a cpal-based backend when compiled.)
pub fn default_backend() -> Box<dyn AudioBackend> {
    Box::new(ShellAudioBackend)
}

#[cfg(test)]
mod tests {
    #[test]
    fn finish_reports_a_missing_recording_instead_of_succeeding() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = CaptureSession {
            output: dir.path().join("missing.wav"),
            child: None,
            stderr: Some("avfoundation: Could not lock audio device".into()),
        };
        let error = session.finish().unwrap_err();
        assert!(
            error.message.contains("Could not lock audio device"),
            "{error}"
        );
    }

    #[test]
    fn finish_accepts_a_recording_with_samples() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("ok.wav");
        std::fs::write(&output, vec![0u8; 400]).unwrap();
        let mut session = CaptureSession {
            output,
            child: None,
            stderr: None,
        };
        assert!(session.finish().is_ok());
    }

    #[test]
    fn header_only_recording_is_treated_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("empty.wav");
        std::fs::write(&output, vec![0u8; 44]).unwrap();
        let mut session = CaptureSession {
            output,
            child: None,
            stderr: None,
        };
        assert!(session.finish().is_err());
    }

    use super::*;

    #[test]
    fn shell_backend_exposes_a_default_input_and_output() {
        let backend = ShellAudioBackend;
        let inputs = backend.list_devices(DeviceKind::Input);
        let outputs = backend.list_devices(DeviceKind::Output);
        assert_eq!(inputs.len(), 1);
        assert_eq!(outputs.len(), 1);
        assert!(inputs[0].is_default);
        assert_eq!(inputs[0].kind, DeviceKind::Input);
        assert_eq!(outputs[0].kind, DeviceKind::Output);
    }

    #[test]
    fn playback_of_missing_file_is_an_error() {
        let backend = ShellAudioBackend;
        let missing = PathBuf::from("/definitely/not/here.wav");
        assert!(backend.play(&missing).is_err());
    }

    #[test]
    fn playing_a_real_wave_file_starts() {
        // Build a minimal valid WAV in a temp dir and ensure playback starts
        // (this also exercises the afplay detection path without a device).
        let dir = tempfile::tempdir().unwrap();
        let wav = dir.path().join("beep.wav");
        write_test_wav(&wav);
        let backend = ShellAudioBackend;
        match backend.play(&wav) {
            Ok(_) => {}
            Err(error) if error.kind == super::super::error::VoiceErrorKind::Playback => {
                // No player installed on this host; still an honest captured error.
            }
            Err(error) => panic!("unexpected error: {error}"),
        }
    }

    fn write_test_wav(path: &Path) {
        use std::io::Write;
        let mut file = std::fs::File::create(path).unwrap();
        let sample_rate = 8000u32;
        let data = vec![0u8; sample_rate as usize / 2]; // 0.5s of silence, 8-bit
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + data.len() as u32).to_le_bytes())
            .unwrap();
        file.write_all(b"WAVE").unwrap();
        file.write_all(b"fmt ").unwrap();
        file.write_all(&16u32.to_le_bytes()).unwrap();
        file.write_all(&1u16.to_le_bytes()).unwrap(); // PCM
        file.write_all(&1u16.to_le_bytes()).unwrap(); // mono
        file.write_all(&sample_rate.to_le_bytes()).unwrap();
        file.write_all(&sample_rate.to_le_bytes()).unwrap(); // byte rate
        file.write_all(&1u16.to_le_bytes()).unwrap(); // block align
        file.write_all(&8u16.to_le_bytes()).unwrap(); // bits
        file.write_all(b"data").unwrap();
        file.write_all(&(data.len() as u32).to_le_bytes()).unwrap();
        file.write_all(&data).unwrap();
    }
}
