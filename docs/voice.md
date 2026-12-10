# Live voice

Luma can talk with you. Speech recognition and speech output run on your
computer; the core owns the microphone, the speakers and the pipeline, and every
client (desktop app, Ink client, dashboard) drives it over the protocol.

## Requirements

| Piece | Tool | Install |
|---|---|---|
| Microphone capture | `ffmpeg` | `brew install ffmpeg` |
| Speech recognition | `whisper-cli` (whisper.cpp) | `brew install whisper-cpp` |
| Speech output | `piper`, or the system voice | `brew install piper` |

Recognition models and voices can be downloaded in the app (Settings → Voice →
Download models and voices). They are saved in the `stt/` and `tts/` folders of
Luma's voice data directory, or in the folders set in the voice configuration.
You can also add your own whisper.cpp models (`ggml-*.bin`) and Piper voices
(`.onnx` plus `.json`) to those folders by hand. The engines themselves
(`ffmpeg`, `whisper-cli`, `piper`) are not downloaded by the app.

Downloads come from a fixed list built into the core (whisper.cpp models from
Hugging Face's `ggerganov/whisper.cpp`, Piper voices from `rhasspy/piper-voices`).
Files are written as `.part` and only appear once complete, so a cancelled or
failed download is never mistaken for an installed model.

A missing tool or model produces an error that names what to install; nothing is
faked.

## Using it

Desktop: **Settings → Voice**. Choose a microphone, speaker, recognition model,
voice and speed, then **Start talking**. The panel shows the live phase
(listening, transcribing, thinking, speaking), a level meter, and the
transcript. **Mute** pauses the microphone and **Interrupt** stops Luma
mid-sentence. Closing the panel ends the conversation.

## Protocol

Request/reply: `voice_config`, `voice_save_config`, `voice_devices`,
`voice_catalog`, `voice_transcribe`, `voice_synthesize`, `voice_session_start`,
`voice_session_stop`, `voice_downloads`, `voice_download_start`.
`voice_session_mute`, `voice_session_interrupt` and `voice_download_cancel` are
fire-and-forget. While a session runs, the core pushes `voice_session_status`
and `voice_turn` events; while a download runs it pushes
`voice_download_progress` (`downloading`, then `done`, `failed` or `cancelled`). These are additive; clients detect nothing new beyond
the event types, and `PROTOCOL_VERSION` is unchanged.
