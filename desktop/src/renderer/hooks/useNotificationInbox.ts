import { useCallback, useEffect, useState } from "react";
import type { NotificationRecord, ProposalRecord, RuntimeEvent } from "../../../../shared/protocol";

/** Runtime events that change the notification history. */
export function changesInbox(event: { type: string; data: unknown }): boolean {
  const events: RuntimeEvent[] = event.type === "runtime_update" && typeof event.data === "object" && event.data !== null && "events" in event.data && Array.isArray(event.data.events)
    ? event.data.events as RuntimeEvent[]
    : event.type === "runtime_notice" && typeof event.data === "object" && event.data !== null && "event" in event.data
      ? [(event.data as { event: RuntimeEvent }).event]
      : [];
  return events.some((item) => item.event_type === "teammate.notification" || item.event_type.startsWith("proposal."));
}

/** The notification history Core keeps, refreshed as new ones arrive. */
export function useNotificationInbox() {
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);
  const [agentNames, setAgentNames] = useState<Map<string, string>>(new Map());
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const inbox = await window.luma.getNotifications(50);
      setNotifications(inbox.notifications);
      setUnread(inbox.unread);
      // An older core has no proposals; the history still works.
      const open = await window.luma.getProposals().catch(() => []);
      setProposals(open);
      if (open.length > 0) {
        const agents = await window.luma.getAgents();
        setAgentNames(new Map(agents.map((agent) => [agent.id, agent.name])));
      }
      setError("");
    } catch (reason) {
      setError(String(reason));
    }
  }, []);

  useEffect(() => {
    void refresh();
    return window.luma.onEvent((event) => { if (changesInbox(event)) void refresh(); });
  }, [refresh]);

  const markRead = useCallback(async (ids: string[] | null) => {
    try {
      setUnread(await window.luma.markNotificationsRead(ids));
      const now = Math.floor(Date.now() / 1000);
      setNotifications((current) => current.map((item) => ids === null || ids.includes(item.id) ? { ...item, read_at: item.read_at ?? now } : item));
    } catch (reason) {
      setError(String(reason));
    }
  }, []);

  const resolveProposal = useCallback(async (id: string, accept: boolean) => {
    try {
      await window.luma.resolveProposal(id, accept);
      setProposals((current) => current.filter((proposal) => proposal.id !== id));
      await refresh();
    } catch (reason) {
      setError(String(reason));
    }
  }, [refresh]);

  const agentName = useCallback((id: string) => agentNames.get(id) ?? "Your Teammate", [agentNames]);

  return { notifications, unread, proposals, agentName, error, markRead, resolveProposal, refresh };
}
