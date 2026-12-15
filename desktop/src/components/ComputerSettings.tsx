import { useCallback, useEffect, useState } from "react";
import "./VoicePanel.css";

type Setup = {
  supported: boolean;
  enabled: boolean;
  step: "idle" | "installing" | "downloading" | "booting" | "failed";
  error: string | null;
  missing: string[];
  install_command: string;
  can_install: boolean;
  image_ready: boolean;
  has_disk: boolean;
  downloaded: number;
  total: number;
  computer: {
    status: "stopped" | "running";
    options: { network_access: boolean; memory_mb: number; cpu_count: number; disk_gb: number };
  };
};

const messageOf = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/** Settings page that installs, downloads and boots the Luma Code computer. */
export function ComputerSettings() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState("");

  const send = useCallback(async (action: Record<string, unknown>) => {
    setError("");
    try {
      await window.luma.computerRequest(action);
      setSetup(await window.luma.computerRequest({ action: "setup_status" }) as Setup);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }, []);

  // Setup runs in the background in the core, so poll it.
  useEffect(() => {
    let cancelled = false;
    const poll = () => window.luma.computerRequest({ action: "setup_status" })
      .then((next) => { if (!cancelled) setSetup(next as Setup); })
      .catch((reason: unknown) => { if (!cancelled) setError(messageOf(reason)); });
    void poll();
    const timer = setInterval(() => void poll(), 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  if (!setup) return error ? <p role="alert" className="luma-inspector-empty">{error}</p> : <p className="luma-inspector-empty">Checking the computer…</p>;

  const { computer, step } = setup;
  const busy = step === "installing" || step === "downloading" || step === "booting";
  const running = !busy && computer.status === "running";
  const locked = busy || running;
  const percent = setup.total > 0 ? Math.min(100, Math.round((setup.downloaded / setup.total) * 100)) : 0;
  const select = (label: string, key: "memory_mb" | "cpu_count" | "disk_gb", choices: number[], format: (value: number) => string, disabled: boolean) => (
    <label className="flex items-center justify-between gap-3 py-1 text-[12.5px]">
      <span>{label}</span>
      <select value={computer.options[key]} disabled={disabled} onChange={(event) => void send({ action: "set_options", [key]: Number(event.target.value) })} className="rounded-md border border-[var(--luma-border)] bg-[var(--luma-bg)] px-2 py-1 disabled:opacity-50">
        {[...new Set([...choices, computer.options[key]])].sort((a, b) => a - b).map((value) => <option key={value} value={value}>{format(value)}</option>)}
      </select>
    </label>
  );

  return <>
    <div className="mb-4">
      <h2 className="text-[13px] font-medium text-[var(--luma-text)]">Computer</h2>
      <p className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">A private Linux virtual machine where Luma can run commands without touching the rest of your system.</p>
    </div>
    {error && <p role="alert" className="mb-3 text-[12.5px] text-[var(--luma-danger)]">{error}</p>}
    {!setup.supported ? <p className="luma-inspector-empty">Luma Computer is not supported on Windows yet.</p> : <>
      <label className="flex items-center justify-between gap-3 py-1 text-[12.5px]">
        <span>Let agents use the computer<small className="block text-[var(--luma-text-muted)]">Takes effect after you restart Luma.</small></span>
        <input type="checkbox" checked={setup.enabled} disabled={busy} onChange={(event) => void send({ action: "set_enabled", enabled: event.target.checked })} />
      </label>

      <ul className="my-3 space-y-1 text-[12.5px]">
        <li>{setup.missing.length === 0 ? "✓ QEMU and firmware installed" : `○ Missing: ${setup.missing.join(", ")}`}</li>
        <li>{setup.image_ready ? "✓ Debian image downloaded" : "○ Debian image not downloaded"}</li>
        <li>{running ? "✓ Running" : setup.has_disk ? "○ Stopped" : "○ Never booted"}</li>
      </ul>

      {setup.missing.length > 0 && <p className="mb-3 text-[12px] text-[var(--luma-text-muted)]">
        {setup.can_install ? <>Set up runs <code>{setup.install_command}</code> first.</> : <>First, {setup.install_command}.</>}
      </p>}

      {busy && <div className="luma-download mb-3" role="progressbar" aria-label="Setting up the computer" aria-valuemin={0} aria-valuemax={100} aria-valuenow={step === "downloading" && setup.total > 0 ? percent : undefined}>
        <div className="luma-download-track" data-indeterminate={step !== "downloading" || setup.downloaded === 0}>
          <div className="luma-download-fill" style={{ "--luma-download-percent": `${percent}%` } as React.CSSProperties} />
        </div>
        <div className="luma-download-meta">
          <span>{step === "installing" ? "Installing QEMU…" : step === "booting" ? "Starting Linux…" : setup.downloaded === 0 ? "Starting download…" : `Downloading ${megabytes(setup.downloaded)} of ${megabytes(setup.total)}`}</span>
          <span>{step === "downloading" && setup.total > 0 ? `${percent}%` : ""}</span>
        </div>
      </div>}
      {step === "failed" && <p role="alert" className="mb-3 max-h-40 overflow-auto whitespace-pre-wrap text-[12px] text-[var(--luma-danger)]">{setup.error}</p>}

      <div className="mb-4 max-w-xs">
        {select("Memory", "memory_mb", [1024, 2048, 4096, 8192], (value) => `${value / 1024} GB`, locked)}
        {select("CPUs", "cpu_count", [1, 2, 4, 8], String, locked)}
        {select("Disk", "disk_gb", [8, 16, 32, 64], (value) => `${value} GB`, locked || setup.has_disk)}
        <label className="flex items-center justify-between gap-3 py-1 text-[12.5px]">
          <span>Internet access</span>
          <input type="checkbox" checked={computer.options.network_access} disabled={locked} onChange={(event) => void send({ action: "set_options", network_access: event.target.checked })} />
        </label>
      </div>

      {running
        ? <button type="button" className="luma-inspector-action" onClick={() => void send({ action: "stop" })}>Stop</button>
        : <button type="button" className="luma-inspector-action is-primary" disabled={busy || (setup.missing.length > 0 && !setup.can_install)} onClick={() => void send({ action: "setup" })}>
            {busy ? "Working…" : step === "failed" ? "Try again" : setup.has_disk ? "Start" : "Set up"}
          </button>}
    </>}
  </>;
}
