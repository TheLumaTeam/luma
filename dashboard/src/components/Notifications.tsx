import { useCallback, useEffect, useState } from "react";
import type { NotificationRecord, NotificationSettings, ProposalRecord } from "../../../shared/protocol";

const HELD_BACK: Record<string, string> = { muted: "muted", quiet_hours: "quiet hours", disabled: "notifications off" };

async function call<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status})`);
  return result as T;
}

/** The notification history Core keeps for every Teammate. */
export function NotificationHistory({ agentName }: { agentName: (id: string) => string }) {
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const inbox = await call<{ notifications: NotificationRecord[]; unread: number }>("/api/notifications?limit=100");
      setItems(inbox.notifications); setUnread(inbox.unread); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load]);
  const markRead = async (ids: string[] | null) => {
    try { await call("/api/notifications/read", { ids }); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  return <section className="management-section"><header><div><h2>Notifications</h2><p>Everything your Teammates told you, including what quiet hours held back.</p></div>{unread > 0 && <button type="button" onClick={() => void markRead(null)}>Mark all read ({unread})</button>}</header>
    {error && <p className="management-empty" role="alert">{error}</p>}
    {items.map((item) => {
      const notes = [
        item.priority === "urgent" ? "urgent" : item.priority === "high" ? "needs you" : null,
        item.occurrences > 1 ? `${item.occurrences}×` : null,
        item.suppressed ? `held back: ${HELD_BACK[item.suppressed] ?? item.suppressed}` : null,
      ].filter(Boolean).join(" · ");
      return <div className="management-task-row management-notification" data-unread={item.read_at === null || undefined} key={item.id}>
        <div><strong>{item.title}</strong><p>{item.body}</p><small>{item.agent_id ? `${agentName(item.agent_id)} · ` : ""}{new Date(item.updated_at * 1000).toLocaleString()}{notes ? ` · ${notes}` : ""}</small></div>
        {item.read_at === null && <div className="management-row-actions"><button type="button" onClick={() => void markRead([item.id])}>Mark read</button></div>}
      </div>;
    })}
    {items.length === 0 && !error && <p className="management-empty">No notifications yet.</p>}
  </section>;
}

/** When Teammates may notify you; applied by the gateway with every window closed. */
export function NotificationSettingsSection() {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { call<NotificationSettings>("/api/notifications/settings").then(setSettings).catch((reason: unknown) => setError(String(reason))); }, []);
  if (!settings) return error ? <p className="management-empty" role="alert">{error}</p> : null;
  const save = (change: Partial<NotificationSettings>) => {
    const previous = settings;
    setSettings({ ...settings, ...change }); setError("");
    call<NotificationSettings>("/api/notifications/settings", { ...settings, ...change }).then(setSettings).catch((reason: unknown) => {
      setSettings(previous); setError(reason instanceof Error ? reason.message : String(reason));
    });
  };
  return <section className="management-section management-settings">
    <div><span>Notifications</span><label><input type="checkbox" checked={settings.enabled} onChange={(event) => save({ enabled: event.target.checked })} /> Notify me when Teammates finish, reply, or need me</label></div>
    <div><span>Quiet hours</span><label><input type="checkbox" checked={settings.quiet_hours_enabled} disabled={!settings.enabled} onChange={(event) => save({ quiet_hours_enabled: event.target.checked })} /> {settings.quiet_hours_enabled
      ? <><input type="time" aria-label="Quiet hours start" value={settings.quiet_start} onChange={(event) => save({ quiet_start: event.target.value })} /> to <input type="time" aria-label="Quiet hours end" value={settings.quiet_end} onChange={(event) => save({ quiet_end: event.target.value })} /></>
      : "Off"}</label></div>
    <div><span>With Luma closed</span><label><input type="checkbox" checked={settings.system_fallback} disabled={!settings.enabled} onChange={(event) => save({ system_fallback: event.target.checked })} /> Show system notifications</label></div>
    <div><span>Sound</span><label><input type="checkbox" checked={settings.sound} disabled={!settings.enabled} onChange={(event) => save({ sound: event.target.checked })} /> Play a sound when a Teammate needs you</label></div>
    {settings.muted_agents.length > 0 && <div><span>Muted Teammates</span><strong>{settings.muted_agents.length}</strong></div>}
    {error && <p className="management-empty" role="alert">{error}</p>}
  </section>;
}

/** Actions Teammates suggest, with exactly what runs if approved. */
export function ProposalsSection({ agentName }: { agentName: (id: string) => string }) {
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    try { setProposals(await call<ProposalRecord[]>("/api/proposals")); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load]);
  const resolve = async (id: string, accept: boolean) => {
    setBusy(id);
    try { await call(`/api/proposals/${id}`, { accept }); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(""); }
  };
  if (proposals.length === 0 && !error) return null;
  return <section className="management-section"><header><div><h2>Suggestions</h2><p>Nothing runs until you approve. An approved suggestion runs as a normal task with that teammate’s permissions.</p></div></header>
    {error && <p className="management-empty" role="alert">{error}</p>}
    {proposals.map((proposal) => <div className="management-approval-row" key={proposal.id}>
      <div><strong>{agentName(proposal.agent_id)} · {proposal.title}</strong><p className="management-proposal-reason">{proposal.reason}</p><small>Will run:</small><pre>{proposal.action}</pre>{proposal.from_outside_event && <small>Suggested after a file change or webhook.</small>}</div>
      <div className="management-row-actions"><button type="button" disabled={busy === proposal.id} onClick={() => void resolve(proposal.id, false)}>Dismiss</button><button type="button" disabled={busy === proposal.id} onClick={() => void resolve(proposal.id, true)}>Approve</button></div>
    </div>)}
  </section>;
}
