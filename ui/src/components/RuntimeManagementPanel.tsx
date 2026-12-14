import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import type {
  AgentRecord,
  EventSourceKind,
  EventSourceRecord,
  EventTriggerRecord,
  EventTriggerType,
  NotificationRecord,
  ProposalRecord,
} from "../../../shared/protocol";
import { EVENT_TRIGGER_TYPES } from "../../../shared/protocol";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

export type RuntimeManagementSection = "notifications" | "proposals" | "sources" | "triggers";

type CorrelatedEvent<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;

/** A panel-local request waiter. Every waiter owns its subscription and timeout. */
function request<T extends ServerEvent["type"]>(
  message: ClientMessage,
  expected: T,
): Promise<CorrelatedEvent<T>> {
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
        return;
      }
      if (event.type === expected && "request_id" in event.data && event.data.request_id === requestId)
        finish(() => resolve(event as CorrelatedEvent<T>));
    });
    const timeout = setTimeout(
      () => finish(() => reject(new Error(`Core did not answer ${expected} in time.`))),
      12_000,
    );
    try {
      sessionClient.send(message);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

const id = () => crypto.randomUUID();
const when = (timestamp: number) => new Date(timestamp * 1000).toLocaleString();
const oneLine = (value: string, limit = 100) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

type FormState = {
  agent: number;
  kind: EventSourceKind;
  event: EventTriggerType;
  title: string;
  workspace: string;
  prompt: string;
  cooldown: string;
  source: string;
  paths: string;
};

const initialForm: FormState = {
  agent: 0,
  kind: "workspace",
  event: "workspace.files_changed",
  title: "",
  workspace: "",
  prompt: "",
  cooldown: "5",
  source: "",
  paths: "",
};

const sourceFields = ["agent", "kind", "title", "workspace"] as const;
const triggerFields = ["agent", "event", "title", "prompt", "cooldown", "source", "paths"] as const;

/** Runtime inbox and event automation manager for the Ink TUI. */
export function RuntimeManagementPanel({
  section,
  onClose,
}: {
  section: RuntimeManagementSection;
  onClose: () => void;
}) {
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);
  const [sources, setSources] = useState<EventSourceRecord[]>([]);
  const [triggers, setTriggers] = useState<EventTriggerRecord[]>([]);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(initialForm);
  const [formField, setFormField] = useState(-1);
  const [confirm, setConfirm] = useState<{ label: string; run: () => Promise<void> } | null>(null);
  const alive = useRef(true);

  const records = section === "notifications"
    ? notifications
    : section === "proposals"
      ? proposals
      : section === "sources"
        ? sources
        : triggers;

  async function refresh(showLoading = true) {
    if (showLoading) setLoading(true);
    setError(null);
    try {
      if (section === "notifications") {
        const event = await request(
          { type: "notifications_list", data: { request_id: id(), limit: 100, unread_only: false } },
          "notifications",
        );
        if (alive.current) {
          setNotifications(event.data.notifications);
          setUnread(event.data.unread);
          setSelected((current) => Math.min(current, Math.max(0, event.data.notifications.length - 1)));
        }
      } else if (section === "proposals") {
        const event = await request(
          { type: "proposals_list", data: { request_id: id(), agent_id: null, include_resolved: false } },
          "proposals",
        );
        if (alive.current) {
          setProposals(event.data.proposals);
          setSelected((current) => Math.min(current, Math.max(0, event.data.proposals.length - 1)));
        }
      } else {
        const [agentEvent, listEvent] = await Promise.all([
          request({ type: "agents_list", data: { request_id: id() } }, "agents"),
          section === "sources"
            ? request({ type: "event_sources_list", data: { request_id: id(), agent_id: null } }, "event_sources")
            : request({ type: "event_triggers_list", data: { request_id: id(), agent_id: null } }, "event_triggers"),
        ]);
        if (alive.current) {
          setAgents(agentEvent.data.agents.filter((agent) => agent.kind === "teammates"));
          if (listEvent.type === "event_sources") {
            setSources(listEvent.data.sources);
            setSelected((current) => Math.min(current, Math.max(0, listEvent.data.sources.length - 1)));
          } else {
            setTriggers(listEvent.data.triggers);
            setSelected((current) => Math.min(current, Math.max(0, listEvent.data.triggers.length - 1)));
          }
        }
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
    // The panel is mounted for one section and remounted when the section changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  async function perform(action: () => Promise<void>, success?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (alive.current) {
        if (success) setNotice(success);
        await refresh(false);
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  function askConfirm(label: string, run: () => Promise<void>) {
    setConfirm({ label, run });
  }

  async function markRead(all = false) {
    const item = notifications[selected];
    const ids = all ? null : item && !item.read_at ? [item.id] : [];
    if (!all && (!ids || ids.length === 0)) return;
    await perform(async () => {
      const event = await request(
        { type: "notifications_mark_read", data: { request_id: id(), ids } },
        "notifications_marked",
      );
      setUnread(event.data.unread);
    }, all ? "All notifications marked read." : "Notification marked read.");
  }

  async function resolveProposal(accept: boolean) {
    const item = proposals[selected];
    if (!item) return;
    await perform(async () => {
      await request(
        { type: "proposal_resolve", data: { request_id: id(), id: item.id, accept } },
        "proposal_resolved",
      );
    }, accept ? "Proposal accepted and task queued." : "Proposal dismissed.");
  }

  async function toggleSource(item: EventSourceRecord) {
    await perform(async () => {
      await request(
        { type: "event_source_set_enabled", data: { request_id: id(), id: item.id, enabled: !item.enabled } },
        "event_source_saved",
      );
    }, item.enabled ? "Source paused." : "Source enabled.");
  }

  async function deleteSource(item: EventSourceRecord) {
    await perform(async () => {
      await request({ type: "event_source_delete", data: { request_id: id(), id: item.id } }, "event_source_deleted");
    }, "Source deleted.");
  }

  async function toggleTrigger(item: EventTriggerRecord) {
    await perform(async () => {
      await request(
        { type: "event_trigger_set_enabled", data: { request_id: id(), id: item.id, enabled: !item.enabled } },
        "event_trigger_saved",
      );
    }, item.enabled ? "Trigger paused." : "Trigger enabled.");
  }

  async function deleteTrigger(item: EventTriggerRecord) {
    await perform(async () => {
      await request({ type: "event_trigger_delete", data: { request_id: id(), id: item.id } }, "event_trigger_deleted");
    }, "Trigger deleted.");
  }

  function startCreate() {
    setForm({ ...initialForm, agent: 0 });
    setFormField(0);
    setError(null);
    setNotice(null);
  }

  async function createSource() {
    const agent = agents[form.agent];
    if (!agent) throw new Error("Create a Teammate before adding an event source.");
    if (!form.title.trim()) throw new Error("Enter a source name.");
    if (form.kind === "workspace" && !form.workspace.trim()) throw new Error("Enter a folder path.");
    const event = await request(
      {
        type: "event_source_create",
        data: {
          request_id: id(),
          agent_id: agent.id,
          kind: form.kind,
          title: form.title.trim(),
          workspace: form.kind === "workspace" ? form.workspace.trim() : null,
        },
      },
      "event_source_saved",
    );
    setNotice(event.data.token
      ? `Webhook token (shown once): ${event.data.token}`
      : "Source created.");
  }

  async function createTrigger() {
    const agent = agents[form.agent];
    if (!agent) throw new Error("Create a Teammate before adding a trigger.");
    const cooldown = Number(form.cooldown);
    if (!form.title.trim() || !form.prompt.trim()) throw new Error("Enter both a trigger name and prompt.");
    if (!Number.isInteger(cooldown) || cooldown < 1 || cooldown > 1440)
      throw new Error("Cooldown must be between 1 and 1440 minutes.");
    await request(
      {
        type: "event_trigger_create",
        data: {
          request_id: id(),
          agent_id: agent.id,
          title: form.title.trim(),
          prompt: form.prompt.trim(),
          event_type: form.event,
          cooldown_seconds: cooldown * 60,
          source_id: form.source.trim() || null,
          path_filter: form.paths.split(",").map((path) => path.trim()).filter(Boolean),
        },
      },
      "event_trigger_saved",
    );
    setNotice("Trigger created.");
  }

  const fields = section === "sources" ? sourceFields : triggerFields;
  const visibleFields = fields.filter((field) =>
    !(field === "workspace" && form.kind === "webhook") &&
    !(field === "source" && form.event !== "webhook.received" && form.event !== "workspace.files_changed") &&
    !(field === "paths" && form.event !== "workspace.files_changed"),
  );
  const currentField = visibleFields[formField];

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (confirm) setConfirm(null);
      else if (currentField !== undefined) setFormField(-1);
      else onClose();
      return;
    }
    if (busy || loading) return;
    if (confirm) {
      if (input.toLowerCase() === "y") {
        const run = confirm.run;
        setConfirm(null);
        void perform(run);
      } else if (input.toLowerCase() === "n") setConfirm(null);
      return;
    }
    if (currentField !== undefined) {
      if (key.tab || key.return) {
        if (formField >= visibleFields.length - 1) {
          const submit = section === "sources" ? createSource : createTrigger;
          void perform(submit);
          setFormField(-1);
        } else setFormField((value) => value + 1);
        return;
      }
      if (currentField === "agent" && (key.upArrow || key.downArrow)) {
        setForm((value) => ({ ...value, agent: Math.max(0, Math.min(agents.length - 1, value.agent + (key.downArrow ? 1 : -1))) }));
        return;
      }
      if (currentField === "kind" && (key.leftArrow || key.rightArrow || input === " ")) {
        setForm((value) => ({ ...value, kind: value.kind === "workspace" ? "webhook" : "workspace" }));
        return;
      }
      if (currentField === "event" && (key.leftArrow || key.rightArrow)) {
        setForm((value) => {
          const at = EVENT_TRIGGER_TYPES.indexOf(value.event);
          const next = (at + (key.rightArrow ? 1 : EVENT_TRIGGER_TYPES.length - 1)) % EVENT_TRIGGER_TYPES.length;
          return { ...value, event: EVENT_TRIGGER_TYPES[next]! };
        });
        return;
      }
      if (currentField === "agent" || currentField === "kind" || currentField === "event") return;
      if (key.backspace || key.delete) {
        setForm((value) => ({ ...value, [currentField]: String(value[currentField]).slice(0, -1) }));
      } else if (!key.ctrl && !key.meta && input && input.length > 0) {
        setForm((value) => ({ ...value, [currentField]: value[currentField] + input }));
      }
      return;
    }
    if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
    else if (key.downArrow) setSelected((value) => Math.min(records.length - 1, value + 1));
    else if (input === "r" && section === "notifications") void markRead();
    else if (input === "R" && section === "notifications") void markRead(true);
    else if (input === "a" && section === "proposals" && proposals[selected])
      askConfirm("Accept this proposal and queue its task?", () => resolveProposal(true));
    else if (input === "d" && section === "proposals" && proposals[selected])
      askConfirm("Dismiss this proposal?", () => resolveProposal(false));
    else if (input === "e" && section === "sources" && sources[selected]) void toggleSource(sources[selected]!);
    else if (input === "e" && section === "triggers" && triggers[selected]) void toggleTrigger(triggers[selected]!);
    else if (input === "x" && section === "sources" && sources[selected])
      askConfirm("Delete this source and its triggers?", () => deleteSource(sources[selected]!));
    else if (input === "x" && section === "triggers" && triggers[selected])
      askConfirm("Delete this trigger?", () => deleteTrigger(triggers[selected]!));
    else if (input === "n" && (section === "sources" || section === "triggers")) {
      if (agents.length === 0) setError("No Teammates found. Create one with /teammates first.");
      else startCreate();
    } else if (input === "u") void refresh(false);
  });

  const title = section === "notifications" ? "Notifications"
    : section === "proposals" ? "Proposals"
      : section === "sources" ? "Event sources" : "Event triggers";

  function rowLabel(item: NotificationRecord | ProposalRecord | EventSourceRecord | EventTriggerRecord) {
    if (section === "notifications") {
      const notification = item as NotificationRecord;
      return { title: notification.title, note: `${notification.read_at ? "read" : "unread"} · ${notification.priority} · ${when(notification.created_at)}` };
    }
    if (section === "proposals") {
      const proposal = item as ProposalRecord;
      return { title: proposal.title, note: `${proposal.priority} · ${proposal.status} · ${when(proposal.created_at)}` };
    }
    if (section === "sources") {
      const source = item as EventSourceRecord;
      return { title: source.title, note: `${source.kind} · ${source.enabled ? "enabled" : "paused"} · ${source.agent_id}` };
    }
    const trigger = item as EventTriggerRecord;
    return { title: trigger.title, note: `${trigger.event_type} · ${trigger.enabled ? "enabled" : "paused"} · ${trigger.agent_id}` };
  }

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={theme.hi}>{title}</Text>
        {section === "notifications" ? <Text color={theme.dim}>{unread} unread</Text> : null}
      </Box>
      {loading ? <Text color={theme.dim}>Loading…</Text> : null}
      {error ? <Text color={theme.rem}>{safeText(oneLine(error, 180))}</Text> : null}
      {notice ? <Text color={theme.add}>{safeText(oneLine(notice, 180))}</Text> : null}

      {currentField !== undefined ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.acc}>New {section === "sources" ? "event source" : "event trigger"} · Tab next · Enter continue</Text>
          {visibleFields.map((field, index) => {
            const value = field === "agent" ? agents[form.agent]?.name ?? "Select Teammate"
              : field === "kind" ? form.kind
                : field === "event" ? form.event
                  : String(form[field]);
            const label = field === "agent" ? "Teammate" : field === "kind" ? "Type" : field === "event" ? "Event"
              : field === "workspace" ? "Folder path" : field === "cooldown" ? "Cooldown minutes"
                : field === "source" ? "Source ID (optional)" : field === "paths" ? "Path filters (comma separated)" : field;
            return (
              <Text key={field} color={formField === index ? theme.hi : theme.dim}>
                {formField === index ? "❯ " : "  "}{label}: {safeText(value)}{formField === index && !["agent", "kind", "event"].includes(field) ? "█" : ""}
              </Text>
            );
          })}
          <Text color={theme.faint}>{section === "sources" && form.kind === "webhook" ? "The webhook token is displayed once after creation." : "Esc cancels creation."}</Text>
        </Box>
      ) : confirm ? (
        <Text color={theme.rem}>{confirm.label} [y/N]</Text>
      ) : (
        <>
          {!loading && records.length === 0 ? <Text color={theme.dim}>Nothing here yet.</Text> : null}
          <Box flexDirection="column" marginTop={1}>
            {records.slice(Math.max(0, Math.min(selected - 3, records.length - 8)), Math.max(0, Math.min(selected - 3, records.length - 8)) + 8).map((item, index) => {
              const actualIndex = Math.max(0, Math.min(selected - 3, records.length - 8)) + index;
              const row = rowLabel(item);
              const active = actualIndex === selected;
              return (
                <Box key={item.id}>
                  <Text color={active ? theme.hi : theme.tx} backgroundColor={active ? theme.sel : undefined} wrap="truncate">
                    <Text color={active ? theme.acc : theme.faint}>{active ? "❯ " : "  "}</Text>
                    <Text bold={active}>{safeText(oneLine(row.title, 48))}</Text>
                    <Text color={theme.dim}>  {safeText(oneLine(row.note, 76))}</Text>
                  </Text>
                </Box>
              );
            })}
          </Box>
          {records[selected] ? (
            <Box marginTop={1} marginLeft={2} flexDirection="column">
              {section === "notifications" ? <Text color={theme.dim}>{safeText(oneLine((records[selected] as NotificationRecord).body, 220))}</Text> : null}
              {section === "proposals" ? <Text color={theme.dim}>{safeText(oneLine((records[selected] as ProposalRecord).reason, 180))}{"\n"}{safeText(oneLine((records[selected] as ProposalRecord).action, 220))}</Text> : null}
              {section === "sources" ? <Text color={theme.dim}>{safeText((records[selected] as EventSourceRecord).workspace ?? (records[selected] as EventSourceRecord).url ?? "No path or URL")}{(records[selected] as EventSourceRecord).error ? ` · ${safeText((records[selected] as EventSourceRecord).error!)}` : ""}</Text> : null}
              {section === "triggers" ? <Text color={theme.dim}>{safeText(oneLine((records[selected] as EventTriggerRecord).prompt, 220))}</Text> : null}
            </Box>
          ) : null}
          {busy ? <Text color={theme.dim}>Working…</Text> : null}
        </>
      )}
      <Box marginTop={1}>
        <KeyHints hints={currentField !== undefined
          ? ["tab next", "enter continue", "↑↓ choose Teammate", "←→ change option"]
          : confirm ? ["y confirm", "n cancel"]
            : ["↑↓ select", ...(section === "notifications" ? ["r mark read", "R mark all read"] : []), ...(section === "proposals" ? ["a accept", "d dismiss"] : []), ...(section === "sources" || section === "triggers" ? ["n create", "e enable/pause", "x delete"] : []), "u refresh"]}
          close={{ label: "esc close", onClose }} />
      </Box>
    </Box>
  );
}
