//! In-app downloads for speech models and voices.
//!
//! The catalog is a fixed, built-in list: a client can only ask for an entry by
//! id, never for an arbitrary URL or destination. Files are streamed to a
//! `.part` file next to their destination and renamed once complete, so a
//! cancelled or failed download never leaves something that looks installed.

use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

use super::config::VoiceConfig;
use super::engine;
use super::error::VoiceError;

const WHISPER: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DownloadKind {
    SttModel,
    TtsVoice,
    /// A speech engine program (Piper), installed into Luma's own folder.
    TtsEngine,
}

/// One downloadable item: every file lands in the kind's directory.
#[derive(Debug)]
pub struct Spec {
    pub id: &'static str,
    pub kind: DownloadKind,
    pub title: &'static str,
    pub description: &'static str,
    /// Approximate total size, used for progress when a server omits lengths.
    pub approx_bytes: u64,
    base_url: &'static str,
    files: &'static [&'static str],
}

const MB: u64 = 1_000_000;

pub const CATALOG: &[Spec] = &[
    Spec {
        id: "whisper-tiny.en",
        kind: DownloadKind::SttModel,
        title: "Whisper tiny (English)",
        description: "Fastest, least accurate. Good for quick commands.",
        approx_bytes: 78 * MB,
        base_url: WHISPER,
        files: &["ggml-tiny.en.bin"],
    },
    Spec {
        id: "whisper-base.en",
        kind: DownloadKind::SttModel,
        title: "Whisper base (English)",
        description: "Balanced speed and accuracy. Recommended to start.",
        approx_bytes: 148 * MB,
        base_url: WHISPER,
        files: &["ggml-base.en.bin"],
    },
    Spec {
        id: "whisper-small.en",
        kind: DownloadKind::SttModel,
        title: "Whisper small (English)",
        description: "More accurate, slower on older computers.",
        approx_bytes: 488 * MB,
        base_url: WHISPER,
        files: &["ggml-small.en.bin"],
    },
    Spec {
        id: "whisper-base",
        kind: DownloadKind::SttModel,
        title: "Whisper base (multilingual)",
        description: "Understands many languages.",
        approx_bytes: 148 * MB,
        base_url: WHISPER,
        files: &["ggml-base.bin"],
    },
    Spec {
        id: "engine-piper",
        kind: DownloadKind::TtsEngine,
        title: "Piper speech engine",
        description: "Needed to speak with the voices below. Installed privately for Luma with Python's pip; nothing is added to your PATH.",
        approx_bytes: 60 * MB,
        base_url: "",
        files: &[],
    },
    Spec {
        id: "piper-en_US-lessac-medium",
        kind: DownloadKind::TtsVoice,
        title: "Lessac (US English)",
        description: "Clear, neutral voice.",
        approx_bytes: 64 * MB,
        base_url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/",
        files: &["en_US-lessac-medium.onnx", "en_US-lessac-medium.onnx.json"],
    },
    Spec {
        id: "piper-en_US-amy-medium",
        kind: DownloadKind::TtsVoice,
        title: "Amy (US English)",
        description: "Warm, conversational voice.",
        approx_bytes: 64 * MB,
        base_url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/amy/medium/",
        files: &["en_US-amy-medium.onnx", "en_US-amy-medium.onnx.json"],
    },
    Spec {
        id: "piper-en_GB-alan-medium",
        kind: DownloadKind::TtsVoice,
        title: "Alan (British English)",
        description: "British voice.",
        approx_bytes: 64 * MB,
        base_url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alan/medium/",
        files: &["en_GB-alan-medium.onnx", "en_GB-alan-medium.onnx.json"],
    },
];

/// A catalog entry as shown to clients.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct DownloadInfo {
    pub id: String,
    pub kind: DownloadKind,
    pub title: String,
    pub description: String,
    pub size_bytes: u64,
    pub installed: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DownloadState {
    Downloading,
    Done,
    Failed,
    Cancelled,
}

pub fn find(id: &str) -> Option<&'static Spec> {
    CATALOG.iter().find(|spec| spec.id == id)
}

/// Where a kind of file is stored, honouring the user's configured folders.
pub fn directory(settings: &VoiceConfig, kind: DownloadKind) -> PathBuf {
    match kind {
        DownloadKind::SttModel => settings
            .stt_model_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(engine::stt_model_dir),
        DownloadKind::TtsVoice => settings
            .tts_voice_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(engine::tts_voice_dir),
        DownloadKind::TtsEngine => engine::engines_dir().join("piper"),
    }
}

impl Spec {
    pub fn is_installed(&self, dir: &Path) -> bool {
        if self.kind == DownloadKind::TtsEngine {
            return engine::Engine::PIPER.resolve().is_some();
        }
        self.files.iter().all(|file| dir.join(file).is_file())
    }

    fn url(&self, file: &str) -> String {
        format!("{}{}", self.base_url, file)
    }
}

pub fn list(settings: &VoiceConfig) -> Vec<DownloadInfo> {
    CATALOG
        .iter()
        .map(|spec| DownloadInfo {
            id: spec.id.into(),
            kind: spec.kind,
            title: spec.title.into(),
            description: spec.description.into(),
            size_bytes: spec.approx_bytes,
            installed: spec.is_installed(&directory(settings, spec.kind)),
        })
        .collect()
}

/// Download every file of `spec` into `dir`. `progress` receives the bytes
/// received so far and the best-known total.
pub async fn download(
    spec: &Spec,
    dir: &Path,
    cancel: &CancellationToken,
    mut progress: impl FnMut(u64, u64) + Send,
) -> Result<(), VoiceError> {
    if spec.kind == DownloadKind::TtsEngine {
        progress(0, spec.approx_bytes);
        return install_piper(dir, cancel).await;
    }
    tokio::fs::create_dir_all(dir).await.map_err(|error| {
        VoiceError::other(format!("Could not create {}: {error}", dir.display()))
    })?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| VoiceError::other(error.to_string()))?;

    let mut done = 0u64;
    let mut staged: Vec<(PathBuf, PathBuf)> = Vec::new();
    let result = async {
        for file in spec.files {
            let part = dir.join(format!("{file}.part"));
            let target = dir.join(file);
            let received = fetch(&client, &spec.url(file), &part, cancel, &mut |bytes| {
                progress(done + bytes, spec.approx_bytes.max(done + bytes))
            })
            .await;
            staged.push((part.clone(), target));
            done += received?;
        }
        Ok::<(), VoiceError>(())
    }
    .await;

    match result {
        Ok(()) => {
            // Only expose files once every part is complete.
            for (part, target) in &staged {
                tokio::fs::rename(part, target).await.map_err(|error| {
                    VoiceError::other(format!("Could not save {}: {error}", target.display()))
                })?;
            }
            Ok(())
        }
        Err(error) => {
            for (part, _) in &staged {
                let _ = tokio::fs::remove_file(part).await;
            }
            Err(error)
        }
    }
}

/// Run `program args...`, failing with the tail of its output. Dropped (and
/// so killed) when `cancel` fires.
async fn run_step(
    program: &Path,
    args: &[&std::ffi::OsStr],
    cancel: &CancellationToken,
) -> Result<(), VoiceError> {
    let child = tokio::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| {
            VoiceError::other(format!("Could not run {}: {error}", program.display()))
        })?;
    let output = tokio::select! {
        _ = cancel.cancelled() => return Err(VoiceError::cancelled("Install cancelled")),
        output = child.wait_with_output() => output
            .map_err(|error| VoiceError::other(format!("{} failed: {error}", program.display())))?,
    };
    if output.status.success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&output.stderr);
    let tail: Vec<&str> = text.lines().rev().take(4).collect();
    let tail = tail.into_iter().rev().collect::<Vec<_>>().join(" ");
    Err(VoiceError::other(format!(
        "{} exited with {}: {tail}",
        program.display(),
        output.status
    )))
}

/// Install Piper into its own virtual environment at `dir`, using `uv` when
/// it is available and Python's `venv` + `pip` otherwise.
async fn install_piper(dir: &Path, cancel: &CancellationToken) -> Result<(), VoiceError> {
    use std::ffi::OsStr;
    if let Some(parent) = dir.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|error| {
            VoiceError::other(format!("Could not create {}: {error}", parent.display()))
        })?;
    }
    // Start clean so a half-finished earlier attempt cannot look installed.
    let _ = tokio::fs::remove_dir_all(dir).await;

    let python = if cfg!(windows) {
        dir.join("Scripts").join("python.exe")
    } else {
        dir.join("bin").join("python")
    };
    let result = if let Some(uv) = engine::find_program("uv") {
        run_step(&uv, &[OsStr::new("venv"), dir.as_os_str()], cancel).await?;
        run_step(
            &uv,
            &[
                OsStr::new("pip"),
                OsStr::new("install"),
                OsStr::new("--python"),
                python.as_os_str(),
                OsStr::new("piper-tts"),
            ],
            cancel,
        )
        .await
    } else if let Some(system_python) = engine::find_program("python3") {
        run_step(
            &system_python,
            &[OsStr::new("-m"), OsStr::new("venv"), dir.as_os_str()],
            cancel,
        )
        .await?;
        run_step(
            &python,
            &[
                OsStr::new("-m"),
                OsStr::new("pip"),
                OsStr::new("install"),
                OsStr::new("--disable-pip-version-check"),
                OsStr::new("piper-tts"),
            ],
            cancel,
        )
        .await
    } else {
        Err(VoiceError::other(
            "Installing Piper needs Python 3 (or uv). Install one, then try again.",
        ))
    };
    if result.is_err() || !engine::Engine::PIPER.managed_path().is_file() {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
    result?;
    if engine::Engine::PIPER.managed_path().is_file() {
        Ok(())
    } else {
        Err(VoiceError::other(
            "Piper installed, but its `piper` program was not found.",
        ))
    }
}

/// Stream one URL into `part`, returning the bytes written.
async fn fetch(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    cancel: &CancellationToken,
    on_bytes: &mut (dyn FnMut(u64) + Send),
) -> Result<u64, VoiceError> {
    let response = tokio::select! {
        _ = cancel.cancelled() => return Err(VoiceError::cancelled("Download cancelled")),
        response = client.get(url).send() => response
            .map_err(|error| VoiceError::other(format!("Could not reach the download server: {error}")))?,
    };
    if !response.status().is_success() {
        return Err(VoiceError::other(format!(
            "The download server answered {} for {url}",
            response.status()
        )));
    }
    let expected = response.content_length();
    let mut file = tokio::fs::File::create(part).await.map_err(|error| {
        VoiceError::other(format!("Could not write {}: {error}", part.display()))
    })?;
    let mut stream = response.bytes_stream();
    let mut written = 0u64;
    loop {
        let chunk = tokio::select! {
            _ = cancel.cancelled() => return Err(VoiceError::cancelled("Download cancelled")),
            chunk = tokio::time::timeout(Duration::from_secs(30), stream.next()) => chunk
                .map_err(|_| VoiceError::other("The download stalled for 30 seconds"))?,
        };
        let Some(chunk) = chunk else { break };
        let chunk =
            chunk.map_err(|error| VoiceError::other(format!("Download interrupted: {error}")))?;
        file.write_all(&chunk).await.map_err(|error| {
            VoiceError::other(format!("Could not write {}: {error}", part.display()))
        })?;
        written += chunk.len() as u64;
        on_bytes(written);
    }
    file.flush()
        .await
        .map_err(|error| VoiceError::other(error.to_string()))?;
    if let Some(expected) = expected
        && expected != written
    {
        return Err(VoiceError::other(format!(
            "Download incomplete: received {written} of {expected} bytes"
        )));
    }
    if written == 0 {
        return Err(VoiceError::other("The download was empty"));
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_well_formed() {
        let mut ids = std::collections::HashSet::new();
        for spec in CATALOG {
            assert!(ids.insert(spec.id), "duplicate id {}", spec.id);
            if spec.kind == DownloadKind::TtsEngine {
                // Installed by a fixed command, never from a URL a client names.
                assert!(spec.files.is_empty() && spec.base_url.is_empty());
                continue;
            }
            assert!(spec.base_url.starts_with("https://") && spec.base_url.ends_with('/'));
            assert!(!spec.files.is_empty());
            for file in spec.files {
                assert!(
                    !file.contains(['/', '\\']) && !file.contains(".."),
                    "{file}"
                );
            }
        }
        assert!(find("whisper-base.en").is_some());
        assert!(find("../etc/passwd").is_none());
    }

    #[test]
    fn installed_needs_every_file_and_ignores_part_files() {
        let dir = tempfile::tempdir().unwrap();
        let voice = find("piper-en_US-lessac-medium").unwrap();
        assert!(!voice.is_installed(dir.path()));
        std::fs::write(dir.path().join("en_US-lessac-medium.onnx"), b"x").unwrap();
        std::fs::write(dir.path().join("en_US-lessac-medium.onnx.json.part"), b"x").unwrap();
        assert!(!voice.is_installed(dir.path()));
        std::fs::write(dir.path().join("en_US-lessac-medium.onnx.json"), b"x").unwrap();
        assert!(voice.is_installed(dir.path()));
    }

    #[test]
    fn list_reports_installed_state_in_the_configured_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("ggml-base.en.bin"), b"x").unwrap();
        let voices = tempfile::tempdir().unwrap();
        // Both folders are pointed at temp dirs so the real machine's
        // downloads can never change the result.
        let settings = VoiceConfig {
            stt_model_dir: Some(dir.path().to_string_lossy().into_owned()),
            tts_voice_dir: Some(voices.path().to_string_lossy().into_owned()),
            ..VoiceConfig::default()
        };
        let items = list(&settings);
        let installed: Vec<_> = items
            .iter()
            // The engine's state depends on this computer, not the folders.
            .filter(|item| item.installed && item.kind != DownloadKind::TtsEngine)
            .map(|item| item.id.as_str())
            .collect();
        assert_eq!(installed, ["whisper-base.en"]);
    }
}
