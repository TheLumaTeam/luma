import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";

import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { theme } from "../theme";
import { KeyHints } from "./ui/KeyHints";
import { safeText } from "./ui/layout";

type ComputerRequest = (action: Record<string, unknown>) => Promise<unknown>;
type ShellSession = {
  id: string;
  processId: string;
  name: string;
  output: string;
  running: boolean;
  seenStdout: number;
  seenStderr: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function TerminalPanel({
  visible,
  request,
  onClose,
}: {
  visible: boolean;
  request: ComputerRequest;
  onClose: () => void;
}) {
  const [sessions, setSessions] = useState<ShellSession[]>([]);
  const [selected, setSelected] = useState(0);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestRef = useRef(request);
  const sessionsRef = useRef(sessions);
  const inputRef = useRef(input);
  const sequence = useRef(0);
  const polling = useRef(false);
  requestRef.current = request;
  sessionsRef.current = sessions;
  inputRef.current = input;

  const updateSessions = (update: (current: ShellSession[]) => ShellSession[]) => {
    const next = update(sessionsRef.current);
    sessionsRef.current = next;
    setSessions(next);
  };

  const startSession = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await requestRef.current({ action: "start" });
      const result = await requestRef.current({ action: "start_process", command: "/bin/sh" });
      if (!isRecord(result) || typeof result.process_id !== "string")
        throw new Error("Core did not return a shell process ID.");
      const number = ++sequence.current;
      const session: ShellSession = {
        id: `shell-${number}`,
        processId: result.process_id,
        name: `shell ${number}`,
        output: "Luma Computer · /workspace\n",
        running: true,
        seenStdout: 0,
        seenStderr: 0,
      };
      const index = sessionsRef.current.length;
      updateSessions((current) => [...current, session]);
      setSelected(index);
      setInput("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (visible && sessionsRef.current.length === 0 && !busy) void startSession();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const interval = setInterval(async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const current = sessionsRef.current;
        const updates = await Promise.all(current.filter((session) => session.running).map(async (session) => {
          const result = await requestRef.current({ action: "process_info", process_id: session.processId });
          if (!isRecord(result)) return null;
          const stdout = typeof result.stdout === "string" ? result.stdout : "";
          const stderr = typeof result.stderr === "string" ? result.stderr : "";
          const stdoutDelta = stdout.slice(session.seenStdout);
          const stderrDelta = stderr.slice(session.seenStderr);
          return {
            id: session.id,
            seenStdout: stdout.length,
            seenStderr: stderr.length,
            running: result.running === true,
            delta: `${stdoutDelta}${stderrDelta ? `\n${stderrDelta}` : ""}`,
          };
        }));
        const byId = new Map(updates.filter((item): item is NonNullable<typeof item> => item !== null).map((item) => [item.id, item]));
        if (byId.size) updateSessions((items) => items.map((session) => {
          const update = byId.get(session.id);
          if (!update) return session;
          return {
            ...session,
            output: (session.output + update.delta).slice(-40_000),
            seenStdout: update.seenStdout,
            seenStderr: update.seenStderr,
            running: update.running,
          };
        }));
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        polling.current = false;
      }
    }, 650);
    return () => clearInterval(interval);
  }, [visible]);

  const active = sessions[selected];

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) return onClose();
    if (key.tab) {
      if (sessionsRef.current.length > 1)
        setSelected((value) => (value + 1) % sessionsRef.current.length);
      return;
    }
    if (key.ctrl && input.toLowerCase() === "n") {
      void startSession();
      return;
    }
    if (key.ctrl && input.toLowerCase() === "c") {
      if (active?.running) {
        void requestRef.current({ action: "stop_process", process_id: active.processId })
          .then(() => updateSessions((items) => items.map((session) => session.id === active.id
            ? { ...session, running: false, output: `${session.output}\n[process stopped]\n` }
            : session)))
          .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
      }
      return;
    }
    if (key.return) {
      const command = inputRef.current;
      if (!command.trim() || !active?.running) return;
      setInput("");
      updateSessions((items) => items.map((session) => session.id === active.id
        ? { ...session, output: `${session.output}$ ${command}\n` }
        : session));
      void requestRef.current({ action: "process_stdin", process_id: active.processId, input: `${command}\n` })
        .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
      return;
    }
    if (key.backspace || key.delete) {
      setInput((value) => value.slice(0, -1));
      return;
    }
    if (!key.ctrl && !key.meta && input && !key.upArrow && !key.downArrow)
      setInput((value) => value + input);
  }, { isActive: visible });

  if (!visible) return null;

  const outputLines = (active?.output ?? "Starting a Computer shell…").split("\n");
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={theme.hi}>Computer terminal</Text>
        <Text color={theme.faint}>{active?.running ? "running" : active ? "stopped" : "starting"}</Text>
      </Box>
      <Box flexDirection="row" gap={2} marginTop={1}>
        {sessions.map((session, index) => (
          <Text key={session.id} color={index === selected ? theme.acc : theme.dim} bold={index === selected}>
            {index === selected ? "[" : " "}{session.name}{index === selected ? "]" : " "}
          </Text>
        ))}
        {busy ? <Text color={theme.faint}>starting…</Text> : null}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {outputLines.slice(-8).map((line, index) => (
          <Text key={`${outputLines.length - 14 + index}-${index}`} color={theme.tx} wrap="truncate-end">{safeText(line)}</Text>
        ))}
      </Box>
      <Box flexDirection="row" marginTop={1}>
        <Text color={theme.acc}>$ </Text>
        <Text color={theme.hi}>{input}{active?.running ? "█" : ""}</Text>
      </Box>
      {error ? <Text color={theme.rem}>{safeText(error)}</Text> : null}
      <Box marginTop={1}>
        <KeyHints hints={["enter run", "ctrl+n new shell", "tab switch", "ctrl+c stop shell"]} close={{ label: "esc close", onClose }} />
      </Box>
      <Text color={theme.faint}>Shells run in the persistent, isolated Luma Computer. Full-screen TTY applications are not supported.</Text>
    </Box>
  );
}
