//! Live Conversation orchestration.
//!
//! `VoiceSession` ties the audio, STT and TTS backends together into a
//! continuous voice loop with turn-taking and barge-in:
//!
//! 1. Capture the microphone (unless muted).
//! 2. Speech detection / end-of-utterance.
//! 3. Transcribe the captured audio with the STT provider.
//! 4. Hand the transcript to an agent responder (the desktop/CLI provide the
//!    real model call).
//! 5. Synthesize the textual reply and play it back.
//!
//! Interruption (barge-in) is the key behavior: if the user speaks while Luma
//! is talking, the loop stops playback, cancels in-flight synthesis and
//! supersedes the obsolete response so no stale audio plays.
#![allow(dead_code)] // part of the extensible voice platform API

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc;

use super::audio::{AudioBackend, CaptureRequest, CaptureSession};
use super::error::VoiceError;
use super::stt::{RecognitionStatus, SttProvider, TranscribeRequest, Transcription};
use super::tts::TtsProvider;

/// A textual turn in the conversation, for display and audio.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Turn {
    pub role: Role,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
}

/// What the live loop is doing right now, emitted for the UI's session status
/// and the "actual audio activity" indicator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionPhase {
    Idle,
    Listening,
    Transcribing,
    Thinking,
    Speaking,
    Error,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SessionStatus {
    pub phase: SessionPhase,
    pub muted: bool,
    /// Live RMS/level as a 0..100 integer for a genuine activity waveform.
    pub activity: u8,
    pub message: Option<String>,
}

impl Default for SessionStatus {
    fn default() -> Self {
        Self {
            phase: SessionPhase::Idle,
            muted: false,
            activity: 0,
            message: None,
        }
    }
}

/// A request passed to the agent responder so it can return a text reply.
///
/// The responder receives the new user message plus the raw turn history and
/// returns the assistant's text. It is invoked from a worker task and must be
/// cancellable via the token so a barge-in can drop a slow response.
pub struct AgentTurn {
    pub transcript: String,
    pub history: Vec<Turn>,
    /// Set when the response is superseded; the responder should abort.
    pub cancel: tokio_util::sync::CancellationToken,
}

/// Settings for one live session run.
pub struct LiveSettings {
    pub stt: Arc<dyn SttProvider>,
    pub tts: Arc<dyn TtsProvider>,
    pub audio: Option<Arc<dyn AudioBackend>>,
    pub model: Option<String>,
    pub voice: Option<String>,
    pub recognition_language: Option<String>,
    pub audio_input: Option<String>,
    pub audio_output: Option<String>,
    /// Silence after speech before the loop considers an utterance finished.
    pub silence_timeout: Duration,
    /// Cap on a single utterance length.
    pub max_seconds: u32,
    /// Sample rate for capture.
    pub sample_rate: u32,
    /// TTS length scale (lower = faster).
    pub length_scale: f32,
}

impl LiveSettings {
    pub fn new(stt: Box<dyn SttProvider>, tts: Box<dyn TtsProvider>) -> Self {
        Self {
            stt: Arc::from(stt),
            tts: Arc::from(tts),
            audio: None,
            model: None,
            voice: None,
            recognition_language: None,
            audio_input: None,
            audio_output: None,
            silence_timeout: Duration::from_millis(1500),
            max_seconds: 20,
            sample_rate: 16000,
            length_scale: 1.0,
        }
    }
}

/// Controls a running voice session from a UI thread.
pub struct VoiceSession {
    state: Arc<tokio::sync::Mutex<SessionState>>,
    /// Status stream the UI reads for the waveform & phase.
    pub status_rx: mpsc::Receiver<SessionStatus>,
    /// Complete recognized turns, for the live transcript.
    pub turns_rx: mpsc::Receiver<Turn>,
}

struct SessionState {
    muted: bool,
    run_cancel: tokio_util::sync::CancellationToken,
    /// Cancel for the current turn (speech/agent/tts), superseded on barge-in.
    turn_cancel: tokio_util::sync::CancellationToken,
    history: Vec<Turn>,
    /// The phase last reported, so a mute change can be announced at once.
    phase: std::cell::Cell<SessionPhase>,
    status_tx: mpsc::Sender<SessionStatus>,
}

impl SessionState {
    /// Mute or unmute and tell the client immediately, instead of waiting for
    /// the next phase change.
    fn apply_mute(&mut self, muted: bool) {
        if self.muted == muted {
            return;
        }
        self.muted = muted;
        let _ = self.status_tx.try_send(SessionStatus {
            phase: self.phase.get(),
            muted,
            activity: 0,
            message: None,
        });
    }
}

impl VoiceSession {
    /// Begin a session. All audio and inference run on a dedicated worker
    /// thread so the Electron renderer / CLI event loop is never blocked.
    pub fn start(
        settings: LiveSettings,
        responder: impl Fn(AgentTurn) -> Vec<String> + Send + Sync + 'static,
    ) -> Self {
        let run_cancel = tokio_util::sync::CancellationToken::new();
        let turn_cancel = run_cancel.child_token();
        let (status_tx, status_rx) = mpsc::channel(16);
        let (turns_tx, turns_rx) = mpsc::channel(64);
        let state = Arc::new(tokio::sync::Mutex::new(SessionState {
            muted: false,
            run_cancel: run_cancel.clone(),
            turn_cancel,
            history: Vec::new(),
            phase: std::cell::Cell::new(SessionPhase::Listening),
            status_tx: status_tx.clone(),
        }));

        // This VoiceSession owns a Runtime handle by being designed for an
        // async runtime, but the actual audio/inference work runs on blocking
        // OS threads via spawn_blocking so nothing holds the runtime hostage.
        let worker_settings = settings;
        let worker_state = state.clone();
        let worker_status_tx = status_tx.clone();
        let worker_turns_tx = turns_tx.clone();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("voice runtime");
            runtime.block_on(run_loop(
                worker_settings,
                worker_state,
                worker_status_tx,
                worker_turns_tx,
                responder,
            ));
        });

        Self {
            state,
            status_rx,
            turns_rx,
        }
    }

    pub async fn set_muted(&self, muted: bool) {
        self.state.lock().await.apply_mute(muted);
    }

    pub async fn is_muted(&self) -> bool {
        self.state.lock().await.muted
    }

    pub async fn interrupt(&self) {
        let token = self.state.lock().await.turn_cancel.clone();
        token.cancel();
    }

    pub async fn stop(&self) {
        let cancel = self.state.lock().await.run_cancel.clone();
        cancel.cancel();
    }

    /// A lightweight handle that can stop/mute/interrupt a running session even
    /// after this `VoiceSession`'s receiver streams have been moved elsewhere.
    pub fn controller(&self) -> VoiceController {
        VoiceController {
            state: self.state.clone(),
        }
    }
}

/// A control-only view of a running voice session.
#[derive(Clone)]
pub struct VoiceController {
    state: Arc<tokio::sync::Mutex<SessionState>>,
}

impl VoiceController {
    pub async fn set_muted(&self, muted: bool) {
        self.state.lock().await.apply_mute(muted);
    }

    pub async fn is_muted(&self) -> bool {
        self.state.lock().await.muted
    }

    pub async fn interrupt(&self) {
        let token = self.state.lock().await.turn_cancel.clone();
        token.cancel();
    }

    pub async fn stop(&self) {
        let cancel = self.state.lock().await.run_cancel.clone();
        cancel.cancel();
    }

    /// Wait until the run loop observes the stop.
    pub async fn finish(self) {
        self.stop().await;
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

async fn status(state: &SessionState, phase: SessionPhase, activity: u8) -> SessionStatus {
    state.phase.set(phase);
    SessionStatus {
        phase,
        muted: state.muted,
        activity,
        message: None,
    }
}

/// Sends a status update. The session lock is released before waiting for room
/// in the channel: holding it there stalls `stop`, `mute` and `interrupt`
/// whenever nobody is reading statuses. A stop also ends the wait.
async fn report(
    state: &tokio::sync::Mutex<SessionState>,
    status_tx: &mpsc::Sender<SessionStatus>,
    phase: SessionPhase,
    activity: u8,
    message: Option<String>,
) {
    let (muted, cancelled) = {
        let guard = state.lock().await;
        (guard.muted, guard.run_cancel.clone())
    };
    let update = SessionStatus {
        phase,
        muted,
        activity,
        message,
    };
    tokio::select! {
        _ = status_tx.send(update) => {}
        _ = cancelled.cancelled() => {}
    }
}

/// How long a spoken question waits for the model before the session moves on.
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(90);

async fn run_loop(
    settings: LiveSettings,
    state: Arc<tokio::sync::Mutex<SessionState>>,
    status_tx: mpsc::Sender<SessionStatus>,
    turns_tx: mpsc::Sender<Turn>,
    responder: impl Fn(AgentTurn) -> Vec<String> + Send + Sync + 'static,
) {
    run_loop_with(settings, state, status_tx, turns_tx, Arc::new(responder)).await;
}

async fn run_loop_with(
    settings: LiveSettings,
    state: Arc<tokio::sync::Mutex<SessionState>>,
    status_tx: mpsc::Sender<SessionStatus>,
    turns_tx: mpsc::Sender<Turn>,
    responder: Arc<impl Fn(AgentTurn) -> Vec<String> + Send + Sync + 'static>,
) {
    let backend: std::sync::Arc<dyn AudioBackend> = match settings.audio.as_ref() {
        Some(backend) => backend.clone(),
        None => std::sync::Arc::from(super::audio::default_backend()),
    };

    loop {
        report(&state, &status_tx, SessionPhase::Listening, 0, None).await;

        // Wait until the user unmutes or the session is stopped.
        let listening = wait_for_speech(&state).await;
        if state.lock().await.run_cancel.is_cancelled() {
            break;
        }
        if !listening {
            continue;
        }

        // Capture an utterance.
        report(&state, &status_tx, SessionPhase::Listening, 2, None).await;
        let mut capture = match start_utterance(&settings, &*backend) {
            Ok(capture) => capture,
            Err(error) => {
                report(
                    &state,
                    &status_tx,
                    SessionPhase::Error,
                    0,
                    Some(error.to_string()),
                )
                .await;
                break;
            }
        };
        // Record for the window, but notice a recorder that dies at once.
        // Keep recording until the speaker has talked and then gone quiet.
        let started_at = tokio::time::Instant::now();
        let mut muted_mid_capture = false;
        let mut endpointer = Endpointer::new(settings.silence_timeout);
        let mut tail = PcmTail::new(capture.output.clone());
        while !capture.has_exited() {
            tokio::time::sleep(Duration::from_millis(CHUNK_MS)).await;
            let samples = tail.read_new();
            if !samples.is_empty() && !state.lock().await.muted {
                // Live microphone level for the client's visualiser; a full
                // queue just drops a frame.
                let _ = status_tx.try_send(SessionStatus {
                    phase: SessionPhase::Listening,
                    muted: false,
                    activity: level_of(&samples),
                    message: None,
                });
            }
            if !samples.is_empty()
                && endpointer.feed(&samples, samples_to_ms(samples.len(), settings.sample_rate))
            {
                break;
            }
            if !endpointer.speech_started() && started_at.elapsed() >= NO_SPEECH_WAIT {
                break;
            }
            {
                let guard = state.lock().await;
                if guard.run_cancel.is_cancelled() {
                    break;
                }
                // Muting stops the recording right away and discards it.
                if guard.muted {
                    muted_mid_capture = true;
                    break;
                }
            }
        }
        let (capture, finished) = tokio::task::spawn_blocking(move || {
            let finished = capture.finish();
            (capture, finished)
        })
        .await
        .expect("capture finish task");
        if let Err(error) = finished {
            // Capture failures (no microphone access, no ffmpeg) repeat on
            // every attempt, so report once and end the loop instead of
            // retrying in a tight cycle.
            report(
                &state,
                &status_tx,
                SessionPhase::Error,
                0,
                Some(error.to_string()),
            )
            .await;
            break;
        }

        if muted_mid_capture {
            let _ = std::fs::remove_file(&capture.output);
            continue;
        }

        // Transcribe.
        report(&state, &status_tx, SessionPhase::Transcribing, 0, None).await;
        let text = match transcribe_utterance(&settings, &capture.output).await {
            Ok((text, _language)) => text,
            Err(error) => {
                report(
                    &state,
                    &status_tx,
                    SessionPhase::Error,
                    0,
                    Some(error.to_string()),
                )
                .await;
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };

        if text.trim().is_empty() {
            continue;
        }
        turns_tx
            .send(Turn {
                role: Role::User,
                text: text.clone(),
            })
            .await
            .ok();

        // Build a fresh per-turn cancellation so a barge-in can supersede it.
        // A child of the session's token, so stopping the session also stops
        // the speech and the pending model reply of the current turn.
        let turn_cancel = state.lock().await.run_cancel.child_token();
        {
            let mut guard = state.lock().await;
            guard.turn_cancel = turn_cancel.clone();
            guard.history.push(Turn {
                role: Role::User,
                text: text.clone(),
            });
        }

        // Agent turn.
        report(&state, &status_tx, SessionPhase::Thinking, 0, None).await;
        let history = state.lock().await.history.clone();
        // The responder blocks (it drives the model on its own runtime), so it
        // runs on a blocking thread: calling it inline would panic with
        // "cannot start a runtime from within a runtime" and end the session
        // silently. A model that never answers must not wedge the session
        // either.
        let responder = responder.clone();
        let agent_turn = AgentTurn {
            transcript: text.clone(),
            history,
            cancel: turn_cancel.clone(),
        };
        let answer = tokio::time::timeout(
            RESPONSE_TIMEOUT,
            tokio::task::spawn_blocking(move || responder(agent_turn)),
        )
        .await;
        let replies = match answer {
            Ok(Ok(replies)) => replies,
            failure => {
                turn_cancel.cancel();
                let message = match failure {
                    Err(_) => "The reply took too long, so I stopped waiting.".to_string(),
                    _ => "Something went wrong while preparing a reply.".to_string(),
                };
                report(&state, &status_tx, SessionPhase::Error, 0, Some(message)).await;
                continue;
            }
        };
        if turn_cancel.is_cancelled() {
            continue;
        }
        let reply = replies.join(" ").trim().to_string();
        if reply.is_empty() {
            continue;
        }
        turns_tx
            .send(Turn {
                role: Role::Assistant,
                text: reply.clone(),
            })
            .await
            .ok();
        {
            let mut guard = state.lock().await;
            guard.history.push(Turn {
                role: Role::Assistant,
                text: reply.clone(),
            });
        }

        // Speak the reply (barge-in aware).
        report(&state, &status_tx, SessionPhase::Speaking, 0, None).await;
        speak_reply(&settings, &*backend, &reply, &turn_cancel).await;

        // If the user barged in, loop around and let a new utterance through.
        if turn_cancel.is_cancelled() {
            continue;
        }
    }
}

/// Wait until the mic is unmuted (or the session stops).
async fn wait_for_speech(state: &Arc<tokio::sync::Mutex<SessionState>>) -> bool {
    loop {
        let guard = state.lock().await;
        if guard.run_cancel.is_cancelled() {
            return false;
        }
        if !guard.muted {
            return true;
        }
        drop(guard);
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
}

/// Polling interval while an utterance is being recorded.
const CHUNK_MS: u64 = 100;
/// Give up on an utterance when nobody starts speaking for this long.
const NO_SPEECH_WAIT: Duration = Duration::from_secs(10);

/// Microphone level as 0..=100, from the RMS of 16-bit samples. Speech sits
/// around 1000-6000, so that range fills the scale.
fn level_of(samples: &[i16]) -> u8 {
    if samples.is_empty() {
        return 0;
    }
    let energy: f64 = samples.iter().map(|s| f64::from(*s).powi(2)).sum();
    let rms = (energy / samples.len() as f64).sqrt();
    ((rms / 4000.0).sqrt().min(1.0) * 100.0) as u8
}

fn samples_to_ms(samples: usize, sample_rate: u32) -> u32 {
    (samples as u64 * 1000 / u64::from(sample_rate.max(1))) as u32
}

/// Reads the PCM that ffmpeg has appended to a WAV it is still writing.
/// ffmpeg's WAV header is not final until it exits, but the 16-bit mono
/// samples after the 44-byte header are valid as they arrive.
struct PcmTail {
    path: PathBuf,
    offset: u64,
}

impl PcmTail {
    fn new(path: PathBuf) -> Self {
        Self { path, offset: 44 }
    }

    fn read_new(&mut self) -> Vec<i16> {
        use std::io::{Read, Seek, SeekFrom};
        let Ok(mut file) = std::fs::File::open(&self.path) else {
            return Vec::new();
        };
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return Vec::new();
        }
        let mut bytes = Vec::new();
        if file.read_to_end(&mut bytes).is_err() {
            return Vec::new();
        }
        let usable = bytes.len() - bytes.len() % 2;
        self.offset += usable as u64;
        bytes[..usable]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes(*pair))
            .collect()
    }
}

/// Decides when an utterance is over: after speech was heard, the signal stays
/// near the room's noise floor for `silence`.
struct Endpointer {
    silence_ms: u32,
    calibration_ms: u32,
    noise: f32,
    speech_ms: u32,
    silent_ms: u32,
    started: bool,
}

impl Endpointer {
    /// The first slice of audio is treated as room noise.
    const CALIBRATE_MS: u32 = 300;
    /// Speech must exceed the floor by this factor and this absolute level.
    const NOISE_FACTOR: f32 = 3.0;
    const MIN_THRESHOLD: f32 = 400.0;
    /// Speech must persist this long to count (ignores clicks and coughs).
    const MIN_SPEECH_MS: u32 = 120;

    fn new(silence: Duration) -> Self {
        Self {
            silence_ms: silence.as_millis() as u32,
            calibration_ms: 0,
            noise: 0.0,
            speech_ms: 0,
            silent_ms: 0,
            started: false,
        }
    }

    fn speech_started(&self) -> bool {
        self.started
    }

    /// Feed the next audio; returns true once the utterance has ended.
    fn feed(&mut self, samples: &[i16], ms: u32) -> bool {
        if samples.is_empty() {
            return false;
        }
        let energy = samples.iter().map(|&s| f32::from(s).powi(2)).sum::<f32>();
        let rms = (energy / samples.len() as f32).sqrt();
        if self.calibration_ms < Self::CALIBRATE_MS {
            // Cap the floor so someone who starts talking at once is not
            // mistaken for a noisy room.
            self.noise = self.noise.max(rms.min(600.0));
            self.calibration_ms += ms;
            return false;
        }
        let threshold = (self.noise * Self::NOISE_FACTOR).max(Self::MIN_THRESHOLD);
        if rms > threshold {
            self.speech_ms += ms;
            self.silent_ms = 0;
            if self.speech_ms >= Self::MIN_SPEECH_MS {
                self.started = true;
            }
        } else if self.started {
            self.silent_ms += ms;
        }
        self.started && self.silent_ms >= self.silence_ms
    }
}

fn start_utterance(
    settings: &LiveSettings,
    backend: &dyn AudioBackend,
) -> Result<CaptureSession, VoiceError> {
    let source = match settings.audio_input.as_deref() {
        Some(name) if name != "default" => super::audio::CaptureSource::Named(name.to_string()),
        _ => super::audio::CaptureSource::Default,
    };
    backend.start_capture(&CaptureRequest {
        source,
        max_seconds: settings.max_seconds,
        sample_rate: settings.sample_rate,
        output: None,
    })
}

async fn transcribe_utterance(
    settings: &LiveSettings,
    audio: &Path,
) -> Result<(String, Option<String>), VoiceError> {
    let request = TranscribeRequest {
        audio: audio.to_path_buf(),
        model: settings.model.clone(),
        language: settings.recognition_language.clone(),
        with_timestamps: false,
        max_len: None,
        threads: 2,
    };
    let stt = settings.stt.clone();
    let transcription: Transcription =
        tokio::task::spawn_blocking(move || stt.transcribe(&request))
            .await
            .map_err(|e| VoiceError::recognition(format!("transcription task failed: {e}")))??;

    if transcription.status == RecognitionStatus::NoSpeech && transcription.text.is_empty() {
        return Ok((String::new(), transcription.language));
    }
    Ok((transcription.text, transcription.language))
}

async fn speak_reply(
    settings: &LiveSettings,
    backend: &dyn AudioBackend,
    reply: &str,
    cancel: &tokio_util::sync::CancellationToken,
) {
    // Say the reply sentence-by-sentence so a barge-in can stop at a sentence
    // boundary rather than only at the very end.
    for sentence in sentence_split(reply) {
        if cancel.is_cancelled() {
            return;
        }
        let output = PathBuf::from(format!(
            "{}-{}.wav",
            super::tts::temp_wav("luma-talk").display(),
            std::process::id()
        ));
        let request = super::tts::SynthesizeRequest {
            text: sentence.clone(),
            voice: settings.voice.clone(),
            language: settings.recognition_language.clone(),
            length_scale: settings.length_scale,
            noise_scale: 0.6,
            output: Some(output.clone()),
        };
        // Synthesis blocks (it runs `say` or Piper), so it runs on a blocking
        // thread and is abandoned the moment the turn is cancelled.
        let tts = settings.tts.clone();
        let synthesis = tokio::task::spawn_blocking(move || tts.synthesize(&request));
        let synth = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = std::fs::remove_file(&output);
                return;
            }
            result = synthesis => result,
        };
        let audio = match synth {
            Ok(Ok(path)) => path,
            _ => continue,
        };
        if cancel.is_cancelled() {
            let _ = std::fs::remove_file(&audio);
            return;
        }
        let playback = backend.play(&audio).ok();
        // Poll playback so barge-in can stop mid-sentence.
        if let Some(mut playback) = playback {
            while playback.is_running() {
                if cancel.is_cancelled() {
                    playback.stop();
                    break;
                }
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
        } else if cancel.is_cancelled() {
            break;
        }
        let _ = std::fs::remove_file(&audio);
    }
}

fn sentence_split(text: &str) -> Vec<String> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    // Split on sentence-final punctuation, keeping the punctuation.
    let mut sentences = Vec::new();
    let mut current = String::new();
    for (i, ch) in text.char_indices() {
        current.push(ch);
        if matches!(ch, '.' | '!' | '?' | '\n') || i + 1 >= text.len() {
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                sentences.push(trimmed.to_string());
                current.clear();
            }
        }
    }
    let tail = current.trim();
    if !tail.is_empty() {
        sentences.push(tail.to_string());
    }
    sentences
}

/// Public sentence-splitting used by callers (e.g. the desktop voice responder)
/// to chunk a reply for incremental synthesis.
pub fn sentence_chunks(text: &str) -> Vec<String> {
    sentence_split(text)
}

#[cfg(test)]
mod tests {
    fn tone(level: i16, ms: u32) -> Vec<i16> {
        (0..16 * ms as usize)
            .map(|n| if n % 2 == 0 { level } else { -level })
            .collect()
    }

    fn run(chunks: &[(i16, u32)]) -> Option<usize> {
        let mut endpointer = Endpointer::new(Duration::from_millis(1000));
        chunks
            .iter()
            .position(|&(level, ms)| endpointer.feed(&tone(level, ms), ms))
    }

    #[test]
    fn endpointer_waits_through_a_pause_shorter_than_the_silence_window() {
        let mut chunks = vec![(50, 100); 4];
        chunks.extend(vec![(4000, 100); 10]); // speech
        chunks.extend(vec![(50, 100); 6]); // 600 ms pause
        chunks.extend(vec![(4000, 100); 5]); // speech resumes
        chunks.extend(vec![(50, 100); 12]); // real end
        let end = run(&chunks).expect("utterance should end");
        assert!(end >= 4 + 10 + 6 + 5 + 9, "ended too early at {end}");
    }

    #[test]
    fn endpointer_never_ends_before_speech_starts() {
        assert_eq!(run(&vec![(50, 100); 100]), None);
    }

    #[test]
    fn endpointer_ignores_a_short_click() {
        let mut chunks = vec![(50, 100); 4];
        chunks.push((8000, 50));
        chunks.extend(vec![(50, 100); 30]);
        assert_eq!(run(&chunks), None);
    }

    use crate::voice::audio::{
        CaptureRequest, CaptureSession, DeviceInfo, DeviceKind, PlaybackHandle,
    };
    use crate::voice::stt::{ModelInfo, RecognitionStatus, TranscribeRequest, Transcription};
    use crate::voice::tts::{SynthesizeRequest, VoiceInfo};

    struct FakeAudio;
    impl AudioBackend for FakeAudio {
        fn list_devices(&self, _kind: DeviceKind) -> Vec<DeviceInfo> {
            Vec::new()
        }
        fn start_capture(&self, request: &CaptureRequest) -> Result<CaptureSession, VoiceError> {
            let output = super::super::tts::temp_wav("luma-test-capture");
            std::fs::write(&output, vec![1u8; 400]).unwrap();
            let _ = request;
            Ok(CaptureSession::finished(output))
        }
        fn play(&self, _path: &Path) -> Result<PlaybackHandle, VoiceError> {
            Ok(PlaybackHandle::finished())
        }
    }

    struct FakeStt;
    impl SttProvider for FakeStt {
        fn id(&self) -> &str {
            "fake"
        }
        fn available(&self) -> bool {
            true
        }
        fn availability_hint(&self) -> Option<String> {
            None
        }
        fn transcribe(&self, _request: &TranscribeRequest) -> Result<Transcription, VoiceError> {
            Ok(Transcription {
                text: "what time is it".into(),
                language: None,
                status: RecognitionStatus::Ok,
                segments: Vec::new(),
            })
        }
        fn discover_models(&self, _dir: &Path) -> Vec<ModelInfo> {
            Vec::new()
        }
        fn validate_model(&self, _model: &str, _dir: &Path) -> Result<(), VoiceError> {
            Ok(())
        }
    }

    struct FakeTts;
    impl TtsProvider for FakeTts {
        fn id(&self) -> &str {
            "fake"
        }
        fn available(&self) -> bool {
            true
        }
        fn availability_hint(&self) -> Option<String> {
            None
        }
        fn synthesize(&self, request: &SynthesizeRequest) -> Result<PathBuf, VoiceError> {
            let path = request.output.clone().unwrap();
            std::fs::write(&path, vec![1u8; 100]).unwrap();
            Ok(path)
        }
        fn discover_voices(&self, _dir: &Path) -> Vec<VoiceInfo> {
            Vec::new()
        }
    }

    fn fake_settings() -> LiveSettings {
        let mut settings = LiveSettings::new(Box::new(FakeStt), Box::new(FakeTts));
        settings.audio = Some(Arc::new(FakeAudio));
        settings.silence_timeout = Duration::from_millis(20);
        settings
    }

    /// The app's responder drives the model with `block_on` on its own runtime.
    /// Called straight from the async loop that panics, which used to leave the
    /// session stuck on "Thinking…".
    #[tokio::test]
    async fn a_blocking_responder_replies_instead_of_wedging_the_session() {
        // Dropping a runtime from inside async code panics, so keep it alive.
        let responder_runtime: &'static tokio::runtime::Runtime = Box::leak(Box::new(
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(1)
                .enable_all()
                .build()
                .unwrap(),
        ));
        let mut session = VoiceSession::start(fake_settings(), move |turn| {
            let words = responder_runtime
                .block_on(async move { format!("You asked: {}.", turn.transcript) });
            vec![words]
        });

        let mut heard = Vec::new();
        let wait = async {
            while heard.len() < 2 {
                match session.turns_rx.recv().await {
                    Some(turn) => heard.push(turn),
                    None => break,
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(10), wait)
            .await
            .expect("the session never answered");
        // A slow test thread (a busy CI runner) lets the loop run on and fill
        // the status channel, which used to deadlock the stop below.
        tokio::time::sleep(Duration::from_millis(300)).await;
        // Nobody reads the statuses here. Stopping must still go through, and
        // a stop that never returns has to fail the test, not hang the run.
        tokio::time::timeout(Duration::from_secs(10), session.stop())
            .await
            .expect("stopping the session hung");

        assert_eq!(heard[0].role, Role::User);
        assert_eq!(heard[1].role, Role::Assistant);
        assert_eq!(heard[1].text, "You asked: what time is it.");
    }

    use super::*;

    #[test]
    fn sentence_split_handles_basic_punctuation() {
        let text = "Hello there. How are you? Great!";
        assert_eq!(
            sentence_split(text),
            vec!["Hello there.", "How are you?", "Great!"]
        );
    }

    #[test]
    fn sentence_split_handles_none() {
        assert!(sentence_split("   ").is_empty());
    }

    #[test]
    fn turn_roles_compare() {
        assert_eq!(Role::User, Role::User);
        assert_ne!(Role::User, Role::Assistant);
    }

    #[test]
    fn session_status_defaults_to_idle() {
        let status = SessionStatus::default();
        assert_eq!(status.phase, SessionPhase::Idle);
        assert!(!status.muted);
    }
}
