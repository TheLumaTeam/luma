import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import { LEAD_CHECK_IN_SCHEDULE_ID, type AgentPresence, type AgentRecord, type GroupMessage, type GroupRecord, type ScheduleRecord } from "../../../shared/protocol";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

export type GroupsManagementSection = "groups" | "presence";
type CorrelatedEvent<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;

/** A panel-local request waiter with correlation, core errors, and a timeout. */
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
      if (event.type === "error" && event.data.request_id === requestId) finish(() => reject(new Error(event.data.message)));
      else if (event.type === expected && "request_id" in event.data && event.data.request_id === requestId)
        finish(() => resolve(event as CorrelatedEvent<T>));
    });
    const timeout = setTimeout(() => finish(() => reject(new Error("Core did not answer " + expected + " in time."))), 12_000);
    try { sessionClient.send(message); }
    catch (error) { finish(() => reject(error instanceof Error ? error : new Error(String(error)))); }
  });
}

const id = () => crypto.randomUUID();
const oneLine = (value: string, limit = 110) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
};
const when = (timestamp: number) => new Date(timestamp * 1000).toLocaleString();
type Mode = "list" | "create-name" | "create-members" | "confirm-delete" | "transcript" | "compose" | "check-in";

/** Compact Ink manager for Teammate groups and live presence/check-in. */
export function GroupsManagementPanel({ section, onClose }: { section: GroupsManagementSection; onClose: () => void }) {
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [presence, setPresence] = useState<AgentPresence[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [selected, setSelected] = useState(0);
  const [transcriptSelected, setTranscriptSelected] = useState(0);
  const [memberCursor, setMemberCursor] = useState(0);
  const [mode, setMode] = useState<Mode>("list");
  const [name, setName] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [transcriptGroup, setTranscriptGroup] = useState<GroupRecord | null>(null);
  const alive = useRef(true);

  const teammates = agents.filter((agent) => agent.kind === "teammates");
  const selectedGroup = groups[selected];
  const leadSchedule = schedules.find((schedule) => schedule.id === LEAD_CHECK_IN_SCHEDULE_ID);
  const lead = teammates.find((agent) => agent.id === leadSchedule?.agent_id);
  const list = section === "groups" ? groups : teammates;

  async function refresh(showLoading = true) {
    if (showLoading) setLoading(true);
    setError(null);
    try {
      const [agentEvent, dataEvent] = await Promise.all([
        request({ type: "agents_list", data: { request_id: id() } }, "agents"),
        section === "groups"
          ? request({ type: "groups_list", data: { request_id: id() } }, "groups")
          : Promise.all([
              request({ type: "agent_presence_list", data: { request_id: id() } }, "agent_presence"),
              request({ type: "schedules_list", data: { request_id: id(), agent_id: null } }, "schedules"),
            ]),
      ]);
      if (!alive.current) return;
      const nextAgents = agentEvent.data.agents.filter((agent) => agent.kind === "teammates");
      setAgents(nextAgents);
      if (section === "groups") {
        const event = dataEvent as CorrelatedEvent<"groups">;
        setGroups(event.data.groups);
        setSelected((current) => Math.min(current, Math.max(0, event.data.groups.length - 1)));
      } else {
        const [presenceEvent, scheduleEvent] = dataEvent as [CorrelatedEvent<"agent_presence">, CorrelatedEvent<"schedules">];
        const teammateIds = new Set(nextAgents.map((agent) => agent.id));
        setPresence(presenceEvent.data.presence.filter((entry) => teammateIds.has(entry.agent_id)));
        setSchedules(scheduleEvent.data.schedules);
        setSelected((current) => Math.min(current, Math.max(0, nextAgents.length - 1)));
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (alive.current) setLoading(false); }
  }

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
    // This panel is mounted for one section and remounted when the section changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  async function perform(action: () => Promise<void>, success?: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await action();
      if (alive.current) { if (success) setNotice(success); await refresh(false); }
    } catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (alive.current) setBusy(false); }
  }

  async function loadTranscript(group: GroupRecord) {
    setBusy(true); setError(null);
    try {
      const event = await request({ type: "group_transcript", data: { request_id: id(), id: group.id } }, "group_transcript");
      if (alive.current) {
        setTranscriptGroup(group);
        setMessages(event.data.messages);
        setTranscriptSelected(Math.max(0, event.data.messages.length - 1));
        setMode("transcript");
      }
    } catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (alive.current) setBusy(false); }
  }

  async function createGroup() {
    if (!name.trim()) throw new Error("Enter a group name.");
    if (members.length < 2 || members.length > 6) throw new Error("Choose between 2 and 6 Teammates.");
    const event = await request({ type: "group_create", data: { request_id: id(), name: name.trim(), member_ids: members } }, "groups");
    setGroups(event.data.groups);
    setSelected(Math.max(0, event.data.groups.findIndex((group) => group.name === name.trim())));
    setName(""); setMembers([]); setMode("list");
  }

  async function deleteGroup() {
    if (!selectedGroup) return;
    const event = await request({ type: "group_delete", data: { request_id: id(), id: selectedGroup.id } }, "groups");
    setGroups(event.data.groups);
    setSelected((current) => Math.min(current, Math.max(0, event.data.groups.length - 1)));
    setMode("list");
  }

  async function postMessage() {
    if (!transcriptGroup || !draft.trim()) return;
    const event = await request({ type: "group_post", data: { request_id: id(), id: transcriptGroup.id, message: draft.trim() } }, "group_transcript");
    setMessages(event.data.messages);
    setTranscriptSelected(Math.max(0, event.data.messages.length - 1));
    setDraft(""); setMode("transcript");
  }

  async function setCheckIn(agentId: string | null) {
    const event = await request({ type: "check_in_set", data: { request_id: id(), agent_id: agentId } }, "schedules");
    setSchedules(event.data.schedules); setMode("list");
    setNotice(agentId ? "Lead check-in Teammate updated." : "Lead check-ins turned off.");
  }

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (mode === "compose") { setDraft(""); setMode("transcript"); }
      else if (mode === "transcript") { setTranscriptGroup(null); setMessages([]); setMode("list"); }
      else if (mode !== "list") setMode("list");
      else onClose();
      return;
    }
    if (busy || loading) return;
    if (mode === "confirm-delete") {
      if (input.toLowerCase() === "y") void perform(deleteGroup, "Group deleted.");
      else if (input.toLowerCase() === "n") setMode("list");
      return;
    }
    if (mode === "create-name") {
      if (key.tab || key.return) {
        if (!name.trim()) setError("Enter a group name first.");
        else { setError(null); setMode("create-members"); setMemberCursor(0); }
      } else if (key.backspace || key.delete) setName((value) => value.slice(0, -1));
      else if (!key.ctrl && !key.meta && input) setName((value) => (value + input).slice(0, 120));
      return;
    }
    if (mode === "create-members") {
      if (key.upArrow) setMemberCursor((value) => Math.max(0, value - 1));
      else if (key.downArrow) setMemberCursor((value) => Math.min(teammates.length - 1, value + 1));
      else if (input === " ") {
        const teammate = teammates[memberCursor];
        if (teammate) setMembers((current) => current.includes(teammate.id)
          ? current.filter((member) => member !== teammate.id)
          : current.length < 6 ? [...current, teammate.id] : current);
      } else if (key.return) void perform(createGroup, "Group created.");
      return;
    }
    if (mode === "compose") {
      if (key.return) { void perform(postMessage, "Message posted."); return; }
      if (key.backspace || key.delete) setDraft((value) => value.slice(0, -1));
      else if (!key.ctrl && !key.meta && input) setDraft((value) => value + input);
      return;
    }
    if (mode === "check-in") {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(teammates.length - 1, value + 1));
      else if (key.return && teammates[selected]) void perform(() => setCheckIn(teammates[selected]!.id));
      return;
    }
    if (mode === "transcript") {
      if (key.upArrow) setTranscriptSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setTranscriptSelected((value) => Math.min(messages.length - 1, value + 1));
      else if (input === "m") { setDraft(""); setMode("compose"); }
      else if (input === "u" && transcriptGroup) void loadTranscript(transcriptGroup);
      return;
    }
    if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
    else if (key.downArrow) setSelected((value) => Math.min(list.length - 1, value + 1));
    else if (input === "u" || input === "r") void refresh(false);
    else if (section === "groups" && input === "n") {
      if (teammates.length < 2) setError("Create at least two Teammates before making a group.");
      else { setName(""); setMembers([]); setMode("create-name"); setError(null); }
    } else if (section === "groups" && key.return && selectedGroup) void loadTranscript(selectedGroup);
    else if (section === "groups" && input === "x" && selectedGroup) setMode("confirm-delete");
    else if (section === "presence" && input === "c") {
      if (teammates.length === 0) setError("No Teammates available for lead check-ins.");
      else { setSelected(Math.max(0, teammates.findIndex((agent) => agent.id === leadSchedule?.agent_id))); setMode("check-in"); }
    } else if (section === "presence" && input === "o") void perform(() => setCheckIn(null));
  });

  const title = section === "groups" ? "Teammate groups" : "Live presence & check-in";
  const presenceById = new Map(presence.map((entry) => [entry.agent_id, entry]));
  const windowStart = Math.max(0, Math.min(selected - 3, list.length - 8));

  return <Box flexDirection="column" marginTop={1}>
    <Box flexDirection="row" justifyContent="space-between">
      <Text bold color={theme.hi}>{title}</Text>
      {section === "presence" ? <Text color={theme.dim}>Lead: {lead?.name ?? "off"}</Text> : null}
    </Box>
    {loading ? <Text color={theme.dim}>Loading…</Text> : null}
    {error ? <Text color={theme.rem}>{safeText(oneLine(error, 180))}</Text> : null}
    {notice ? <Text color={theme.add}>{safeText(oneLine(notice, 180))}</Text> : null}

    {mode === "create-name" ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>New group · Enter/Tab to choose members · Esc cancel</Text>
      <Text color={theme.hi}>Name: {safeText(name)}█</Text>
    </Box> : mode === "create-members" ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>Choose 2–6 Teammates · Space toggle · Enter create</Text>
      {teammates.map((agent, index) => <Text key={agent.id} color={index === memberCursor ? theme.hi : theme.dim}>
        {index === memberCursor ? "❯ " : "  "}{members.includes(agent.id) ? "[x]" : "[ ]"} {safeText(agent.name)}
      </Text>)}
      <Text color={theme.faint}>{members.length} selected</Text>
    </Box> : mode === "confirm-delete" ? <Text color={theme.rem}>Delete “{safeText(selectedGroup?.name ?? "group")}”? [y/N]</Text>
      : mode === "transcript" || mode === "compose" ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>{transcriptGroup?.name ?? "Group transcript"} · {messages.length} messages</Text>
        {messages.length === 0 ? <Text color={theme.dim}>No messages yet.</Text> : messages.slice(Math.max(0, Math.min(transcriptSelected - 4, messages.length - 8)), Math.max(0, Math.min(transcriptSelected - 4, messages.length - 8)) + 8).map((message) => {
          const author = message.author_id === null ? "You" : agents.find((agent) => agent.id === message.author_id)?.name ?? "Teammate";
          return <Text key={message.id} color={messages.indexOf(message) === transcriptSelected ? theme.hi : theme.dim}>
            {messages.indexOf(message) === transcriptSelected ? "❯ " : "  "}{safeText(author)} · {when(message.created_at)}: {safeText(oneLine(message.text, 120))}
          </Text>;
        })}
        {mode === "compose" ? <Text color={theme.hi}>Message: {safeText(draft)}█</Text> : null}
      </Box> : mode === "check-in" ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>Choose lead check-in Teammate · Enter select</Text>
        {teammates.map((agent, index) => <Text key={agent.id} color={index === selected ? theme.hi : theme.dim}>
          {index === selected ? "❯ " : "  "}{safeText(agent.name)}{agent.id === leadSchedule?.agent_id ? " · current lead" : ""}
        </Text>)}
      </Box> : <Box flexDirection="column" marginTop={1}>
        {!loading && list.length === 0 ? <Text color={theme.dim}>{section === "groups" ? "No groups yet. Press n to create one." : "No Teammates found."}</Text> : null}
        {list.slice(windowStart, windowStart + 8).map((item, index) => {
          const actualIndex = windowStart + index;
          const active = actualIndex === selected;
          if (section === "groups") {
            const group = item as GroupRecord;
            const names = group.member_ids.map((memberId) => agents.find((agent) => agent.id === memberId)?.name ?? "Unknown").join(", ");
            return <Text key={group.id} color={active ? theme.hi : theme.tx}>
              {active ? "❯ " : "  "}{safeText(oneLine(group.name, 38))} <Text color={theme.dim}>· {group.member_ids.length} members · {safeText(oneLine(names, 72))}</Text>
            </Text>;
          }
          const agent = item as AgentRecord;
          const entry = presenceById.get(agent.id);
          const state = entry?.state ?? "idle";
          const detail = entry?.state === "working" ? entry.tool ?? "Working"
            : entry?.state === "waiting_for_workspace" ? "Waiting for workspace"
              : entry?.state === "needs_you" ? "Needs you" : entry?.preview ?? agent.status;
          return <Text key={agent.id} color={active ? theme.hi : theme.tx}>
            {active ? "❯ " : "  "}{safeText(oneLine(agent.name, 28))} <Text color={state === "needs_you" ? theme.rem : state === "working" || state === "waiting_for_workspace" ? theme.acc : theme.dim}>· {state} · {safeText(oneLine(detail, 70))}</Text>
            {entry?.last_reply_at ? <Text color={theme.faint}> · {when(entry.last_reply_at)}</Text> : null}
          </Text>;
        })}
      </Box>}

    {busy ? <Text color={theme.dim}>Working…</Text> : null}
    <Box marginTop={1}>
      <KeyHints hints={mode === "create-name" ? ["type name", "tab members", "enter next"]
        : mode === "create-members" ? ["↑↓ move", "space toggle", "enter create"]
          : mode === "confirm-delete" ? ["y confirm", "n cancel"]
            : mode === "compose" ? ["type message", "enter send"]
              : mode === "transcript" ? ["↑↓ inspect", "m message", "u refresh"]
                : mode === "check-in" ? ["↑↓ choose", "enter set lead"]
                  : section === "groups" ? ["↑↓ select", "enter transcript", "n create", "x delete", "u refresh"]
                    : ["↑↓ select", "c set lead", "o turn off", "r refresh"]}
        close={{ label: "esc close", onClose }} />
    </Box>
  </Box>;
}
