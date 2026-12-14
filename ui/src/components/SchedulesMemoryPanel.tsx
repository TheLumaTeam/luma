import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import type { AgentRecord, MemoryEntry, MemoryScope, ScheduleRecord } from "../../../shared/protocol";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

export type SchedulesMemorySection = "schedules" | "memory";
type CorrelatedEvent<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;
type Mode = "list" | "schedule-agent" | "schedule-kind" | "schedule-title" | "schedule-prompt" | "schedule-time" | "schedule-interval" | "memory-content" | "confirm-delete";

/** Panel-local request waiter with UUID correlation, core errors, and a bounded timeout. */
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
      if (event.type === "error" && event.data.request_id === requestId)
        finish(() => reject(new Error(event.data.message)));
      else if (event.type === expected && "request_id" in event.data && event.data.request_id === requestId)
        finish(() => resolve(event as CorrelatedEvent<T>));
    });
    const timeout = setTimeout(() => finish(() => reject(new Error(`Core did not answer ${expected} in time.`))), 12_000);
    try { sessionClient.send(message); }
    catch (cause) { finish(() => reject(cause instanceof Error ? cause : new Error(String(cause)))); }
  });
}

const id = () => crypto.randomUUID();
const short = (value: string, limit = 100) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};
const when = (timestamp: number) => new Date(timestamp * 1000).toLocaleString();

/** Compact inline manager for scheduled work and user/project memory. */
export function SchedulesMemoryPanel({ section, onClose }: { section: SchedulesMemorySection; onClose: () => void }) {
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [selected, setSelected] = useState(0);
  const [agentSelected, setAgentSelected] = useState(0);
  const [mode, setMode] = useState<Mode>("list");
  const [scheduleKind, setScheduleKind] = useState<"once" | "recurring">("once");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [runAt, setRunAt] = useState("");
  const [interval, setInterval] = useState("3600");
  const [memoryContent, setMemoryContent] = useState("");
  const [memoryScope, setMemoryScope] = useState<"user" | "project">("user");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);

  const teammates = agents.filter((agent) => agent.kind === "teammates");
  const projectScopeId = process.cwd();
  const records = section === "schedules" ? schedules : memories;
  const selectedSchedule = section === "schedules" ? schedules[selected] : undefined;
  const selectedMemory = section === "memory" ? memories[selected] : undefined;

  async function refresh(showLoading = true) {
    if (showLoading) setLoading(true);
    setError(null);
    try {
      if (section === "schedules") {
        const [scheduleEvent, agentEvent] = await Promise.all([
          request({ type: "schedules_list", data: { request_id: id(), agent_id: null } }, "schedules"),
          request({ type: "agents_list", data: { request_id: id() } }, "agents"),
        ]);
        if (!alive.current) return;
        setSchedules(scheduleEvent.data.schedules);
        setAgents(agentEvent.data.agents.filter((agent) => agent.kind === "teammates"));
        setSelected((current) => Math.min(current, Math.max(0, scheduleEvent.data.schedules.length - 1)));
      } else {
        const [userEvent, projectEvent] = await Promise.all([
          request({ type: "memory_list", data: { request_id: id(), scope: "user", scope_id: "default", query: null, limit: 200 } }, "memory"),
          request({ type: "memory_list", data: { request_id: id(), scope: "project", scope_id: projectScopeId, query: null, limit: 200 } }, "memory"),
        ]);
        if (!alive.current) return;
        setMemories([...userEvent.data.entries, ...projectEvent.data.entries].sort((a, b) => b.updated_at - a.updated_at));
        setSelected((current) => Math.min(current, Math.max(0, userEvent.data.entries.length + projectEvent.data.entries.length - 1)));
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (alive.current) setLoading(false); }
  }

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
    // Panel is mounted for one section and remounted when the section changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  async function perform(action: () => Promise<void>, success?: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await action();
      if (alive.current) {
        if (success) setNotice(success);
        await refresh(false);
      }
    } catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (alive.current) setBusy(false); }
  }

  function startSchedule() {
    if (teammates.length === 0) { setError("Create a Teammate before scheduling work."); return; }
    setAgentSelected(0); setTitle(""); setPrompt(""); setRunAt(""); setInterval("3600");
    setScheduleKind("once"); setMode("schedule-agent"); setError(null); setNotice(null);
  }

  async function createSchedule() {
    const agent = teammates[agentSelected];
    if (!agent) throw new Error("Choose a Teammate.");
    if (!title.trim()) throw new Error("Enter a schedule title.");
    if (!prompt.trim()) throw new Error("Enter a prompt.");
    let run_at: number | null = null;
    let every_seconds: number | null = null;
    if (scheduleKind === "once") {
      const milliseconds = Date.parse(runAt);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(runAt.trim()) || !Number.isFinite(milliseconds)) throw new Error("Enter an ISO datetime with timezone (for example 2027-01-15T09:00:00Z).");
      run_at = Math.floor(milliseconds / 1000);
      if (run_at <= Math.floor(Date.now() / 1000)) throw new Error("The one-time schedule must be in the future.");
    } else {
      every_seconds = Number(interval);
      if (!Number.isInteger(every_seconds) || every_seconds < 60 || every_seconds > 31_536_000)
        throw new Error("Interval must be 60 seconds to one year.");
    }
    await request({ type: "schedule_create", data: { request_id: id(), agent_id: agent.id, title: title.trim(), prompt: prompt.trim(), run_at, every_seconds } }, "schedule_saved");
    setMode("list");
  }

  async function addMemory() {
    if (!memoryContent.trim()) throw new Error("Enter memory content.");
    const scope: MemoryScope = memoryScope;
    const scope_id = memoryScope === "user" ? "default" : projectScopeId;
    await request({ type: "memory_add", data: { request_id: id(), scope, scope_id, content: memoryContent.trim(), source: "tui" } }, "memory_saved");
    setMemoryContent(""); setMode("list");
  }

  async function deleteSelected() {
    if (section === "schedules" && selectedSchedule) {
      await request({ type: "schedule_delete", data: { request_id: id(), id: selectedSchedule.id } }, "schedule_deleted");
      setNotice("Schedule deleted.");
    } else if (section === "memory" && selectedMemory) {
      await request({ type: "memory_delete", data: { request_id: id(), id: selectedMemory.id } }, "memory_deleted");
      setNotice("Memory entry deleted.");
    }
    setMode("list");
  }

  async function toggleSchedule(schedule: ScheduleRecord) {
    await request({ type: "schedule_set_enabled", data: { request_id: id(), id: schedule.id, enabled: !schedule.enabled } }, "schedule_saved");
  }

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (mode !== "list") { setMode("list"); setError(null); }
      else onClose();
      return;
    }
    if (loading || busy) return;
    if (mode === "confirm-delete") {
      if (input.toLowerCase() === "y") void perform(deleteSelected);
      else if (input.toLowerCase() === "n") setMode("list");
      return;
    }
    if (mode === "schedule-agent") {
      if (key.upArrow || input === "k") setAgentSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow || input === "j") setAgentSelected((value) => Math.min(teammates.length - 1, value + 1));
      else if (key.return) setMode("schedule-kind");
      return;
    }
    if (mode === "schedule-kind") {
      if (key.leftArrow || key.rightArrow || input === " " || input === "t") setScheduleKind((value) => value === "once" ? "recurring" : "once");
      else if (key.return) setMode("schedule-title");
      return;
    }
    if (mode === "schedule-title" || mode === "schedule-prompt" || mode === "schedule-time" || mode === "schedule-interval" || mode === "memory-content") {
      const setter = mode === "schedule-title" ? setTitle : mode === "schedule-prompt" ? setPrompt : mode === "schedule-time" ? setRunAt : mode === "schedule-interval" ? setInterval : setMemoryContent;
      const value = mode === "schedule-title" ? title : mode === "schedule-prompt" ? prompt : mode === "schedule-time" ? runAt : mode === "schedule-interval" ? interval : memoryContent;
      if (mode === "memory-content" && key.tab) { setMemoryScope((scope) => scope === "user" ? "project" : "user"); return; }
      if (key.return) {
        if (mode === "schedule-title") { if (!title.trim()) setError("Enter a title."); else { setError(null); setMode("schedule-prompt"); } }
        else if (mode === "schedule-prompt") { if (!prompt.trim()) setError("Enter a prompt."); else { setError(null); setMode(scheduleKind === "once" ? "schedule-time" : "schedule-interval"); } }
        else if (mode === "schedule-time" || mode === "schedule-interval") void perform(createSchedule, "Schedule created.");
        else void perform(addMemory, "Memory saved.");
      } else if (key.backspace || key.delete) setter((current) => current.slice(0, -1));
      else if (!key.ctrl && !key.meta && input) setter((current) => (current + input).slice(0, mode === "memory-content" || mode === "schedule-prompt" ? 2000 : 240));
      return;
    }
    if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
    else if (key.downArrow) setSelected((value) => Math.min(records.length - 1, value + 1));
    else if (input === "r" || input === "u") void refresh(false);
    else if (section === "schedules" && input === "n") startSchedule();
    else if (section === "schedules" && input === " " && selectedSchedule) void perform(() => toggleSchedule(selectedSchedule), selectedSchedule.enabled ? "Schedule paused." : "Schedule enabled.");
    else if (section === "memory" && input === "n") { setMemoryContent(""); setMemoryScope("user"); setMode("memory-content"); setError(null); setNotice(null); }
    else if (input === "x" && (selectedSchedule || selectedMemory)) setMode("confirm-delete");
  });

  const windowStart = Math.max(0, Math.min(selected - 3, records.length - 8));
  const titleText = section === "schedules" ? "Schedules" : "Memory";
  return <Box flexDirection="column" marginTop={1}>
    <Box flexDirection="row" justifyContent="space-between">
      <Text bold color={theme.hi}>{titleText}</Text>
      <Text color={theme.dim}>{records.length} entries</Text>
    </Box>
    {loading ? <Text color={theme.dim}>Loading…</Text> : null}
    {error ? <Text color={theme.rem}>{safeText(short(error, 180))}</Text> : null}
    {notice ? <Text color={theme.add}>{safeText(short(notice, 180))}</Text> : null}

    {mode === "schedule-agent" ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>Choose Teammate · ↑↓/j/k · Enter next · Esc cancel</Text>
      {teammates.map((agent, index) => <Text key={agent.id} color={index === agentSelected ? theme.hi : theme.dim}>{index === agentSelected ? "❯ " : "  "}{safeText(agent.name)}</Text>)}
    </Box> : mode === "schedule-kind" ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>Schedule type · ←/→ or Space switch · Enter next</Text>
      <Text color={theme.hi}>{scheduleKind === "once" ? "❯ One-time (ISO datetime)" : "  One-time (ISO datetime)"}</Text>
      <Text color={theme.hi}>{scheduleKind === "recurring" ? "❯ Recurring (interval)" : "  Recurring (interval)"}</Text>
    </Box> : mode === "schedule-title" || mode === "schedule-prompt" || mode === "schedule-time" || mode === "schedule-interval" || mode === "memory-content" ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>{mode === "schedule-title" ? "Schedule title" : mode === "schedule-prompt" ? "Prompt" : mode === "schedule-time" ? "Run at · ISO datetime with timezone" : mode === "schedule-interval" ? "Interval · seconds (60–31536000)" : `Add ${memoryScope} memory · Tab changes scope`}</Text>
      <Text color={theme.hi}>{safeText(mode === "schedule-title" ? title : mode === "schedule-prompt" ? prompt : mode === "schedule-time" ? runAt : mode === "schedule-interval" ? interval : memoryContent)}█</Text>
      {mode === "memory-content" ? <Text color={theme.dim}>Scope: {memoryScope === "user" ? "User" : `Project · ${short(projectScopeId, 72)}`}</Text> : null}
      <Text color={theme.faint}>Enter {mode === "schedule-time" || mode === "schedule-interval" || mode === "memory-content" ? "save" : "next"} · Esc cancel</Text>
    </Box> : mode === "confirm-delete" ? <Text color={theme.rem}>Delete selected {section === "schedules" ? "schedule" : "memory entry"}? [y/N]</Text> : <Box flexDirection="column" marginTop={1}>
      {!loading && records.length === 0 ? <Text color={theme.dim}>{section === "schedules" ? "No schedules. Press n to create one." : "No memory entries. Press n to add one."}</Text> : null}
      {records.slice(windowStart, windowStart + 8).map((record, index) => {
        const active = windowStart + index === selected;
        if (section === "schedules") {
          const schedule = record as ScheduleRecord;
          const cadence = schedule.run_at !== null ? `once · ${when(schedule.run_at)}` : `every ${schedule.every_seconds ?? "?"}s`;
          const agent = teammates.find((item) => item.id === schedule.agent_id)?.name ?? schedule.agent_id;
          return <Box key={schedule.id} flexDirection="column">
            <Text color={active ? theme.hi : theme.tx}>{active ? "❯ " : "  "}{safeText(short(schedule.title, 54))} <Text color={schedule.enabled ? theme.add : theme.dim}>· {schedule.enabled ? "enabled" : "paused"}</Text></Text>
            <Text color={theme.faint}>    {safeText(short(agent, 24))} · {safeText(cadence)} · next {when(schedule.next_run_at)}</Text>
          </Box>;
        }
        const memory = record as MemoryEntry;
        return <Box key={memory.id} flexDirection="column">
          <Text color={active ? theme.hi : theme.tx}>{active ? "❯ " : "  "}{memory.scope === "project" ? "Project" : "User"} · {when(memory.updated_at)}</Text>
          <Text color={theme.faint}>    {safeText(short(memory.content, 150))}</Text>
        </Box>;
      })}
    </Box>}

    {busy ? <Text color={theme.dim}>Working…</Text> : null}
    <Box marginTop={1}>
      <KeyHints hints={mode === "schedule-agent" ? ["↑↓ choose", "enter next"]
        : mode === "schedule-kind" ? ["←→ switch", "enter next"]
          : mode === "confirm-delete" ? ["y confirm", "n cancel"]
            : mode !== "list" ? ["type", "enter next/save"]
              : section === "schedules" ? ["↑↓ select", "n create", "space enable/pause", "x delete", "r refresh"]
                : ["↑↓ select", "n add", "tab scope", "x delete", "r refresh"]}
        close={{ label: "esc close", onClose }} />
    </Box>
  </Box>;
}
