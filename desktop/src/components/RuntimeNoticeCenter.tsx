import { useState } from "react";
import type { NotificationRecord, ProposalRecord, RuntimeEvent } from "../../../shared/protocol";
import { useNotificationInbox } from "../renderer/hooks/useNotificationInbox";

type RuntimeNoticeCenterProps = {
  notices: RuntimeEvent[];
  onDismiss: (eventId: string) => void;
  onDismissAll: () => void;
};

const HELD_BACK: Record<string, string> = { muted: "Muted", quiet_hours: "Quiet hours", disabled: "Notifications off" };

function Suggestion({ proposal, agent, onResolve }: { proposal: ProposalRecord; agent: string; onResolve: (id: string, accept: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const resolve = (accept: boolean) => { setBusy(true); void onResolve(proposal.id, accept).finally(() => setBusy(false)); };
  return <li className="luma-suggestion">
    <span className="luma-runtime-notice-heading"><strong>{proposal.title}</strong><time>{formatNoticeTime(proposal.updated_at)}</time></span>
    <span className="luma-inbox-body">{proposal.reason}</span>
    <details><summary>What {agent} will do</summary><p>{proposal.action}</p></details>
    <span className="luma-inbox-note">{[agent, proposal.from_outside_event ? "after a file change or webhook" : null, proposal.occurrences > 1 ? `suggested ${proposal.occurrences}×` : null].filter(Boolean).join(" · ")}</span>
    <span className="luma-suggestion-actions">
      <button type="button" disabled={busy} onClick={() => resolve(false)}>Dismiss</button>
      <button type="button" className="is-primary" disabled={busy} onClick={() => resolve(true)}>Approve</button>
    </span>
  </li>;
}

function InboxItem({ item, onOpen }: { item: NotificationRecord; onOpen: (item: NotificationRecord) => void }) {
  const note = [
    item.priority === "urgent" || item.priority === "high" ? item.priority === "urgent" ? "Urgent" : "Needs you" : null,
    item.occurrences > 1 ? `${item.occurrences}×` : null,
    item.suppressed ? HELD_BACK[item.suppressed] ?? null : null,
  ].filter(Boolean).join(" · ");
  return <li data-unread={item.read_at === null || undefined}>
    <button type="button" className="luma-inbox-item" onClick={() => onOpen(item)}>
      <span className="luma-runtime-notice-heading">
        <strong>{item.title}</strong>
        <time>{formatNoticeTime(item.updated_at)}</time>
      </span>
      <span className="luma-inbox-body">{item.body}</span>
      {note && <span className="luma-inbox-note">{note}</span>}
    </button>
  </li>;
}

function noticeSummary(event: RuntimeEvent): string {
  const payload = typeof event.payload === "object" && event.payload !== null
    ? event.payload as Record<string, unknown>
    : null;
  const detail = payload
    ? [payload.message, payload.title, payload.name, payload.tool, payload.error, payload.reason, payload.content]
      .find((value): value is string => typeof value === "string" && value.trim().length > 0)
    : undefined;
  if (detail) return detail.length > 180 ? `${detail.slice(0, 177)}…` : detail;
  if (event.task_id) return `Task ${event.task_id}`;
  if (event.agent_id) return `Teammate ${event.agent_id}`;
  return "A runtime event was reported.";
}

function noticeTitle(event: RuntimeEvent): string {
  return event.event_type.split(/[._-]+/).filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ") || "Runtime notice";
}

function formatNoticeTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  return new Date(timestamp * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export default function RuntimeNoticeCenter({ notices, onDismiss, onDismissAll }: RuntimeNoticeCenterProps) {
  const [open, setOpen] = useState(false);
  const inbox = useNotificationInbox();
  const count = inbox.unread + notices.length;
  const suggestions = inbox.proposals.filter((proposal) => proposal.status === "open");
  const openItem = (item: NotificationRecord) => {
    void inbox.markRead([item.id]);
    if (item.agent_id) window.dispatchEvent(new CustomEvent("luma:open-teammate", { detail: item.agent_id }));
    setOpen(false);
  };

  return <div className="luma-runtime-notice-center">
    <button
      type="button"
      className="luma-runtime-notice-trigger"
      aria-expanded={open}
      aria-controls="luma-runtime-notice-panel"
      aria-label={`Notifications, ${count} unread`}
      onClick={() => setOpen((value) => !value)}
    >
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
        <path d="M10 21h4" />
      </svg>
      <span>Activity</span>
      {count > 0 && <span className="luma-runtime-notice-count">{count > 99 ? "99+" : count}</span>}
    </button>
    {open && <section id="luma-runtime-notice-panel" className="luma-runtime-notice-panel" aria-label="Runtime notifications">
      <header>
        <strong>Inbox</strong>
        <div>
          {inbox.unread > 0 && <button type="button" onClick={() => void inbox.markRead(null)}>Mark all read</button>}
          <button type="button" aria-label="Close notifications" onClick={() => setOpen(false)}>×</button>
        </div>
      </header>
      {inbox.error && <p role="alert" className="luma-runtime-notice-empty">{inbox.error}</p>}
      {suggestions.length > 0 && <>
        <header className="luma-runtime-notice-subheader"><strong>Suggestions</strong></header>
        <ul className="luma-inbox">{suggestions.map((proposal) => <Suggestion key={proposal.id} proposal={proposal} agent={inbox.agentName(proposal.agent_id)} onResolve={inbox.resolveProposal} />)}</ul>
        <header className="luma-runtime-notice-subheader"><strong>Notifications</strong></header>
      </>}
      {inbox.notifications.length === 0
        ? <p className="luma-runtime-notice-empty">Nothing from your Teammates yet.</p>
        : <ul className="luma-inbox">{inbox.notifications.map((item) => <InboxItem key={item.id} item={item} onOpen={openItem} />)}</ul>}
      {notices.length > 0 && <header className="luma-runtime-notice-subheader">
        <strong>Runtime activity</strong>
        <div><button type="button" onClick={onDismissAll}>Clear all</button></div>
      </header>}
      {notices.length > 0 && <ul>
        {notices.map((event) => <li key={event.event_id}>
          <div className="luma-runtime-notice-copy">
            <div className="luma-runtime-notice-heading">
              <strong>{noticeTitle(event)}</strong>
              <time>{formatNoticeTime(event.created_at)}</time>
            </div>
            <p>{noticeSummary(event)}</p>
          </div>
          <button type="button" aria-label={`Dismiss ${noticeTitle(event)} notice`} onClick={() => onDismiss(event.event_id)}>×</button>
        </li>)}
      </ul>}
    </section>}
  </div>;
}
