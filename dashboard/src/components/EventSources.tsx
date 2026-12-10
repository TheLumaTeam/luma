import { useCallback, useEffect, useState } from "react";
import type { EventSourceKind, EventSourceRecord, EventTriggerRecord } from "../../../shared/protocol";

async function call<T>(url: string, body?: unknown, method = "POST"): Promise<T> {
  const response = await fetch(url, body === undefined && method === "POST" ? undefined : { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status})`);
  return result as T;
}

/**
 * Folders and webhooks a Teammate reacts to, and the triggers that start its
 * work from them. Work they start has no network access and asks before
 * changing anything.
 */
export function EventSourcesSection({ agentId, defaultFolder }: { agentId: string; defaultFolder: string | null }) {
  const [sources, setSources] = useState<EventSourceRecord[]>([]);
  const [triggers, setTriggers] = useState<EventTriggerRecord[]>([]);
  const [kind, setKind] = useState<EventSourceKind>("workspace");
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState(defaultFolder ?? "");
  const [token, setToken] = useState<{ url: string; token: string } | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [paths, setPaths] = useState("");
  const [cooldown, setCooldown] = useState(10);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const query = `agent_id=${encodeURIComponent(agentId)}`;
    const [nextSources, nextTriggers] = await Promise.all([
      call<EventSourceRecord[]>(`/api/event-sources?${query}`, undefined, "GET"),
      call<EventTriggerRecord[]>(`/api/event-triggers?${query}`, undefined, "GET"),
    ]);
    setSources(nextSources);
    setTriggers(nextTriggers.filter((trigger) => trigger.source_id));
  }, [agentId]);
  useEffect(() => { void load().catch((reason: unknown) => setError(String(reason))); }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await action(); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const selected = sources.find((source) => source.id === sourceId);

  return <section className="teammates-schedules"><div className="teammates-section-title">OUTSIDE EVENTS</div>
    <p className="teammates-empty-inline">Folders and webhooks this teammate reacts to, even while Luma is closed. Work they start has no network access and asks before changing anything.</p>
    {error && <div className="teammates-error" role="alert">{error}</div>}
    <div className="teammates-schedule-create">
      <label>Source<select value={kind} onChange={(event) => setKind(event.target.value as EventSourceKind)}><option value="workspace">Files in a folder</option><option value="webhook">Local webhook</option></select></label>
      <label>Name<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} placeholder={kind === "workspace" ? "Project files" : "CI builds"} /></label>
      {kind === "workspace" && <label>Folder<input value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="/path/to/project" /></label>}
      <button type="button" disabled={busy || !title.trim() || (kind === "workspace" && !folder.trim())} onClick={() => void run(async () => {
        const created = await call<{ source: EventSourceRecord; token: string | null }>("/api/event-sources", { agent_id: agentId, kind, title: title.trim(), workspace: kind === "workspace" ? folder.trim() : null });
        setTitle("");
        if (created.token && created.source.url) setToken({ url: created.source.url, token: created.token });
      })}>Add source</button>
    </div>
    {token && <div className="teammate-approval"><strong>Copy this token now; it can’t be shown again.</strong><pre>{`curl -X POST ${token.url} \\\n  -H "Authorization: Bearer ${token.token}" \\\n  -H "Content-Type: application/json" -d '{"event":"test"}'`}</pre><div><button type="button" onClick={() => setToken(null)}>Done</button></div></div>}
    {sources.map((source) => <div className="teammate-task" key={source.id}>
      <span className={`teammate-dot ${source.error ? "failed" : source.enabled ? "active" : "stopped"}`} />
      <div><strong>{source.title}</strong><small>{source.kind === "workspace" ? source.workspace : source.url}</small><small>{source.error ?? (!source.enabled ? "Paused" : source.last_event_at ? `Last event ${new Date(source.last_event_at * 1000).toLocaleString()}` : "No events yet")}</small></div>
      <button type="button" disabled={busy} onClick={() => void run(() => call(`/api/event-sources/${source.id}/enabled`, { enabled: !source.enabled || Boolean(source.error) }))}>{source.enabled && !source.error ? "Pause" : source.error ? "Retry" : "Resume"}</button>
      <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Remove ${source.title} and its triggers?`)) void run(() => call(`/api/event-sources/${source.id}`, undefined, "DELETE")); }}>Remove</button>
    </div>)}
    {sources.length > 0 && <div className="teammates-schedule-create">
      <label>When<select value={sourceId} onChange={(event) => setSourceId(event.target.value)}><option value="">Choose a source…</option>{sources.map((source) => <option key={source.id} value={source.id}>{source.kind === "workspace" ? "Files change in" : "A webhook arrives at"} {source.title}</option>)}</select></label>
      <label>Do this<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={2} maxLength={8000} placeholder="Review the changed files and tell me about risky edits." /></label>
      {selected?.kind === "workspace" && <label>Only paths matching<input value={paths} onChange={(event) => setPaths(event.target.value)} placeholder="*.rs, src/** (optional)" /></label>}
      <label>At most every (minutes)<input type="number" min={1} max={1440} value={cooldown} onChange={(event) => setCooldown(Math.max(1, Math.min(1440, Number(event.target.value) || 1)))} /></label>
      <button type="button" disabled={busy || !selected || !prompt.trim()} onClick={() => void run(async () => {
        if (!selected) return;
        await call("/api/event-triggers", { agent_id: agentId, title: `${selected.title}`, prompt: prompt.trim(), event_type: selected.kind === "workspace" ? "workspace.files_changed" : "webhook.received", cooldown_seconds: cooldown * 60, source_id: selected.id, path_filter: selected.kind === "workspace" ? paths.split(",").map((glob) => glob.trim()).filter(Boolean) : [] });
        setPrompt(""); setPaths("");
      })}>Add trigger</button>
    </div>}
    {triggers.map((trigger) => <div className="teammate-task" key={trigger.id}>
      <span className={`teammate-dot ${trigger.enabled ? "active" : "stopped"}`} />
      <div><strong>{trigger.title}</strong><small>{trigger.prompt.slice(0, 140)}{trigger.path_filter?.length ? ` · ${trigger.path_filter.join(", ")}` : ""} · every {Math.round(trigger.cooldown_seconds / 60)}m at most</small></div>
      <button type="button" disabled={busy} onClick={() => void run(() => call(`/api/event-triggers/${trigger.id}`, undefined, "DELETE"))}>Remove</button>
    </div>)}
  </section>;
}
