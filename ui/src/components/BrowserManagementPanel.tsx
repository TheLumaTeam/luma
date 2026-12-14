import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import type { AgentRecord, BrowserView } from "../../../shared/protocol";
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
    try {
      sessionClient.send(message);
    } catch (cause) {
      finish(() => reject(cause instanceof Error ? cause : new Error(String(cause))));
    }
  });
}

const id = () => crypto.randomUUID();
const oneLine = (value: string, limit = 100) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};
const when = (timestamp: number | null) => timestamp === null ? "Never" : new Date(timestamp * 1000).toLocaleString();

type Mode = "agents" | "browser" | "confirm-clear";

/** Compact browser-session manager for Teammate agents. */
export function BrowserManagementPanel({ onClose }: { onClose: () => void }) {
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [selected, setSelected] = useState(0);
  const [view, setView] = useState<BrowserView | null>(null);
  const [mode, setMode] = useState<Mode>("agents");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);

  const agent = agents[selected];
  const agentStart = Math.min(Math.max(0, selected - 4), Math.max(0, agents.length - 9));

  async function loadAgents(showLoading = true) {
    if (showLoading) setLoading(true);
    setError(null);
    try {
      const event = await request({ type: "agents_list", data: { request_id: id() } }, "agents");
      if (!alive.current) return;
      const teammates = event.data.agents.filter((item) => item.kind === "teammates");
      setAgents(teammates);
      setSelected((current) => Math.min(current, Math.max(0, teammates.length - 1)));
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  async function loadBrowser(agentId: string, showLoading = true) {
    if (showLoading) setLoading(true);
    setError(null);
    try {
      const event = await request({ type: "browser_view", data: { request_id: id(), agent_id: agentId } }, "browser_view");
      if (alive.current) setView(event.data.view);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void loadAgents();
    return () => { alive.current = false; };
    // The panel is mounted once; agent selection is handled by the keyboard state below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function perform(action: () => Promise<void>, success?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (alive.current && success) setNotice(success);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function selectAgent() {
    if (!agent) return;
    await perform(async () => {
      const event = await request({ type: "browser_view", data: { request_id: id(), agent_id: agent.id } }, "browser_view");
      setView(event.data.view);
      setMode("browser");
    });
  }

  async function browserAction(action: "browser_take_control" | "browser_release" | "browser_clear") {
    if (!agent) return;
    await perform(async () => {
      if (action === "browser_clear" && view?.in_control) {
        await request({ type: "browser_release", data: { request_id: id(), agent_id: agent.id } }, "browser_view");
      }
      const event = await request({ type: action, data: { request_id: id(), agent_id: agent.id } }, "browser_view");
      setView(event.data.view);
      if (action === "browser_clear") setMode("browser");
    }, action === "browser_take_control" ? "Browser control window opened." : action === "browser_release" ? "Browser control released." : "Browser session cleared.");
  }

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (mode === "confirm-clear") setMode("browser");
      else if (mode === "browser") { setMode("agents"); setView(null); }
      else onClose();
      return;
    }
    if (loading || busy) return;
    if (mode === "confirm-clear") {
      if (input.toLowerCase() === "y") void browserAction("browser_clear");
      else if (input.toLowerCase() === "n") setMode("browser");
      return;
    }
    if (mode === "agents") {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(agents.length - 1, value + 1));
      else if (key.return && agent) void selectAgent();
      else if (input === "r") void loadAgents();
      return;
    }
    if (input === "t" && !view?.in_control) void browserAction("browser_take_control");
    else if (input === "l" && view?.in_control) void browserAction("browser_release");
    else if (input === "c") setMode("confirm-clear");
    else if (input === "r" && agent) void loadBrowser(agent.id);
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={theme.hi}>Browser Management{mode === "browser" ? " · Session" : " · Teammates"}</Text>
        <Text color={theme.dim}>{loading ? "Loading…" : busy ? "Working…" : ""}</Text>
      </Box>
      {error ? <Text color={theme.rem}>{safeText(oneLine(error, 180))}</Text> : null}
      {notice ? <Text color={theme.add}>{safeText(oneLine(notice, 140))}</Text> : null}

      {mode === "agents" ? (
        <Box flexDirection="column" marginTop={1}>
          {agents.length === 0 ? <Text color={theme.dim}>No Teammates found.</Text> : agents.slice(agentStart, agentStart + 9).map((item, offset) => {
            const index = agentStart + offset;
            return <Text key={item.id} color={index === selected ? theme.hi : theme.tx} backgroundColor={index === selected ? theme.sel : undefined}>
              {index === selected ? "❯ " : "  "}{safeText(oneLine(item.name, 64))} <Text color={theme.dim}>· {item.status}</Text>
            </Text>
          })}
          {agent ? <Text color={theme.faint}>Selected: {safeText(agent.id)}</Text> : null}
        </Box>
      ) : mode === "confirm-clear" ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.rem}>Clear browser session for {safeText(agent?.name ?? "this Teammate")}?</Text>
          <Text color={theme.dim}>This clears the saved browser profile/session data.</Text>
          <Text color={theme.tx}>Press y to confirm or n / Esc to cancel.</Text>
        </Box>
      ) : view ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.tx}>Teammate: <Text bold>{safeText(agent?.name ?? view.agent_id)}</Text></Text>
          <Text color={theme.tx}>Title: {safeText(oneLine(view.title ?? "(untitled)", 110))}</Text>
          <Text color={theme.tx}>URL: {safeText(oneLine(view.url ?? "(no page loaded)", 150))}</Text>
          <Text color={theme.dim}>Last updated: {when(view.updated_at)}</Text>
          <Text color={theme.tx}>Control: <Text color={view.in_control ? theme.add : theme.dim}>{view.in_control ? "You have control" : "Agent / no user control"}</Text></Text>
          <Text color={theme.tx}>Screenshot: {view.image ? "Available" : "Not available"}</Text>
          <Text color={theme.faint}>Screenshot contents are not displayed in this panel.</Text>
        </Box>
      ) : <Text color={theme.dim}>No browser view loaded.</Text>}

      <KeyHints hints={mode === "agents" ? ["↑↓ select", "enter open", "r refresh"] : mode === "confirm-clear" ? ["y confirm", "n cancel"] : ["t take control", "l release", "c clear session", "r refresh", "esc back"]} close={{ label: "esc close", onClose }} />
    </Box>
  );
}
