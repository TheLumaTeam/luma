import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import type { AgentRecord, NotificationSettings } from "../../../shared/protocol";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

type CorrelatedEvent<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;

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
      if (event.type === "error" && event.data.request_id === requestId) {
        finish(() => reject(new Error(event.data.message)));
      } else if (event.type === expected && "request_id" in event.data && event.data.request_id === requestId) {
        finish(() => resolve(event as CorrelatedEvent<T>));
      }
    });
    const timeout = setTimeout(() => finish(() => reject(new Error(`Core did not answer ${expected} in time.`))), 12_000);
    try { sessionClient.send(message); }
    catch (error) { finish(() => reject(error instanceof Error ? error : new Error(String(error)))); }
  });
}

const requestId = () => crypto.randomUUID();
const clone = (settings: NotificationSettings): NotificationSettings => ({ ...settings, muted_agents: [...settings.muted_agents] });
const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

type SettingKey = "enabled" | "quiet_hours_enabled" | "quiet_start" | "quiet_end" | "system_fallback" | "sound" | "muted_agents";
type TextField = "quiet_start" | "quiet_end";
const rows: Array<{ key: SettingKey; label: string; description: string }> = [
  { key: "enabled", label: "Notifications", description: "Master notification switch" },
  { key: "quiet_hours_enabled", label: "Quiet hours", description: "Suppress notifications during the selected interval" },
  { key: "quiet_start", label: "Quiet start", description: "Local time, 24-hour HH:MM" },
  { key: "quiet_end", label: "Quiet end", description: "Local time, 24-hour HH:MM" },
  { key: "system_fallback", label: "System fallback", description: "Use macOS notifications when the desktop app is closed" },
  { key: "sound", label: "Notification sound", description: "Play a sound when a notification needs you" },
  { key: "muted_agents", label: "Muted Teammates", description: "Ignore notifications from selected Teammates" },
];

/** Inline notification preferences editor. Draft changes are persisted only with Ctrl+S. */
export function NotificationSettingsPanel({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [draft, setDraft] = useState<NotificationSettings | null>(null);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [selected, setSelected] = useState(0);
  const [agentSelected, setAgentSelected] = useState(0);
  const [editor, setEditor] = useState<TextField | null>(null);
  const [editorValue, setEditorValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);

  const teammates = agents.filter((agent) => agent.kind === "teammates");
  const dirty = Boolean(settings && draft && JSON.stringify(settings) !== JSON.stringify(draft));

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [settingsEvent, agentsEvent] = await Promise.all([
        request({ type: "notification_settings_get", data: { request_id: requestId() } }, "notification_settings"),
        request({ type: "agents_list", data: { request_id: requestId() } }, "agents"),
      ]);
      if (!alive.current) return;
      const next = clone(settingsEvent.data.settings);
      setSettings(next);
      setDraft(clone(next));
      setAgents(agentsEvent.data.agents.filter((agent) => agent.kind === "teammates"));
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (alive.current) setLoading(false); }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
    // Load once for this panel instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save() {
    if (!draft || !dirty || saving) return;
    if (draft.quiet_hours_enabled && (!validTime(draft.quiet_start) || !validTime(draft.quiet_end))) {
      setError("Quiet hours must use valid 24-hour times (HH:MM).");
      return;
    }
    setSaving(true); setError(null); setNotice(null);
    try {
      const event = await request({
        type: "notification_settings_save",
        data: { request_id: requestId(), settings: { ...draft, muted_agents: [...draft.muted_agents] } },
      }, "notification_settings");
      if (alive.current) {
        const saved = clone(event.data.settings);
        setSettings(saved);
        setDraft(clone(saved));
        setNotice("Notification settings saved.");
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (alive.current) setSaving(false); }
  }

  function toggle(key: "enabled" | "quiet_hours_enabled" | "system_fallback" | "sound") {
    setDraft((current) => current ? { ...current, [key]: !current[key] } : current);
    setError(null); setNotice(null);
  }

  function beginEditor(key: TextField) {
    if (!draft) return;
    setEditor(key);
    setEditorValue(draft[key]);
    setError(null);
  }

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (editor) { setEditor(null); setEditorValue(""); }
      else onClose(); // Closing discards the unsaved draft; saving is always explicit.
      return;
    }
    if (loading || saving || !draft) return;

    if (editor) {
      if (key.return) {
        if (!validTime(editorValue)) { setError("Enter a valid 24-hour time, such as 09:30."); return; }
        setDraft((current) => current ? { ...current, [editor]: editorValue } : current);
        setEditor(null); setEditorValue(""); setError(null); setNotice(null);
      } else if (key.backspace || key.delete) setEditorValue((value) => value.slice(0, -1));
      else if (!key.ctrl && !key.meta && /^[0-9:]$/.test(input)) setEditorValue((value) => (value + input).slice(0, 5));
      return;
    }

    if (key.ctrl && input.toLowerCase() === "s") { void save(); return; }
    if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
    else if (key.downArrow) setSelected((value) => Math.min(rows.length - 1, value + 1));
    else if (input === " " || key.return) {
      const row = rows[selected];
      if (!row) return;
      if (row.key === "enabled" || row.key === "quiet_hours_enabled" || row.key === "system_fallback" || row.key === "sound") toggle(row.key);
      else if (row.key === "quiet_start" || row.key === "quiet_end") beginEditor(row.key);
      else if (row.key === "muted_agents") {
        if (teammates.length) setAgentSelected(0);
        else setError("No Teammates are available to mute.");
      }
    } else if (input === "m") {
      if (selected === rows.findIndex((row) => row.key === "muted_agents") && teammates.length) setAgentSelected(0);
    } else if (selected === rows.findIndex((row) => row.key === "muted_agents") && input === "j") {
      setAgentSelected((value) => Math.min(teammates.length - 1, value + 1));
    } else if (selected === rows.findIndex((row) => row.key === "muted_agents") && input === "k") {
      setAgentSelected((value) => Math.max(0, value - 1));
    } else if (selected === rows.findIndex((row) => row.key === "muted_agents") && input === "x") {
      const agent = teammates[agentSelected];
      if (agent) {
        setDraft((current) => current ? {
          ...current,
          muted_agents: current.muted_agents.includes(agent.id)
            ? current.muted_agents.filter((id) => id !== agent.id)
            : [...current.muted_agents, agent.id],
        } : current);
        setError(null); setNotice(null);
      }
    }
  });

  return <Box flexDirection="column" marginTop={1}>
    <Box flexDirection="row" justifyContent="space-between">
      <Text bold color={theme.hi}>Notification settings</Text>
      <Text color={dirty ? theme.acc : theme.dim}>{dirty ? "Unsaved draft" : "Saved"}</Text>
    </Box>
    {loading ? <Text color={theme.dim}>Loading notification preferences…</Text> : null}
    {error ? <Text color={theme.rem}>{safeText(error)}</Text> : null}
    {notice ? <Text color={theme.add}>{safeText(notice)}</Text> : null}

    {editor ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>Edit {editor === "quiet_start" ? "quiet start" : "quiet end"} · HH:MM</Text>
      <Text color={theme.hi}>{editorValue}█</Text>
      <Text color={theme.dim}>Enter apply to draft · Esc cancel</Text>
    </Box> : <Box flexDirection="column" marginTop={1}>
      {rows.map((row, index) => {
        const active = selected === index;
        const value = draft?.[row.key];
        let display = "";
        if (row.key === "enabled" || row.key === "quiet_hours_enabled" || row.key === "system_fallback" || row.key === "sound") display = value ? "ON" : "OFF";
        else if (row.key === "quiet_start" || row.key === "quiet_end") display = String(value ?? "") + "  (Enter edit)";
        else display = `${draft?.muted_agents.length ?? 0} muted  (Enter manage)`;
        return <Box key={row.key} flexDirection="column">
          <Box flexDirection="row">
            <Text color={active ? theme.hi : theme.tx}>{active ? "❯ " : "  "}{row.label}</Text>
            <Box flexGrow={1} />
            <Text color={active ? theme.acc : theme.dim}>{display}</Text>
          </Box>
          {active ? <Text color={theme.faint}>    {row.description}</Text> : null}
        </Box>;
      })}
      {selected === rows.findIndex((row) => row.key === "muted_agents") ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>Muted Teammates · j/k select · x toggle</Text>
        {(() => {
          const mutedAgentIds = draft?.muted_agents ?? [];
          return teammates.length === 0 ? <Text color={theme.dim}>No Teammates available.</Text> : teammates.slice(Math.max(0, Math.min(agentSelected - 3, teammates.length - 7)), Math.max(0, Math.min(agentSelected - 3, teammates.length - 7)) + 7).map((agent, index) => {
            const actualIndex = Math.max(0, Math.min(agentSelected - 3, teammates.length - 7)) + index;
            return <Text key={agent.id} color={actualIndex === agentSelected ? theme.hi : theme.dim}>
              {actualIndex === agentSelected ? "❯ " : "  "}{mutedAgentIds.includes(agent.id) ? "[x]" : "[ ]"} {safeText(agent.name)}
            </Text>;
          });
        })()}
      </Box> : null}
    </Box>}

    {saving ? <Text color={theme.dim}>Saving…</Text> : null}
    <Box marginTop={1}>
      <KeyHints hints={editor ? ["type HH:MM", "enter apply"] : ["↑↓ navigate", "space/enter toggle", "enter edit/manage", "ctrl+s save", ...(dirty ? ["esc discard"] : [])]} close={{ label: "esc close", onClose }} />
    </Box>
  </Box>;
}
