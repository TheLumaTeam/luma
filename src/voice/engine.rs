//! Helpers for locating local speech engines/model files and running engine
//! binaries.
//!
//! The STT and TTS providers shell out to locally installed binaries
//! (whisper.cpp's `whisper-cli`, Piper's `piper`). Everything here is about
//! finding those binaries and model files, and running short-lived processes
//! to completion or cancellation. No audio data ever leaves the machine.
#![allow(dead_code)] // part of the extensible voice platform API

use std::path::{Path, PathBuf};
use std::process::Stdio;

use crate::config::config_dir;

use super::error::{VoiceError, VoiceErrorKind};

/// The stable name of an executable, resolved on `PATH` (and a couple of
/// common install locations) so users don't have to configure a full path.
pub struct Engine {
    pub name: &'static str,
    /// Extra directories to search before falling back to PATH.
    pub hint_dirs: &'static [&'static str],
}

impl Engine {
    pub const WHISPER_CPP: Engine = Engine {
        name: "whisper-cli",
        hint_dirs: &["/opt/homebrew/bin", "/usr/local/bin"],
    };
    pub const PIPER: Engine = Engine {
        name: "piper",
        hint_dirs: &["/opt/homebrew/bin", "/usr/local/bin"],
    };

    /// Resolve to an absolute executable path, or `None` when not installed.
    pub fn resolve(&self) -> Option<PathBuf> {
        // An engine Luma installed itself (Settings > Voice) wins over system ones.
        let managed = self.managed_path();
        if managed.is_file() {
            return Some(managed);
        }
        for directory in self.hint_dirs {
            let candidate = Path::new(directory).join(self.name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        find_on_path(self.name)
    }

    /// Where Luma installs this engine for itself: a private environment, so
    /// nothing is added to the user's PATH.
    pub fn managed_path(&self) -> PathBuf {
        engines_dir()
            .join(self.name)
            .join(if cfg!(windows) { "Scripts" } else { "bin" })
            .join(if cfg!(windows) {
                format!("{}.exe", self.name)
            } else {
                self.name.to_owned()
            })
    }

    /// Resolve, or return a descriptive [`VoiceError`] telling the user how to
    /// install the engine.
    pub fn require(&self) -> Result<PathBuf, VoiceError> {
        self.resolve().ok_or_else(|| {
            VoiceError::engine_missing(format!(
                "{} is not installed. Install it (e.g. `brew install {}`) or add it to PATH.",
                self.display_name(),
                self.brew_name()
            ))
        })
    }

    pub fn display_name(&self) -> &str {
        self.name
    }

    fn brew_name(&self) -> &str {
        match self.name {
            "whisper-cli" => "whisper-cpp",
            "piper" => "piper",
            other => other,
        }
    }
}

/// Find an executable by name: the usual package-manager folders first (a GUI
/// app's PATH is short), then PATH.
pub fn find_program(name: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let extra = [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]
    .into_iter()
    .chain(home.map(|home| home.join(".local").join("bin")));
    for directory in extra {
        let candidate = directory.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    find_on_path(name)
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for directory in std::env::split_paths(&path) {
        let candidate = directory.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Root directory that holds downloaded or user-provided local models.
pub fn voice_data_dir() -> PathBuf {
    config_dir().join("voice")
}

/// Directory holding engines Luma installed itself, one folder per engine.
pub fn engines_dir() -> PathBuf {
    voice_data_dir().join("engines")
}

/// Directory for STT models (whisper.cpp `ggml-*.bin` files).
pub fn stt_model_dir() -> PathBuf {
    voice_data_dir().join("stt")
}

/// Directory for TTS voices (Piper `.onnx` + `.json` files).
pub fn tts_voice_dir() -> PathBuf {
    voice_data_dir().join("tts")
}

/// Find every `ggml-*.bin` file that looks like a whisper.cpp model inside a
/// directory (recursively, one level deep is typical).
pub fn discover_stt_models(root: &Path) -> Vec<PathBuf> {
    discover_models(root, |name| {
        name.starts_with("ggml-") && name.ends_with(".bin")
    })
}

/// Find every `.onnx` Piper voice file inside a directory. A Piper voice has a
/// matching `.onnx.json` config next to it, so look for those config files and
/// map back to the model.
pub fn discover_piper_voices(root: &Path) -> Vec<PathBuf> {
    discover_models(root, |name| name.ends_with(".onnx"))
}

fn discover_models(root: &Path, matches: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if !root.is_dir() {
        return found;
    }
    let mut stack = vec![root.to_path_buf()];
    // Bound recursion depth to avoid a pager over the whole filesystem.
    for _ in 0..2 {
        let mut next = Vec::new();
        for directory in std::mem::take(&mut stack) {
            let Ok(entries) = std::fs::read_dir(&directory) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    next.push(path);
                } else if let Some(name) = path.file_name().and_then(|n| n.to_str())
                    && matches(name)
                {
                    found.push(path);
                }
            }
        }
        stack = next;
        if stack.is_empty() {
            break;
        }
    }
    found.sort();
    found
}

/// Run a short-lived engine process to completion. `args` are the full
/// command-line including flags. Returns stdout bytes.
///
/// The process inherits a hidden stdin so engines that probe for intonations
/// will not misbehave, and stderr is captured for diagnostics on failure.
/// The most useful line of an engine's stderr: the last explicit `error`
/// line when there is one (engines often end with a long usage text), else the
/// last line.
fn failure_line(stderr: &str) -> &str {
    let lines: Vec<&str> = stderr
        .trim()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    lines
        .iter()
        .rev()
        .find(|line| line.to_ascii_lowercase().starts_with("error"))
        .or(lines.last())
        .copied()
        .unwrap_or("unknown error")
}

pub fn run_capture(executable: &Path, args: &[String]) -> Result<Vec<u8>, VoiceError> {
    let output = std::process::Command::new(executable)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|error| {
            VoiceError::new(
                VoiceErrorKind::EngineMissing,
                format!("failed to launch {}: {error}", executable.display()),
            )
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(VoiceError::new(
            VoiceErrorKind::Other,
            format!(
                "{} exited with {}: {}",
                executable.display(),
                output.status,
                failure_line(&stderr)
            ),
        ));
    }

    Ok(output.stdout)
}

/// Run an engine process in the background, returning a handle that can stop
/// it early (used for barge-in and cancellation). The child is spawned with a
/// detached stdio so the caller can kill it without a deadlock.
pub fn spawn_engine(executable: &Path, args: &[String]) -> Result<std::process::Child, VoiceError> {
    let child = std::process::Command::new(executable)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            VoiceError::new(
                VoiceErrorKind::EngineMissing,
                format!("failed to launch {}: {error}", executable.display()),
            )
        })?;
    Ok(child)
}

/// Kill a spawned engine process and wait so no zombie remains.
pub fn stop_engine(mut child: std::process::Child) {
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    #[test]
    fn failure_line_skips_trailing_usage_text() {
        let stderr =
            "error: model file not found ''\n\nusage: tool [options]\n  -h, --help  show help\n";
        assert_eq!(failure_line(stderr), "error: model file not found ''");
        assert_eq!(failure_line("one\ntwo"), "two");
        assert_eq!(failure_line(""), "unknown error");
    }

    use super::*;
    use std::fs;

    #[test]
    fn discover_stt_models_lists_models_recursively() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("ggml-base.bin"), b"\0").unwrap();
        fs::write(dir.path().join("readme.md"), b"").unwrap();
        fs::write(dir.path().join("sub").join("ggml-small.en.bin"), b"\0").unwrap();

        let models = discover_stt_models(dir.path());
        let names: Vec<_> = models
            .iter()
            .filter_map(|m| m.file_name().and_then(|n| n.to_str()))
            .collect();
        assert_eq!(names, vec!["ggml-base.bin", "ggml-small.en.bin"]);
    }

    #[test]
    fn discover_piper_voices_only_lists_onnx_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("en_US-lessac-medium.onnx"), b"\0").unwrap();
        fs::write(dir.path().join("en_US-lessac-medium.onnx.json"), b"{}").unwrap();
        fs::write(dir.path().join("notes.txt"), b"").unwrap();

        let voices = discover_piper_voices(dir.path());
        assert_eq!(voices.len(), 1);
        assert!(voices[0].to_string_lossy().ends_with(".onnx"));
    }

    #[test]
    fn missing_engine_produces_an_actionable_error() {
        let missing = Engine {
            name: "piper-not-installed-for-tests",
            hint_dirs: &[],
        };
        let error = missing.require().err().unwrap();
        assert_eq!(error.kind, VoiceErrorKind::EngineMissing);
        assert!(error.message.contains("Install"));
    }
}
