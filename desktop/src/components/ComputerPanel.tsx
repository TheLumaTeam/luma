import { useCallback, useEffect, useState, type FormEvent } from "react";

type ComputerInfo = {
  id: string;
  owner_id: string | null;
  name: string;
  status: "created" | "running" | "stopped";
  workspace: string;
  options: { network_access: boolean };
};
type ProcessInfo = { id: string; running: boolean; exit_code: number | null; stdout: string; stderr: string };

export default function ComputerPanel() {
  const [computers, setComputers] = useState<ComputerInfo[]>([]);
  const [computerId, setComputerId] = useState("");
  const [computer, setComputer] = useState<ComputerInfo | null>(null);
  const [entries, setEntries] = useState<string[]>([]);
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [directory, setDirectory] = useState(".");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const request = useCallback((action: Record<string, unknown>, target = computerId) =>
    window.luma.computerRequest({ ...action, ...(target ? { computer_id: target } : {}) }), [computerId]);

  const refresh = useCallback(async (path = directory) => {
    setBusy(true);
    setError(null);
    try {
      const available = await window.luma.computerRequest({ action: "computers" }) as ComputerInfo[];
      const owned = available.filter((item) => item.owner_id !== null);
      setComputers(owned);
      const target = owned.find((item) => item.id === computerId)
        ?? owned.find((item) => item.owner_id === "luma-code")
        ?? owned[0];
      if (!target) {
        setComputer(null);
        setEntries([]);
        setProcesses([]);
        setComputerId("");
        return;
      }
      if (target.id !== computerId) {
        setComputerId(target.id);
        setDirectory(".");
        setSelectedPath(null);
        setContent("");
      }
      const result = await window.luma.computerRequest({ action: "status", computer_id: target.id }) as { computer: ComputerInfo; entries: string[]; processes: ProcessInfo[] };
      setComputer(result.computer);
      const listing = await window.luma.computerRequest({ action: "list_directory", computer_id: target.id, path: target.id === computerId ? path : "." }) as string[];
      setEntries(listing);
      const running = await window.luma.computerRequest({ action: "processes", computer_id: target.id }) as ProcessInfo[];
      setProcesses(running);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }, [computerId, directory]);

  useEffect(() => { void refresh(directory); }, [computerId, directory, refresh]);

  function selectComputer(id: string) {
    setComputerId(id);
    setDirectory(".");
    setSelectedPath(null);
    setContent("");
    setEntries([]);
    setProcesses([]);
  }

  async function openEntry(entry: string) {
    const isDirectory = entry.endsWith("/");
    const name = isDirectory ? entry.slice(0, -1) : entry;
    const path = directory === "." ? name : `${directory}/${name}`;
    if (isDirectory) {
      setDirectory(path);
      setSelectedPath(null);
      setContent("");
      return;
    }
    try {
      const result = await request({ action: "read_file", path }) as { content: string };
      setSelectedPath(path);
      setContent(result.content);
      setError(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }

  async function saveFile() {
    if (!selectedPath) return;
    try {
      await request({ action: "write_file", path: selectedPath, content });
      setNotice("Saved");
      window.setTimeout(() => setNotice(null), 1800);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }

  async function runCommand(event: FormEvent) {
    event.preventDefault();
    if (!command.trim()) return;
    try {
      await request({ action: "start_process", command: command.trim() });
      setCommand("");
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }

  const parent = directory === "." ? null : directory.split("/").slice(0, -1).join("/") || ".";
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden text-[var(--luma-text)]" aria-label="Computer">
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--luma-border)] px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-semibold">Computer</div>
          <select aria-label="Select computer" value={computerId} onChange={(event) => selectComputer(event.target.value)} className="mt-1 h-6 max-w-full rounded border border-[var(--luma-border)] bg-[var(--luma-surface)] px-1.5 text-[10px] text-[var(--luma-text-secondary)]">
            {computers.map((item) => <option key={item.id} value={item.id}>{item.owner_id === "luma-code" ? "Code · " : "Teammate · "}{item.name}</option>)}
          </select>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={busy} className="rounded px-2 py-1 text-[11px] text-[var(--luma-text-secondary)] hover:bg-[var(--luma-surface-hover)] disabled:opacity-50">Refresh</button>
      </div>
      {error && <div role="alert" className="mx-3 mt-2 rounded border border-[var(--luma-danger)]/30 px-2 py-1.5 text-[11px] text-[var(--luma-danger)]">{error}</div>}
      {!computer ? <p className="px-3 py-4 text-[11px] text-[var(--luma-text-muted)]">{busy ? "Loading computers…" : "No agent computers yet. A Teammate's computer appears after its first task starts."}</p> : <>
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--luma-border)] px-2 py-1.5">
          <button type="button" disabled={!parent} onClick={() => { setDirectory(parent ?? "."); setSelectedPath(null); }} className="rounded px-1.5 py-1 text-[var(--luma-text-secondary)] hover:bg-[var(--luma-surface-hover)] disabled:opacity-30">←</button>
          <span className="min-w-0 flex-1 truncate font-mono text-[10px]">/{directory === "." ? "" : directory}</span>
          <span className="text-[9px] text-[var(--luma-text-muted)]">{computer.options.network_access ? "Network on" : "Offline"}</span>
        </div>
        <div className="max-h-[28%] shrink-0 overflow-auto border-b border-[var(--luma-border)] p-1.5">
          {entries.map((entry) => <button key={entry} type="button" onClick={() => void openEntry(entry)} className={`flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[11px] hover:bg-[var(--luma-surface-hover)] ${selectedPath === (directory === "." ? entry : `${directory}/${entry}`) ? "bg-[var(--luma-accent-soft)]" : ""}`}><span className="text-[var(--luma-text-muted)]">{entry.endsWith("/") ? "▰" : "▤"}</span><span className="truncate">{entry.replace(/\/$/, "")}</span></button>)}
          {!entries.length && <p className="px-2 py-2 text-[10px] text-[var(--luma-text-muted)]">Empty directory</p>}
        </div>
        <div className="flex min-h-[130px] flex-1 flex-col overflow-hidden border-b border-[var(--luma-border)]">
          <div className="flex h-8 shrink-0 items-center justify-between px-3"><span className="truncate font-mono text-[10px] text-[var(--luma-text-secondary)]">{selectedPath ?? "File preview"}</span>{selectedPath && <button type="button" onClick={() => void saveFile()} className="rounded border border-[var(--luma-border)] px-2 py-0.5 text-[10px] hover:bg-[var(--luma-surface-hover)]">Save</button>}</div>
          {selectedPath ? <textarea aria-label="Computer file editor" spellCheck={false} value={content} onChange={(event) => setContent(event.target.value)} className="min-h-0 flex-1 resize-none bg-transparent px-3 pb-3 font-mono text-[10px] leading-5 outline-none" /> : <p className="px-3 py-2 text-[10px] leading-4 text-[var(--luma-text-muted)]">Select a file to view or edit it.</p>}
        </div>
        <div className="max-h-[24%] shrink-0 overflow-auto border-b border-[var(--luma-border)] px-3 py-2"><div className="mb-1.5 text-[10px] font-semibold text-[var(--luma-text-secondary)]">Processes</div>{processes.length ? processes.map((process) => <div key={process.id} className="mb-1.5 rounded bg-[var(--luma-surface)] px-2 py-1"><div className="flex items-center justify-between gap-2 text-[10px]"><span className="truncate font-mono">{process.id.slice(0, 12)}</span><span className={process.running ? "text-[var(--luma-success)]" : "text-[var(--luma-text-muted)]"}>{process.running ? "Running" : `Exited ${process.exit_code ?? ""}`}</span></div>{(process.stdout || process.stderr) && <pre className="mt-1 max-h-12 overflow-auto whitespace-pre-wrap text-[9px] text-[var(--luma-text-muted)]">{(process.stdout + process.stderr).slice(-800)}</pre>}</div>) : <p className="text-[10px] text-[var(--luma-text-muted)]">No processes</p>}</div>
        <form onSubmit={(event) => void runCommand(event)} className="flex shrink-0 items-center gap-1.5 px-2 py-2"><span className="font-mono text-[11px] text-[var(--luma-text-muted)]">$</span><input aria-label="Run command in computer" value={command} onChange={(event) => setCommand(event.target.value)} placeholder="Run command…" className="h-7 min-w-0 flex-1 bg-transparent font-mono text-[10px] outline-none placeholder:text-[var(--luma-text-muted)]"/><button type="submit" disabled={!command.trim()} className="rounded border border-[var(--luma-border)] px-2 py-1 text-[10px] hover:bg-[var(--luma-surface-hover)] disabled:opacity-40">Run</button></form>
        {notice && <span role="status" className="px-3 pb-2 text-[10px] text-[var(--luma-success)]">{notice}</span>}
      </>}
    </div>
  );
}
