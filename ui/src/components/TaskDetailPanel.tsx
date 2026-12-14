import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import type { TaskActionRecord, TaskRecord, TaskStatus } from "../../../shared/protocol";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

type EventOf<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;
function sendRequest<T extends ServerEvent["type"]>(
  message: ClientMessage,
  expected: T,
): Promise<EventOf<T>> {
  const data = "data" in message ? message.data : null;
  const requestId = data && "request_id" in data ? data.request_id : null;
  if (!requestId) return Promise.reject(new Error("Task request is missing its correlation ID."));

  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = () => {};
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      callback();
    };
    const timeout = setTimeout(
      () => finish(() => reject(new Error(`Timed out waiting for ${expected} (12s).`))),
      12_000,
    );
    unsubscribe = sessionClient.subscribe((event) => {
      if (event.type === "error" && event.data.request_id === requestId) {
        finish(() => reject(new Error(event.data.message)));
      } else if (
        event.type === expected &&
        "request_id" in event.data &&
        event.data.request_id === requestId
      ) {
        finish(() => resolve(event as EventOf<T>));
      }
    });
    try {
      sessionClient.send(message);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

const id = () => crypto.randomUUID();
const terminal = (status: TaskStatus) =>
  status === "completed" || status === "failed" || status === "cancelled" || status === "interrupted";
const canCancel = (status: TaskStatus) =>
  status === "queued" || status === "running" || status === "waiting_for_approval" || status === "waiting_for_input";
const canRetry = (status: TaskStatus) => status === "failed" || status === "interrupted" || status === "paused";
const compact = (value: string, limit = 180) => {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};
const timestamp = (value: number) => new Date(value * 1000).toLocaleString();

type EditorKind = "rename" | "steer" | "reconcile";
type ConfirmKind = "cancel" | "delete";

/** A compact, inline detail and action view for one persisted task. */
export function TaskDetailPanel({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const [task, setTask] = useState<TaskRecord | null>(null);
  const [actions, setActions] = useState<TaskActionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorKind | null>(null);
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const [selectedAction, setSelectedAction] = useState(0);
  const alive = useRef(true);

  const uncertainCount = useMemo(() => actions.filter((action) => action.status === "uncertain").length, [actions]);
  const visibleStart = Math.min(Math.max(0, selectedAction - 2), Math.max(0, actions.length - 5));
  const visibleActions = actions.slice(visibleStart, visibleStart + 5);

  const load = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    setError(null);
    try {
      const [taskEvent, actionEvent] = await Promise.all([
        sendRequest({ type: "tasks_list", data: { request_id: id(), agent_id: null, limit: 100 } }, "tasks"),
        sendRequest({ type: "task_actions_list", data: { request_id: id(), id: taskId } }, "task_actions"),
      ]);
      if (!alive.current) return;
      const found = taskEvent.data.tasks.find((candidate) => candidate.id === taskId);
      if (!found) throw new Error(`Task not found: ${taskId}`);
      setTask(found);
      setActions(actionEvent.data.actions);
      setSelectedAction((current) => Math.min(current, Math.max(0, actionEvent.data.actions.length - 1)));
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current && showLoading) setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);

  const perform = async (operation: () => Promise<void>, success: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await operation();
      if (alive.current) setNotice(success);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const startEditor = (kind: EditorKind) => {
    setEditor(kind);
    setDraft(kind === "rename" ? task?.title ?? "" : kind === "reconcile" ? "I acknowledge that I reviewed the uncertain action effects." : "");
    setError(null);
    setNotice(null);
  };

  const submitEditor = async () => {
    const value = draft.trim();
    if (!value) { setError(editor === "reconcile" ? "Acknowledgement is required." : "Text cannot be empty."); return; }
    const kind = editor;
    if (!kind) return;
    if (kind === "reconcile" && (!/acknowledge/i.test(value) || !/review/i.test(value))) {
      setError('Acknowledgement must explicitly say that you reviewed the uncertain effects and acknowledge them.');
      return;
    }
    await perform(async () => {
      if (kind === "rename") {
        const event = await sendRequest({ type: "task_rename", data: { request_id: id(), id: taskId, title: value } }, "task_saved");
        setTask(event.data.task);
      } else if (kind === "steer") {
        const event = await sendRequest({ type: "task_steer", data: { request_id: id(), id: taskId, message: value } }, "task_saved");
        setTask(event.data.task);
      } else {
        const event = await sendRequest({ type: "task_actions_reconcile", data: { request_id: id(), id: taskId, acknowledgement: value } }, "task_actions_reconciled");
        setNotice(`Reconciled ${event.data.reconciled} uncertain action(s).`);
        await load(false);
      }
      setEditor(null);
      setDraft("");
    }, kind === "rename" ? "Task renamed." : kind === "steer" ? "Steering message sent." : "Journal reconciliation recorded.");
  };

  const runConfirmed = async () => {
    const action = confirm;
    if (!action) return;
    await perform(async () => {
      if (action === "cancel") {
        const event = await sendRequest({ type: "task_cancel", data: { request_id: id(), id: taskId } }, "task_saved");
        setTask(event.data.task);
      } else {
        const event = await sendRequest({ type: "task_delete", data: { request_id: id(), id: taskId } }, "task_deleted");
        if (!event.data.deleted) throw new Error("Task was not deleted.");
        onClose();
        return;
      }
      setConfirm(null);
      await load(false);
    }, action === "cancel" ? "Cancellation requested." : "Task deleted.");
  };

  const retry = () => perform(async () => {
    const event = await sendRequest({ type: "task_retry", data: { request_id: id(), id: taskId } }, "task_saved");
    setTask(event.data.task);
    await load(false);
  }, "Task queued for retry.");

  const cancelEditor = () => {
    setEditor(null);
    setDraft("");
    setError(null);
  };

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (editor) cancelEditor();
      else if (confirm) setConfirm(null);
      else onClose();
      return;
    }
    if (loading || busy) return;

    if (confirm) {
      if (input.toLowerCase() === "y" || key.return) void runConfirmed();
      else if (input.toLowerCase() === "n") setConfirm(null);
      return;
    }

    if (editor) {
      if (key.return) void submitEditor();
      else if (key.backspace || key.delete) setDraft((value) => value.slice(0, -1));
      else if (!key.ctrl && !key.meta && input) setDraft((value) => value + input);
      return;
    }

    if (key.upArrow) setSelectedAction((value) => Math.max(0, value - 1));
    else if (key.downArrow) setSelectedAction((value) => Math.min(Math.max(0, actions.length - 1), value + 1));
    else if (input === "r") void load();
    else if (input === "n") startEditor("rename");
    else if (input === "s" && task?.status === "running") startEditor("steer");
    else if (input === "y" && uncertainCount > 0) startEditor("reconcile");
    else if (input === "t" && task && canCancel(task.status)) setConfirm("cancel");
    else if (input === "x" && task && terminal(task.status)) setConfirm("delete");
    else if (input === "p" && task && canRetry(task.status)) void retry();
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={theme.hi}>Task detail</Text>
        <Text color={theme.faint}>{loading ? "Loading…" : busy ? "Working…" : task ? task.status.replaceAll("_", " ") : ""}</Text>
      </Box>

      {error ? <Text color={theme.rem}>{safeText(compact(error))}</Text> : null}
      {notice ? <Text color={theme.add}>{safeText(compact(notice))}</Text> : null}

      {task ? <Box flexDirection="column" marginTop={1}>
        <Text bold color={theme.tx}>{safeText(compact(task.title, 120))}</Text>
        <Text color={theme.faint}>ID {safeText(task.id)} · attempt {task.attempt} · updated {timestamp(task.updated_at)}</Text>
        <Text color={theme.dim}>Request: {safeText(compact(task.request, 220))}</Text>
        {task.error ? <Text color={theme.rem}>Error: {safeText(compact(task.error, 220))}</Text> : null}
      </Box> : !loading ? <Text color={theme.dim}>Task details unavailable.</Text> : null}

      {editor ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>{editor === "rename" ? "Rename task" : editor === "steer" ? "Steer running task" : "Reconcile uncertain actions"}</Text>
        {editor === "reconcile" ? <Text color={theme.rem}>Review external effects first. This acknowledgement records your decision; it does not undo an action.</Text> : null}
        <Text color={theme.hi}>{safeText(compact(draft, 240))}█</Text>
        {editor === "reconcile" ? <Text color={theme.faint}>State what you checked and whether each uncertain effect occurred.</Text> : null}
        <Text color={theme.faint}>Enter submit · Esc cancel</Text>
      </Box> : null}

      {confirm ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.rem}>{confirm === "delete" ? "Permanently delete this terminal task and its journal?" : "Cancel this task?"}</Text>
        <Text color={theme.faint}>Press y / Enter to confirm, n / Esc to cancel.</Text>
      </Box> : null}

      {!editor && !confirm ? <Box flexDirection="column" marginTop={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold color={theme.acc}>Action journal</Text>
          <Text color={uncertainCount > 0 ? theme.rem : theme.faint}>{uncertainCount} uncertain · {actions.length} entries</Text>
        </Box>
        {actions.length === 0 ? <Text color={theme.dim}>No journal entries.</Text> : visibleActions.map((action, offset) => {
          const index = visibleStart + offset;
          const color = action.status === "uncertain" || action.status === "failed" ? theme.rem : action.status === "finished" || action.status === "reconciled" ? theme.add : theme.dim;
          return <Box key={action.id} flexDirection="column">
            <Text color={index === selectedAction ? theme.hi : color} backgroundColor={index === selectedAction ? theme.sel : undefined}>
              {index === selectedAction ? "❯ " : "  "}#{action.sequence} {safeText(compact(action.tool_name, 32))} · {action.status} · attempt {action.attempt}
            </Text>
            <Text color={theme.faint}>  {safeText(compact(action.input, 110))}</Text>
            {action.output ? <Text color={theme.dim}>  Result: {safeText(compact(action.output, 110))}</Text> : null}
            {action.status === "uncertain" ? <Text color={theme.rem}>  Effect unknown — reconcile after checking.</Text> : null}
            {action.reconciliation ? <Text color={theme.dim}>  Note: {safeText(compact(action.reconciliation, 110))}</Text> : null}
          </Box>;
        })}
        {actions.length > visibleActions.length ? <Text color={theme.faint}>{visibleStart + 1}–{visibleStart + visibleActions.length} of {actions.length}</Text> : null}
      </Box> : null}

      <Box marginTop={1}>
        <KeyHints hints={
          editor ? ["enter submit", "esc cancel"] : confirm ? ["y confirm", "n cancel"] : [
            "↑↓ journal",
            "n rename",
            ...(task?.status === "running" ? ["s steer"] : []),
            ...(task && canRetry(task.status) ? ["p retry"] : []),
            ...(task && canCancel(task.status) ? ["t cancel"] : []),
            ...(uncertainCount > 0 ? ["y reconcile"] : []),
            ...(task && terminal(task.status) ? ["x delete"] : []),
            "r refresh",
          ]
        } close={{ label: "esc close", onClose: editor ? cancelEditor : confirm ? () => setConfirm(null) : onClose }} />
      </Box>
    </Box>
  );
}
