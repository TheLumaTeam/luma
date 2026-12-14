import { useCallback, useEffect, useState } from "react";
import "./VoicePanel.css";
import type {
  VoiceConfig,
  VoiceDeviceInfo,
  VoiceDownloadInfo,
  VoiceDownloadState,
  VoiceModelInfo,
  VoiceVoiceInfo,
} from "../../../shared/protocol";

type DownloadProgress = { received: number; total: number; state: VoiceDownloadState; message: string | null };

const formatSize = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

const messageOf = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/**
 * Voice settings: devices, models, voices and downloads. The conversation
 * itself lives in the prompt bar (see `VoiceMode.tsx`).
 */
export function VoicePanel() {
  const [config, setConfig] = useState<VoiceConfig | null>(null);
  const [inputs, setInputs] = useState<VoiceDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<VoiceDeviceInfo[]>([]);
  const [sttModels, setSttModels] = useState<VoiceModelInfo[]>([]);
  const [ttsVoices, setTtsVoices] = useState<VoiceVoiceInfo[]>([]);
  const [downloads, setDownloads] = useState<VoiceDownloadInfo[]>([]);
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const guard = <T,>(promise: Promise<T>, apply: (value: T) => void) =>
      promise.then((value) => { if (!cancelled) apply(value); }).catch((reason: unknown) => { if (!cancelled) setError(messageOf(reason)); });
    void guard(window.luma.getVoiceConfig(), setConfig);
    void guard(window.luma.getVoiceDevices("input"), setInputs);
    void guard(window.luma.getVoiceDevices("output"), setOutputs);
    void guard(window.luma.getVoiceCatalog(), (catalog) => { setSttModels(catalog.sttModels); setTtsVoices(catalog.ttsVoices); });
    void guard(window.luma.getVoiceDownloads(), setDownloads);
    return () => { cancelled = true; };
  }, []);

  // After a download finishes, re-scan so the new model or voice is selectable.
  const refreshInstalled = useCallback(async () => {
    const [catalog, items] = await Promise.all([window.luma.getVoiceCatalog(), window.luma.getVoiceDownloads()]);
    setSttModels(catalog.sttModels);
    setTtsVoices(catalog.ttsVoices);
    setDownloads(items);
  }, []);

  useEffect(() => window.luma.onEvent((event) => {
    if (event.type === "voice_download_progress") {
      const { id, received, total, state, message } = event.data;
      setProgress((current) => ({ ...current, [id]: { received, total, state, message } }));
      if (state === "done") void refreshInstalled().catch((reason: unknown) => setError(messageOf(reason)));
    }
  }), [refreshInstalled]);

  const save = useCallback((change: Partial<VoiceConfig>) => {
    setConfig((previous) => {
      if (!previous) return previous;
      const next = { ...previous, ...change };
      setError("");
      window.luma.saveVoiceConfig(next).then(setConfig).catch((reason: unknown) => {
        setConfig(previous);
        setError(messageOf(reason));
      });
      return next;
    });
  }, []);

  const startDownload = async (id: string) => {
    setError("");
    setProgress((current) => ({ ...current, [id]: { received: 0, total: 0, state: "downloading", message: null } }));
    try {
      await window.luma.startVoiceDownload(id);
    } catch (reason) {
      setProgress((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
      setError(messageOf(reason));
    }
  };

  if (!config) return error ? <p role="alert" className="luma-inspector-empty">{error}</p> : <p className="luma-inspector-empty">Loading voice settings…</p>;

  return <>
    <div className="mb-4">
      <h2 className="text-[13px] font-medium text-[var(--luma-text)]">Voice</h2>
      <p className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">Preferences for talking with Luma. To talk, press the microphone button in the prompt bar. Speech recognition and speech output run on this computer.</p>
    </div>
    {error && <p role="alert" className="mb-3 text-[12.5px] text-[var(--luma-danger)]">{error}</p>}

    <div className="luma-settings-subheading mt-5"><h3>Models, voices and engines</h3><p>Downloaded once from the internet, then used offline. Files are saved on this computer.</p></div>
    <div className="luma-settings-record-list">
      {downloads.map((item) => {
        const current = progress[item.id];
        const active = current?.state === "downloading";
        const percent = active && current.total > 0 ? Math.min(100, Math.round((current.received / current.total) * 100)) : 0;
        return <div key={item.id}>
          <span>
            <strong>{item.title}</strong>
            <small>{item.kind === "stt_model" ? "Recognition" : "Voice"} · {formatSize(item.size_bytes)} · {item.description}</small>
            {active && <div className="luma-download" role="progressbar" aria-label={`Downloading ${item.title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={current.total > 0 ? percent : undefined}>
              <div className="luma-download-track" data-indeterminate={current.received === 0}>
                <div className="luma-download-fill" style={{ "--luma-download-percent": `${percent}%` } as React.CSSProperties} />
              </div>
              <div className="luma-download-meta"><span>{current.received === 0 ? "Starting…" : `${formatSize(current.received)} of ${formatSize(current.total)}`}</span><span>{current.received === 0 ? "" : `${percent}%`}</span></div>
            </div>}
            {current?.state === "failed" && <small role="alert" className="text-[var(--luma-danger)]">{current.message ?? "Download failed."}</small>}
          </span>
          {item.installed
            ? <span className="text-[var(--luma-text-muted)]">Installed</span>
            : active
              ? <button type="button" className="luma-inspector-action is-ghost" onClick={() => void window.luma.cancelVoiceDownload(item.id)}>Cancel</button>
              : <button type="button" className="luma-inspector-action" onClick={() => void startDownload(item.id)}>{current?.state === "failed" ? "Retry" : item.kind === "tts_engine" ? "Install" : "Download"}</button>}
        </div>;
      })}
    </div>

    <div className="luma-settings-subheading mt-5"><h3>Devices and voice</h3></div>
    <div className="luma-settings-form-grid">
      <label>Microphone
        <select className="luma-input" value={config.audio_input ?? ""} onChange={(event) => save({ audio_input: event.target.value || null })}>
          <option value="">System default</option>
          {inputs.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
        </select>
      </label>
      <label>Speaker
        <select className="luma-input" value={config.audio_output ?? ""} onChange={(event) => save({ audio_output: event.target.value || null })}>
          <option value="">System default</option>
          {outputs.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
        </select>
      </label>
      <label>Recognition model
        <select className="luma-input" value={config.stt_model ?? ""} onChange={(event) => save({ stt_model: event.target.value || null })}>
          <option value="">Automatic</option>
          {sttModels.map((model) => <option key={model.id} value={model.id} disabled={!model.compatible}>{model.id}{model.compatible ? "" : " (not compatible)"}</option>)}
        </select>
      </label>
      <label>Voice
        <select className="luma-input" value={config.voice ?? ""} onChange={(event) => save({ voice: event.target.value || null })}>
          <option value="">Default</option>
          {ttsVoices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name}{voice.language ? ` (${voice.language})` : ""}</option>)}
        </select>
      </label>
      <label>Speech speed ({config.speech_speed.toFixed(1)}×)
        <input type="range" min={0.5} max={2} step={0.1} value={config.speech_speed} onChange={(event) => save({ speech_speed: Number(event.target.value) })} />
      </label>
    </div>
    {sttModels.length === 0 && <p className="luma-settings-empty mt-3">No speech recognition model is installed yet. Download one above to use voice mode.</p>}
  </>;
}
