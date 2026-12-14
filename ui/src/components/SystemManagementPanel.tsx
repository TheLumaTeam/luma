import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import type { AutostartStatus, VoiceConfig, VoiceDeviceInfo, VoiceDeviceKind, VoiceDownloadInfo, VoiceModelInfo, VoiceSessionStatus, VoiceTurn, VoiceVoiceInfo } from "../../../shared/protocol";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

type CorrelatedEvent<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;

function request<T extends ServerEvent["type"]>(message: ClientMessage, expected: T): Promise<CorrelatedEvent<T>> {
  const data = "data" in message ? message.data : null;
  const requestId = data && "request_id" in data ? data.request_id : null;
  if (!requestId) return Promise.reject(new Error("This request has no correlation ID."));

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      callback();
    };
    const unsubscribe = sessionClient.subscribe((event) => {
      if (event.type === "error" && event.data.request_id === requestId) {
        finish(() => reject(new Error(event.data.message)));
      } else if (event.type === expected && "request_id" in event.data && event.data.request_id === requestId) {
        finish(() => resolve(event as CorrelatedEvent<T>));
      }
    });
    const timeout = setTimeout(() => finish(() => reject(new Error(`Core did not answer ${expected} in time.`))), 12_000);
    try {
      sessionClient.send(message);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

const id = () => crypto.randomUUID();
const oneLine = (value: string, limit = 180) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

type VoiceField = "stt_provider" | "stt_model" | "recognition_language" | "tts_provider" | "tts_model" | "voice" | "synthesis_language" | "speech_speed" | "audio_input" | "audio_output";
const voiceFields: { key: VoiceField; label: string }[] = [
  { key: "stt_provider", label: "STT provider" },
  { key: "stt_model", label: "STT model" },
  { key: "recognition_language", label: "Recognition language" },
  { key: "tts_provider", label: "TTS provider" },
  { key: "tts_model", label: "TTS model" },
  { key: "voice", label: "TTS voice" },
  { key: "synthesis_language", label: "Synthesis language" },
  { key: "speech_speed", label: "Speech speed" },
  { key: "audio_input", label: "Input device" },
  { key: "audio_output", label: "Output device" },
];

type VoiceView = "config" | "catalog" | "session";
type DownloadProgress = Extract<ServerEvent, { type: "voice_download_progress" }>["data"];

/** Gateway login-autostart and Live Voice preferences for the Ink TUI. */
export function SystemManagementPanel({ section, onClose }: { section: "gateway" | "voice"; onClose: () => void }) {
  const [autostart, setAutostart] = useState<AutostartStatus | null>(null);
  const [gatewayRunning, setGatewayRunning] = useState<boolean | null>(null);
  const [config, setConfig] = useState<VoiceConfig | null>(null);
  const [devices, setDevices] = useState<VoiceDeviceInfo[]>([]);
  const [deviceKind, setDeviceKind] = useState<VoiceDeviceKind | null>(null);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [voiceView, setVoiceView] = useState<VoiceView>("config");
  const [catalog, setCatalog] = useState<{ stt_models: VoiceModelInfo[]; tts_voices: VoiceVoiceInfo[] } | null>(null);
  const [downloads, setDownloads] = useState<VoiceDownloadInfo[]>([]);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, DownloadProgress>>({});
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionStatus, setSessionStatus] = useState<VoiceSessionStatus | null>(null);
  const [turns, setTurns] = useState<VoiceTurn[]>([]);
  const alive = useRef(true);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      if (section === "gateway") {
        const [autostartEvent, gatewayEvent] = await Promise.all([
          request({ type: "gateway_autostart", data: { request_id: id() } }, "gateway_autostart"),
          request({ type: "gateway_control", data: { request_id: id(), action: "status" } }, "gateway_control"),
        ]);
        if (alive.current) {
          setAutostart(autostartEvent.data.status);
          setGatewayRunning(gatewayEvent.data.running);
        }
      } else {
        const event = await request({ type: "voice_config", data: { request_id: id() } }, "voice_config");
        if (alive.current) setConfig(event.data.config);
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
    // The panel is mounted for one section and remounted when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  useEffect(() => sessionClient.subscribe((event) => {
    if (event.type === "voice_download_progress") {
      setDownloadProgress((current) => ({ ...current, [event.data.id]: event.data }));
      if (event.data.state === "done") {
        setDownloads((current) => current.map((item) => item.id === event.data.id ? { ...item, installed: true } : item));
        setNotice(`${event.data.id} downloaded.`);
      }
      else if (event.data.state === "failed") setError(event.data.message ?? `Download failed: ${event.data.id}`);
    } else if (event.type === "voice_session_status" && event.data.session === sessionId) {
      setSessionStatus(event.data.status);
    } else if (event.type === "voice_turn" && event.data.session === sessionId) {
      setTurns((current) => [...current, event.data.turn].slice(-8));
    }
  }), [sessionId]);

  async function perform(action: () => Promise<void>, success?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (alive.current && success) setNotice(success);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function toggleAutostart() {
    if (!autostart?.supported) return;
    await perform(async () => {
      const event = await request({ type: "gateway_autostart", data: { request_id: id(), enabled: !autostart.installed } }, "gateway_autostart");
      setAutostart(event.data.status);
    }, autostart.installed ? "Login autostart disabled. The gateway keeps running." : "Login autostart enabled.");
  }

  async function controlGateway(action: "start" | "stop" | "restart") {
    await perform(async () => {
      const event = await request({ type: "gateway_control", data: { request_id: id(), action } }, "gateway_control");
      setGatewayRunning(event.data.running);
    }, action === "start" ? "Gateway started." : action === "stop" ? "Gateway stopped." : "Gateway restarted.");
  }

  async function saveVoice() {
    if (!config) return;
    await perform(async () => {
      const event = await request({ type: "voice_save_config", data: { request_id: id(), config } }, "voice_config");
      setConfig(event.data.config);
      setEditing(false);
      setDeviceKind(null);
      setSelected(0);
    }, "Voice preferences saved.");
  }

  async function listDevices(kind: VoiceDeviceKind) {
    await perform(async () => {
      const event = await request({ type: "voice_devices", data: { request_id: id(), kind } }, "voice_devices");
      setDevices(event.data.devices);
      setDeviceKind(kind);
      setSelected(0);
    });
  }

  async function refreshVoiceAssets() {
    await perform(async () => {
      const [catalogEvent, downloadsEvent] = await Promise.all([
        request({ type: "voice_catalog", data: { request_id: id() } }, "voice_catalog"),
        request({ type: "voice_downloads", data: { request_id: id() } }, "voice_downloads"),
      ]);
      setCatalog({ stt_models: catalogEvent.data.stt_models, tts_voices: catalogEvent.data.tts_voices });
      setDownloads(downloadsEvent.data.items);
    }, "Voice assets refreshed.");
  }

  async function startDownload(item: VoiceDownloadInfo) {
    await perform(async () => {
      const event = await request({ type: "voice_download_start", data: { request_id: id(), id: item.id } }, "voice_download_started");
      setDownloadProgress((current) => ({ ...current, [event.data.id]: { id: event.data.id, received: 0, total: item.size_bytes, state: "downloading", message: null } }));
    }, `Started ${item.title}.`);
  }

  async function cancelDownload(item: VoiceDownloadInfo) {
    setError(null);
    try {
      sessionClient.send({ type: "voice_download_cancel", data: { request_id: id(), id: item.id } });
      setNotice(`Cancellation requested for ${item.title}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function startVoiceSession() {
    await perform(async () => {
      const event = await request({ type: "voice_session_start", data: { request_id: id(), config } }, "voice_session_started");
      setSessionId(event.data.session);
      setSessionStatus({ phase: "idle", muted: false, activity: 0, message: null });
      setTurns([]);
      setVoiceView("session");
    }, "Live Voice session started.");
  }

  async function stopVoiceSession() {
    if (!sessionId) return;
    await perform(async () => {
      await request({ type: "voice_session_stop", data: { request_id: id(), session: sessionId } }, "voice_session_stopped");
      setSessionId(null);
      setSessionStatus(null);
      setVoiceView("config");
    }, "Live Voice session stopped.");
  }

  function sendSessionControl(type: "voice_session_mute" | "voice_session_interrupt", muted?: boolean) {
    if (!sessionId) return;
    setError(null);
    try {
      if (type === "voice_session_mute") sessionClient.send({ type, data: { request_id: id(), session: sessionId, muted: Boolean(muted) } });
      else sessionClient.send({ type, data: { request_id: id(), session: sessionId } });
      setNotice(type === "voice_session_mute" ? (muted ? "Microphone muted." : "Microphone unmuted.") : "Interrupt requested.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const catalogItems = downloads.filter((item) => !item.installed);

  const activeField = voiceFields[selected];
  const deviceSelection = deviceKind !== null;

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (deviceSelection) setDeviceKind(null);
      else if (editing) setEditing(false);
      else if (voiceView === "catalog") setVoiceView("config");
      else if (voiceView === "session" && sessionId) { void stopVoiceSession(); return; }
      else onClose();
      return;
    }
    if (loading || busy) return;
    if (section === "voice" && editing && config && key.ctrl && input.toLowerCase() === "s") {
      void saveVoice();
      return;
    }
    if (deviceSelection) {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(devices.length - 1, value + 1));
      else if (key.return && devices[selected] && config) {
        const device = devices[selected]!;
        setConfig((value) => value ? { ...value, [deviceKind === "input" ? "audio_input" : "audio_output"]: device.id } : value);
        setDeviceKind(null);
        setEditing(true);
        setSelected(voiceFields.findIndex((field) => field.key === (deviceKind === "input" ? "audio_input" : "audio_output")));
      }
      return;
    }
    if (section === "gateway") {
      if (input === "t") void toggleAutostart();
      else if (input === "s") void controlGateway("start");
      else if (input === "x") void controlGateway("stop");
      else if (input === "R") void controlGateway("restart");
      else if (input === "r") void refresh();
      return;
    }
    if (voiceView === "catalog") {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(Math.max(0, catalogItems.length - 1), value + 1));
      else if (input === "r") void refreshVoiceAssets();
      else if (input === "d" && catalogItems[selected]) void startDownload(catalogItems[selected]!);
      else if (input === "c") {
        const selectedItem = catalogItems[selected];
        const active = selectedItem && downloadProgress[selectedItem.id]?.state === "downloading"
          ? selectedItem
          : downloads.find((item) => downloadProgress[item.id]?.state === "downloading");
        if (active) void cancelDownload(active);
      }
      return;
    }
    if (voiceView === "session") {
      if (input === "m") sendSessionControl("voice_session_mute", !sessionStatus?.muted);
      else if (input === "i") sendSessionControl("voice_session_interrupt");
      else if (input === "x") void stopVoiceSession();
      return;
    }
    if (!config) return;
    if (editing) {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(voiceFields.length - 1, value + 1));
      else if (key.return && activeField) {
        if (activeField.key === "audio_input") void listDevices("input");
        else if (activeField.key === "audio_output") void listDevices("output");
        else setEditing(false);
      } else if (activeField && activeField.key !== "audio_input" && activeField.key !== "audio_output") {
        const field = activeField.key;
        if (key.backspace || key.delete) {
          setConfig((value) => value ? { ...value, [field]: field === "speech_speed" ? Number(String(value[field]).slice(0, -1)) || 0 : String(value[field] ?? "").slice(0, -1) || (field === "stt_model" || field === "tts_model" || field === "voice" ? null : "") } : value);
        } else if (!key.ctrl && !key.meta && input && input.length > 0) {
          setConfig((value) => {
            if (!value) return value;
            if (field === "speech_speed") {
              const next = `${value.speech_speed}${input}`;
              const parsed = Number(next);
              return Number.isFinite(parsed) ? { ...value, speech_speed: parsed } : value;
            }
            return { ...value, [field]: `${value[field] ?? ""}${input}` };
          });
        }
      }
      return;
    }
    if (input === "e") { setEditing(true); setSelected(0); }
    else if (input === "a") { setVoiceView("catalog"); setSelected(0); void refreshVoiceAssets(); }
    else if (input === "l") void startVoiceSession();
    else if (input === "r") void refresh();
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={theme.hi}>{section === "gateway" ? "Gateway" : voiceView === "catalog" ? "Live Voice · Assets" : voiceView === "session" ? "Live Voice · Session" : "Live Voice"}</Text>
        <Text color={theme.dim}>{loading ? "Loading…" : busy ? "Working…" : ""}</Text>
      </Box>
      {error ? <Text color={theme.rem}>{safeText(oneLine(error))}</Text> : null}
      {notice ? <Text color={theme.add}>{safeText(oneLine(notice))}</Text> : null}

      {section === "gateway" ? (
        autostart ? <Box flexDirection="column" marginTop={1}>
          <Text color={theme.tx}>Gateway process: <Text bold color={gatewayRunning ? theme.add : theme.dim}>{gatewayRunning ? "Running" : "Stopped"}</Text></Text>
          <Text color={theme.tx}>Login autostart: <Text bold color={autostart.installed ? theme.add : theme.dim}>{autostart.installed ? "Enabled" : "Disabled"}</Text></Text>
          <Text color={theme.dim}>{autostart.supported ? "Starts the gateway when you log in." : "Login autostart is available on macOS only."}</Text>
          {autostart.executable ? <Text color={theme.faint}>Executable: {safeText(oneLine(autostart.executable, 120))}</Text> : null}
        </Box> : null
      ) : voiceView === "catalog" ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.dim}>Available downloads · no downloads start automatically</Text>
          {catalog ? <Text color={theme.faint}>Detected assets: {catalog.stt_models.length} STT model(s), {catalog.tts_voices.length} TTS voice(s)</Text> : null}
          {catalog?.stt_models.slice(0, 2).map((model) => <Text key={`model-${model.id}`} color={theme.faint}>Installed STT: {safeText(oneLine(model.id, 48))}{model.compatible ? " · compatible" : " · incompatible"}</Text>)}
          {catalog?.tts_voices.slice(0, 2).map((voice) => <Text key={`voice-${voice.id}`} color={theme.faint}>Installed voice: {safeText(oneLine(voice.name, 48))} · {safeText(voice.provider)}</Text>)}
          {catalogItems.length === 0 ? <Text color={theme.dim}>All catalog downloads are installed.</Text> : catalogItems.slice(0, 7).map((item, index) => {
            const progress = downloadProgress[item.id];
            const active = progress?.state === "downloading";
            const percent = progress && progress.total > 0 ? Math.min(100, Math.round(progress.received / progress.total * 100)) : 0;
            return <Box key={item.id} flexDirection="column">
              <Text color={index === selected ? theme.hi : theme.tx} backgroundColor={index === selected ? theme.sel : undefined}>
                {index === selected ? "❯ " : "  "}{safeText(oneLine(item.title, 52))} · {Math.round(item.size_bytes / 1_000_000)} MB {active ? `· ${percent}%` : progress?.state ? `· ${progress.state}` : ""}
              </Text>
              {index === selected ? <Text color={theme.faint}>{safeText(oneLine(item.description, 100))}</Text> : null}
            </Box>;
          })}
          {downloads.filter((item) => downloadProgress[item.id]?.state === "downloading").map((item) => <Text key={`progress-${item.id}`} color={theme.acc}>Downloading {safeText(oneLine(item.title, 40))}: {Math.round((downloadProgress[item.id]!.received / Math.max(1, downloadProgress[item.id]!.total)) * 100)}%</Text>)}
        </Box>
      ) : voiceView === "session" ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.tx}>Session: {safeText(sessionId ?? "starting")}</Text>
          <Text color={theme.acc}>Status: {sessionStatus?.phase ?? "connecting"} · {sessionStatus?.muted ? "muted" : "microphone live"} · activity {Math.round(sessionStatus?.activity ?? 0)}%</Text>
          {sessionStatus?.message ? <Text color={theme.dim}>{safeText(oneLine(sessionStatus.message, 100))}</Text> : null}
          {turns.length === 0 ? <Text color={theme.dim}>Waiting for the first turn…</Text> : turns.slice(-5).map((turn, index) => <Text key={`${turn.role}-${index}`} color={turn.role === "assistant" ? theme.add : theme.tx}>{turn.role === "assistant" ? "Assistant" : "You"}: {safeText(oneLine(turn.text, 110))}</Text>)}
        </Box>
      ) : config ? (
        deviceSelection ? <Box flexDirection="column" marginTop={1}>
          <Text color={theme.acc}>Available {deviceKind} devices · Enter selects</Text>
          {devices.length === 0 ? <Text color={theme.dim}>No devices found.</Text> : devices.slice(0, 8).map((device, index) => (
            <Text key={device.id} color={index === selected ? theme.hi : theme.tx} backgroundColor={index === selected ? theme.sel : undefined}>
              {index === selected ? "❯ " : "  "}{safeText(oneLine(device.name, 60))}{device.is_default ? " (default)" : ""}
            </Text>
          ))}
        </Box> : <Box flexDirection="column" marginTop={1}>
          {voiceFields.map(({ key: field, label }, index) => {
            const value = config[field];
            const display = field === "speech_speed" ? String(value) : value ?? "(automatic / unset)";
            return <Text key={field} color={editing && index === selected ? theme.hi : theme.tx} backgroundColor={editing && index === selected ? theme.sel : undefined}>
              {editing && index === selected ? "❯ " : "  "}<Text color={theme.dim}>{label}: </Text>{safeText(oneLine(String(display), 90))}{editing && index === selected && field !== "audio_input" && field !== "audio_output" ? "█" : ""}
            </Text>;
          })}
          {editing ? <Text color={theme.faint}>Type to edit · Enter opens device picker · Esc cancels</Text> : null}
        </Box>
      ) : null}
      <Box marginTop={1}>
        <KeyHints hints={deviceSelection ? ["↑↓ select", "enter choose"] : editing ? ["↑↓ field", "type edit", "enter device list", "ctrl+s save", "esc cancel"] : section === "gateway" ? ["s start", "x stop", "shift+r restart", "t login autostart", "r refresh"] : voiceView === "catalog" ? ["↑↓ select", "d download", "c cancel active", "r refresh", "esc back"] : voiceView === "session" ? ["m mute/unmute", "i interrupt", "x stop session"] : ["e edit preferences", "a assets", "l start live session", "r refresh"]} close={{ label: "esc close", onClose }} />
      </Box>
    </Box>
  );
}
