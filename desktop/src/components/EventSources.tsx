import { useState } from "react";
import type { EventSourceKind, EventSourceRecord } from "../../../shared/protocol";

type Props = {
  agentId: string;
  defaultFolder: string | null;
  sources: EventSourceRecord[];
  busy: boolean;
  /** Runs an action with the panel's busy and error handling, then refreshes. */
  perform: (action: () => Promise<unknown>) => Promise<void>;
};

function lastEvent(source: EventSourceRecord): string {
  if (source.error) return source.error;
  if (!source.enabled) return "Paused";
  if (source.last_event_at === null) return "No events yet";
  return `Last event ${new Date(source.last_event_at * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
}

/** A shell command that sends a test delivery, so a new webhook can be checked. */
export function webhookExample(url: string, token: string): string {
  return `curl -X POST ${url} \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"event":"test"}'`;
}

/**
 * Folders and webhooks whose events this Teammate's triggers can react to.
 * The gateway watches them while every window is closed.
 */
export function EventSources({ agentId, defaultFolder, sources, busy, perform }: Props) {
  const [kind, setKind] = useState<EventSourceKind>("workspace");
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState(defaultFolder ?? "");
  const [created, setCreated] = useState<{ url: string; token: string } | null>(null);
  const [copied, setCopied] = useState("");
  const mine = sources.filter((source) => source.agent_id === agentId);
  const ready = title.trim().length > 0 && (kind === "webhook" || folder.trim().length > 0);

  const copy = (label: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => { setCopied(label); window.setTimeout(() => setCopied(""), 1500); });
  };

  return <>
    <div className="luma-settings-subheading"><h3>Outside events</h3><p>Folders and webhooks this Teammate can react to, even while Luma is closed. Work they start has no network access and asks before changing anything.</p></div>
    <div className="luma-settings-form-grid">
      <label>Source<select value={kind} onChange={(event) => setKind(event.target.value as EventSourceKind)} className="luma-input"><option value="workspace">Files in a folder</option><option value="webhook">Local webhook</option></select></label>
      <label>Name<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} className="luma-input" placeholder={kind === "workspace" ? "Project files" : "CI builds"} /></label>
      {kind === "workspace" && <label className="luma-settings-full-field">Folder<span className="luma-event-source-folder"><input value={folder} onChange={(event) => setFolder(event.target.value)} className="luma-input" placeholder="/path/to/project" /><button type="button" className="luma-inspector-action is-ghost" disabled={busy} onClick={() => void window.luma.chooseProjectWorkspace().then((choice) => { if (choice.path) setFolder(choice.path); })}>Choose…</button></span></label>}
    </div>
    <div className="luma-settings-save-row">
      <span>{kind === "workspace" ? "Hidden files and anything in .gitignore are skipped. The folder must be one this Teammate may use." : "Listens on 127.0.0.1 only. Each delivery needs the token shown once after you add it."}</span>
      <button type="button" className="luma-btn-primary" disabled={busy || !ready} onClick={() => void perform(async () => {
        const result = await window.luma.createEventSource({ agentId, kind, title: title.trim(), workspace: kind === "workspace" ? folder.trim() : null });
        setTitle("");
        if (result.token && result.source.url) setCreated({ url: result.source.url, token: result.token });
      })}>Add source</button>
    </div>
    {created && <div className="luma-event-source-secret" role="status">
      <strong>Copy this token now. Luma keeps only a hash of it, so it can’t be shown again.</strong>
      <code>{created.token}</code>
      <pre>{webhookExample(created.url, created.token)}</pre>
      <div>
        <button type="button" className="luma-inspector-action is-ghost" onClick={() => copy("token", created.token)}>{copied === "token" ? "Copied" : "Copy token"}</button>
        <button type="button" className="luma-inspector-action is-ghost" onClick={() => copy("example", webhookExample(created.url, created.token))}>{copied === "example" ? "Copied" : "Copy test command"}</button>
        <button type="button" className="luma-inspector-action" onClick={() => setCreated(null)}>Done</button>
      </div>
    </div>}
    <div className="luma-settings-record-list">
      {mine.map((source) => <div key={source.id}>
        <span><strong>{source.title}</strong><small>{source.kind === "workspace" ? source.workspace : source.url}</small><small className={source.error ? "luma-event-source-error" : undefined}>{lastEvent(source)}</small></span>
        <button type="button" className="luma-inspector-action is-ghost" disabled={busy} onClick={() => void perform(() => window.luma.setEventSourceEnabled(source.id, !source.enabled || Boolean(source.error)))}>{source.enabled && !source.error ? "Pause" : source.error ? "Retry" : "Resume"}</button>
        <button type="button" className="luma-inspector-action is-ghost is-danger" disabled={busy} onClick={() => { if (window.confirm(`Remove ${source.title}? Triggers that use it are removed too.`)) void perform(() => window.luma.deleteEventSource(source.id)); }}>Remove</button>
      </div>)}
      {mine.length === 0 && <p className="luma-settings-empty">No outside sources yet.</p>}
    </div>
  </>;
}
