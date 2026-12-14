import { useEffect, useRef, useState } from "react";
import { userError } from "./errors";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import type { DOMElement } from "ink";
import { randomUUID } from "node:crypto";
import { LumaClient } from "./client";
import { startDesktopServer, stopDesktopServer } from "./server";
import type {
  AgentConfiguration,
  AgentRecord,
  AgentStatus,
  ClientMessage,
  RuntimeEvent,
  ServerEvent,
  TaskRecord,
} from "./protocol";
import { useQuestionChoices } from "./components/QuestionPrompt";
import { ExitPrompt } from "./components/ExitPrompt";
import { DeletePrompt, TeammateList } from "./components/teammates/TeammateList";
import type { ListAction } from "./components/teammates/TeammateList";
import { TeammateSettings, settingRows } from "./components/teammates/TeammateSettings";
import { TeammateChat } from "./components/teammates/TeammateChat";
import { taskStatusAfter } from "./components/teammates/model";
import type { ChatLine, SettingId } from "./components/teammates/model";
import { ActionRow } from "./components/ui/ActionRow";
import { PlaceFooter } from "./components/ui/Footer";
import { KeyHints } from "./components/ui/KeyHints";
import { clampIndex, moveIndex } from "./components/ui/choices";
import { PAD, safeText } from "./components/ui/layout";
import { finishTool, startedTool } from "./transcript";
import type { Message } from "./state";
import { theme } from "./theme";
import { useTerminalMouse } from "./hooks/useTerminalMouse";
import { useTerminalFullscreen } from "./hooks/useTerminalFullscreen";
import { isTerminalControlInput } from "./hooks/isTerminalControlInput";

type RequestEvent = Extract<ServerEvent, { data: { request_id: string } }>;
type View = "list" | "settings" | "chat";
type SettingField = "personality" | "workspace" | "skills" | "mascot";
type PendingQuestion = {
  taskId: string;
  questionId: string;
  prompt: string;
  choices: string[];
};

/** A finished call updates the chat line that started it. */
function finishLine(
  lines: ChatLine[],
  result: { name: string; duration_ms?: number; failed?: boolean },
): ChatLine[] {
  const done = finishTool(lines as unknown as Message[], {
    name: result.name,
    duration_ms: result.duration_ms ?? 0,
    failed: result.failed ?? false,
  });
  return done as unknown as ChatLine[];
}

function request<T extends RequestEvent["type"]>(
  client: LumaClient,
  message: ClientMessage,
  expectedType: T,
  requestId: string,
): Promise<Extract<RequestEvent, { type: T }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${expectedType}.`));
    }, 15_000);
    const unsubscribe = client.subscribe((event) => {
      if (
        event.type === "error" &&
        (event.data.request_id === requestId || event.data.request_id === null)
      ) {
        clearTimeout(timer);
        unsubscribe();
        reject(new Error(event.data.message));
        return;
      }
      if (
        event.type === expectedType &&
        "request_id" in event.data &&
        event.data.request_id === requestId
      ) {
        clearTimeout(timer);
        unsubscribe();
        resolve(event as Extract<RequestEvent, { type: T }>);
      }
    });
    try {
      client.send(message);
    } catch (error) {
      clearTimeout(timer);
      unsubscribe();
      reject(error);
    }
  });
}

export function TeammatesManager({
  embedded = false,
  onExit,
  onRequestExit,
  exitConfirmation = false,
  client: sharedClient,
}: {
  embedded?: boolean;
  onExit?: () => void;
  onRequestExit?: () => void;
  exitConfirmation?: boolean;
  client?: LumaClient;
}) {
  const { exit } = useApp();
  const [confirmExit, setConfirmExit] = useState(false);
  const leave = () => {
    if (embedded) onExit?.();
    else setConfirmExit(true);
  };
  const { stdout } = useStdout();
  const [ownedClient] = useState(() => (embedded ? null : new LumaClient()));
  const client = sharedClient ?? ownedClient!;
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [selected, setSelected] = useState(0);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const [view, setView] = useState<View>("list");
  const [editing, setEditing] = useState<SettingField | null>(null);
  const [editValue, setEditValue] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [chatCursor, setChatCursor] = useState(0);
  // Keys arrive faster than the screen renders, so edits work on these live
  // copies; reading `chatInput` and `chatCursor` from the render would apply
  // each key to stale text and put typed characters in the wrong place.
  const chatText = useRef("");
  const chatAt = useRef(0);
  const replaceChat = (next: string | ((value: string) => string)) => {
    const value = typeof next === "function" ? next(chatText.current) : next;
    chatText.current = value;
    setChatInput(value);
    if (chatAt.current > value.length) moveChatCursor(value.length);
  };
  const moveChatCursor = (next: number | ((position: number) => number)) => {
    const position = typeof next === "function" ? next(chatAt.current) : next;
    chatAt.current = position;
    setChatCursor(position);
  };
  const [chatOffset, setChatOffset] = useState(0);
  const [taskStatus, setTaskStatus] = useState<string | null>(null);
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});
  const [settingIndex, setSettingIndex] = useState(0);
  const [fullScreen, setFullScreen] = useState(false);
  const [chatLines, setChatLines] = useState<ChatLine[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [pendingQuestion, setPendingQuestion] =
    useState<PendingQuestion | null>(null);
  const questionChoices = useQuestionChoices(
    pendingQuestion?.questionId,
    pendingQuestion?.choices ?? [],
    chatInput,
  );
  const sequence = useRef(0);
  const polling = useRef(false);
  const rootElement = useRef<DOMElement>(null);
  const chatInputAction = useRef<DOMElement>(null);
  const chatWindowSize = Math.max(5, Math.min(8, (stdout.rows || 24) - 12));
  const chatEnd =
    chatOffset > 0
      ? Math.max(0, chatLines.length - chatOffset)
      : chatLines.length;
  const visibleChatLines = chatLines.slice(
    Math.max(0, chatEnd - chatWindowSize),
    chatEnd,
  );
  useTerminalFullscreen(fullScreen);
  /** An exit prompt is up, so nothing else takes keys or clicks. */
  const blocked = confirmExit || (embedded && exitConfirmation);

  useTerminalMouse(rootElement, (event, contains) => {
    if (blocked || view !== "chat" || !contains(rootElement.current)) return;
    if (event.action === "wheel") {
      setChatOffset((offset) =>
        Math.max(
          0,
          Math.min(
            Math.max(0, chatLines.length - chatWindowSize),
            offset + (event.wheelDirection === "down" ? -3 : 3),
          ),
        ),
      );
    } else if (
      event.action === "press" &&
      event.button === 0 &&
      contains(chatInputAction.current)
    )
      moveChatCursor(chatInput.length);
  });

  const selectedAgent = agents[selected];

  async function refresh(): Promise<AgentRecord[]> {
    const requestId = randomUUID();
    const response = await request(
      client,
      { type: "agents_list", data: { request_id: requestId } },
      "agents",
      requestId,
    );
    setAgents(response.data.agents);
    setSelected((index) =>
      Math.min(index, Math.max(0, response.data.agents.length - 1)),
    );
    return response.data.agents;
  }

  async function createTeammate() {
    const name = newName.trim();
    if (!name || busy) return;
    setBusy(true);
    setError("");
    try {
      const workspace = process.cwd();
      const configuration: AgentConfiguration = {
        system_prompt: "",
        specialization: null,
        mascot: "auto",
        use_global_context: true,
        skills: [],
        provider: null,
        model: null,
        endpoint: null,
        workspace,
        allowed_workspaces: [workspace],
        enabled_tools: [],
        network_access: true,
        permissions: {
          allowed_tools: [
            "read_file",
            "list_directory",
            "search_files",
            "git_status",
            "git_diff",
            "find_symbols",
            "find_references",
            "git_log",
            "git_show",
            "git_blame",
            "git_branches",
            "file_metadata",
            "find_todos",
            "count_lines",
            "inspect_project",
            "list_skills",
            "load_skill",
            "web_search",
            "fetch_url",
          ],
          denied_tools: [],
          auto_approve_read_only: true,
          require_approval_for_mutations: true,
          allow_network: true,
        },
        max_concurrent_tasks: 1,
        recover_interrupted_tasks: false,
      };
      const requestId = randomUUID();
      const response = await request(
        client,
        {
          type: "agent_create",
          data: {
            request_id: requestId,
            name,
            description: null,
            kind: "teammates",
            configuration,
            welcome: true,
          },
        },
        "agent_saved",
        requestId,
      );
      setCreating(false);
      setNewName("");
      const refreshed = await refresh();
      const createdIndex = refreshed.findIndex(
        (agent) => agent.id === response.data.agent.id,
      );
      // Open the chat, where the new Teammate asks what its job is.
      if (createdIndex >= 0) {
        setSelected(createdIndex);
        setChatLines([]);
        setView("chat");
      }
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    if (!embedded) startDesktopServer();
    void client
      .connect()
      .then(async () => {
        if (!active) return;
        setConnected(true);
        await refresh();
      })
      .catch((reason) => {
        if (active) setError(userError(reason));
      });
    return () => {
      active = false;
      if (!embedded) {
        client.disconnect();
        stopDesktopServer();
      }
    };
  }, [client, embedded]);

  async function deleteSelected() {
    const agent = selectedAgent;
    if (!agent || agent.id === "agent_global") return;
    setBusy(true);
    setError("");
    try {
      const requestId = randomUUID();
      const response = await request(
        client,
        { type: "agent_delete", data: { request_id: requestId, id: agent.id } },
        "agent_deleted",
        requestId,
      );
      if (!response.data.deleted) throw new Error("Teammate no longer exists.");
      setConfirmDelete(false);
      setView("list");
      await refresh();
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function toggleSelectedStatus() {
    const agent = selectedAgent;
    if (!agent || busy) return;
    const status: AgentStatus = agent.status === "paused" ? "idle" : "paused";
    setBusy(true);
    setError("");
    try {
      const requestId = randomUUID();
      const response = await request(
        client,
        {
          type: "agent_set_status",
          data: { request_id: requestId, id: agent.id, status },
        },
        "agent_saved",
        requestId,
      );
      setAgents((items) =>
        items.map((item) =>
          item.id === response.data.agent.id ? response.data.agent : item,
        ),
      );
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function saveSetting() {
    if (!selectedAgent || !editing) return;
    setBusy(true);
    setError("");
    try {
      const configuration: AgentConfiguration = {
        ...selectedAgent.configuration,
      };
      if (editing === "personality") configuration.system_prompt = editValue;
      if (editing === "workspace") {
        const workspace = editValue.trim() || null;
        configuration.workspace = workspace;
        configuration.allowed_workspaces = workspace ? [workspace] : [];
      }
      if (editing === "skills")
        configuration.skills = [
          ...new Set(
            editValue
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        ];
      if (editing === "mascot")
        configuration.mascot = editValue.trim() || "auto";
      const requestId = randomUUID();
      const response = await request(
        client,
        {
          type: "agent_update",
          data: {
            request_id: requestId,
            id: selectedAgent.id,
            name: null,
            description: null,
            configuration,
          },
        },
        "agent_saved",
        requestId,
      );
      setAgents((items) =>
        items.map((agent) =>
          agent.id === response.data.agent.id ? response.data.agent : agent,
        ),
      );
      setEditing(null);
      setEditValue("");
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function toggleGlobalContext() {
    if (!selectedAgent) return;
    setBusy(true);
    setError("");
    try {
      const configuration = {
        ...selectedAgent.configuration,
        use_global_context: !selectedAgent.configuration.use_global_context,
      };
      const requestId = randomUUID();
      const response = await request(
        client,
        {
          type: "agent_update",
          data: {
            request_id: requestId,
            id: selectedAgent.id,
            name: null,
            description: null,
            configuration,
          },
        },
        "agent_saved",
        requestId,
      );
      setAgents((items) =>
        items.map((agent) =>
          agent.id === response.data.agent.id ? response.data.agent : agent,
        ),
      );
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function toggleNetworkAccess() {
    if (!selectedAgent) return;
    setBusy(true);
    setError("");
    try {
      const enabled = !(selectedAgent.configuration.network_access ?? true);
      const configuration = {
        ...selectedAgent.configuration,
        network_access: enabled,
        permissions: {
          ...selectedAgent.configuration.permissions,
          allow_network: enabled,
        },
      };
      const requestId = randomUUID();
      const response = await request(
        client,
        {
          type: "agent_update",
          data: {
            request_id: requestId,
            id: selectedAgent.id,
            name: null,
            description: null,
            configuration,
          },
        },
        "agent_saved",
        requestId,
      );
      setAgents((items) =>
        items.map((agent) =>
          agent.id === response.data.agent.id ? response.data.agent : agent,
        ),
      );
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  /** Sends `choice`, else what is typed, else the highlighted answer. */
  async function sendChat(choice?: string) {
    const agent = selectedAgent;
    const prompt =
      choice ??
      (chatInput.trim() || (pendingQuestion && questionChoices.selected) || "");
    if (
      !agent ||
      !prompt ||
      busy ||
      (activeTaskId && pendingQuestion?.taskId !== activeTaskId)
    )
      return;
    setChatOffset(0);
    if (pendingQuestion && activeTaskId === pendingQuestion.taskId) {
      setBusy(true);
      setError("");
      try {
        const requestId = randomUUID();
        await request(
          client,
          {
            type: "task_answer_question",
            data: {
              request_id: requestId,
              id: pendingQuestion.taskId,
              question_id: pendingQuestion.questionId,
              answer: prompt,
            },
          },
          "task_saved",
          requestId,
        );
        setChatLines((lines) => [
          ...lines,
          { id: randomUUID(), role: "user", content: prompt },
          { id: randomUUID(), role: "status", content: "Answer sent." },
        ]);
        setPendingQuestion(null);
        replaceChat("");
        moveChatCursor(0);
      } catch (reason) {
        setError(userError(reason));
      } finally {
        setBusy(false);
      }
      return;
    }
    setChatLines((lines) => [
      ...lines,
      { id: randomUUID(), role: "user", content: prompt },
      {
        id: `pending-${randomUUID()}`,
        role: "assistant",
        content: "Thinking…",
      },
    ]);
    setBusy(true);
    setError("");
    try {
      const requestId = randomUUID();
      const response = await request(
        client,
        {
          type: "task_create",
          data: {
            request_id: requestId,
            agent_id: agent.id,
            request: prompt,
            title: null,
            workspace: agent.configuration.workspace || process.cwd(),
            recover_on_restart: false,
          },
        },
        "task_saved",
        requestId,
      );
      setActiveTaskId(response.data.task.id);
      setTaskStatus("running");
      replaceChat("");
      moveChatCursor(0);
    } catch (reason) {
      setChatLines((lines) => [
        ...lines.filter((line) => line.content !== "Thinking…"),
        {
          id: randomUUID(),
          role: "assistant",
          content: `Could not send message: ${userError(reason)}`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function cancelActiveTask() {
    const taskId = activeTaskId;
    if (!taskId || busy) return;
    setBusy(true);
    setError("");
    try {
      const requestId = randomUUID();
      const response = await request(
        client,
        {
          type: "task_cancel",
          data: { request_id: requestId, id: taskId },
        },
        "task_saved",
        requestId,
      );
      if (response.data.task.status === "cancelled") setActiveTaskId(null);
      setChatLines((lines) => [
        ...lines.filter((line) => line.content !== "Thinking…"),
        {
          id: randomUUID(),
          role: "status",
          content:
            response.data.task.status === "cancelled"
              ? "Task cancelled."
              : "Cancellation requested…",
        },
      ]);
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function approveActiveTask() {
    const taskId = activeTaskId;
    if (!taskId || busy || taskStatus !== "waiting_for_approval") return;
    setBusy(true);
    setError("");
    try {
      const requestId = randomUUID();
      await request(
        client,
        { type: "task_approve", data: { request_id: requestId, id: taskId } },
        "approval_resolved",
        requestId,
      );
      setTaskStatus("running");
      setChatLines((lines) => [
        ...lines,
        { id: randomUUID(), role: "status", content: "Approval granted. Resuming task…" },
      ]);
    } catch (reason) {
      setError(userError(reason));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (view !== "chat" || !selectedAgent) return;
    let active = true;
    const agentId = selectedAgent.id;
    setHistoryLoading(true);
    setChatLines([]);
    replaceChat("");
    moveChatCursor(0);
    setActiveTaskId(null);
    setTaskStatus(null);
    setPendingQuestion(null);
    setError("");

    void (async () => {
      const tasksRequestId = randomUUID();
      const tasksResponse = await request(
        client,
        {
          type: "tasks_list",
          data: { request_id: tasksRequestId, agent_id: agentId, limit: 500 },
        },
        "tasks",
        tasksRequestId,
      );
      const tasks = [...tasksResponse.data.tasks]
        .filter((task) => task.schedule_id === null)
        .sort(
          (left, right) => left.created_at - right.created_at,
        ) as TaskRecord[];

      const events: RuntimeEvent[] = [];
      let cursor = 0;
      while (true) {
        const eventsRequestId = randomUUID();
        const response = await request(
          client,
          {
            type: "events_since",
            data: {
              request_id: eventsRequestId,
              sequence: cursor,
              limit: 1000,
              agent_id: agentId,
            },
          },
          "runtime_events",
          eventsRequestId,
        );
        events.push(...response.data.events);
        const last = response.data.events.at(-1);
        if (!last || response.data.events.length < 1000) break;
        cursor = last.sequence;
      }
      if (!active) return;
      sequence.current = events.at(-1)?.sequence ?? 0;

      const byTask = new Map<string, RuntimeEvent[]>();
      for (const event of events) {
        if (!event.task_id) continue;
        const entries = byTask.get(event.task_id) ?? [];
        entries.push(event);
        byTask.set(event.task_id, entries);
      }

      const restored: ChatLine[] = [];
      for (const task of tasks) {
        // A welcome run or a Teammate's own message has no user text.
        if (task.request)
          restored.push({
            id: `${task.id}-user`,
            role: "user",
            content: task.request,
          });
        for (const event of byTask.get(task.id) ?? []) {
          if (event.event_type !== "task.agent_event") continue;
          const payload = event.payload as { type?: string; data?: unknown };
          if (
            payload.type === "TextDelta" &&
            typeof payload.data === "string"
          ) {
            const last = restored[restored.length - 1];
            if (last?.role === "assistant")
              restored[restored.length - 1] = {
                ...last,
                content: last.content + payload.data,
              };
            else
              restored.push({
                id: event.event_id,
                role: "assistant",
                content: payload.data,
              });
          } else if (
            payload.type === "ToolStarted" &&
            typeof payload.data === "object" &&
            payload.data !== null &&
            "name" in payload.data
          ) {
            const tool = payload.data as { name: string; input?: string };
            restored.push({
              id: event.event_id,
              role: "tool",
              content: `${tool.name}: ${tool.input ?? ""}`,
              // When it started is unknown, so no seconds are counted.
              tool: { ...startedTool(tool.name, tool.input ?? "", 0), startedAt: null },
            });
          } else if (
            payload.type === "ToolFinished" &&
            typeof payload.data === "object" &&
            payload.data !== null &&
            "name" in payload.data
          ) {
            const tool = payload.data as {
              name: string;
              duration_ms?: number;
              failed?: boolean;
            };
            restored.splice(0, restored.length, ...finishLine(restored, tool));
          } else if (
            (payload.type === "SystemMessage" || payload.type === "Error") &&
            typeof payload.data === "string"
          ) {
            restored.push({
              id: event.event_id,
              role: "status",
              content: payload.data,
            });
          } else if (
            payload.type === "QuestionRequired" &&
            typeof payload.data === "object" &&
            payload.data !== null
          ) {
            const question = payload.data as {
              question_id?: string;
              prompt?: string;
              choices?: string[];
            };
            if (
              typeof question.question_id === "string" &&
              typeof question.prompt === "string" &&
              Array.isArray(question.choices)
            ) {
              restored.push({
                id: event.event_id,
                role: "status",
                content: `Question: ${question.prompt}`,
              });
              if (task.status === "waiting_for_input") {
                setPendingQuestion({
                  taskId: task.id,
                  questionId: question.question_id,
                  prompt: question.prompt,
                  choices: question.choices.filter(
                    (choice): choice is string => typeof choice === "string",
                  ),
                });
              }
            }
          }
        }
        // A call a finished task never closed is not still running.
        if (!["queued", "running", "waiting_for_approval", "waiting_for_input"].includes(task.status))
          for (const line of restored)
            if (line.tool?.running) line.tool = { ...line.tool, running: false };
        if (task.error && !["completed", "cancelled"].includes(task.status)) {
          restored.push({
            id: `${task.id}-error`,
            role: "status",
            content: `${task.status.replaceAll("_", " ")}: ${task.error}`,
          });
        }
      }
      setChatLines(restored);
      const activeTask = [...tasks]
        .reverse()
        .find((task) =>
          [
            "queued",
            "running",
            "waiting_for_approval",
            "waiting_for_input",
          ].includes(task.status),
        );
      setActiveTaskId(activeTask?.id ?? null);
      setTaskStatus(activeTask?.status ?? null);
      if (!activeTask || activeTask.status !== "waiting_for_input")
        setPendingQuestion(null);
    })()
      .catch((reason) => {
        if (active) setError(userError(reason));
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });

    return () => {
      active = false;
    };
  }, [client, selectedAgent?.id, view]);

  useEffect(() => {
    if (!activeTaskId || !selectedAgent) return;
    let active = true;
    const poll = async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const requestId = randomUUID();
        const response = await request(
          client,
          {
            type: "events_since",
            data: {
              request_id: requestId,
              sequence: sequence.current,
              limit: 100,
              agent_id: selectedAgent.id,
            },
          },
          "runtime_events",
          requestId,
        );
        if (!active) return;
        for (const event of response.data.events) {
          sequence.current = Math.max(sequence.current, event.sequence);
          if (event.task_id !== activeTaskId) continue;
          if (event.event_type === "task.agent_event") {
            const agentEvent = event.payload as {
              type?: string;
              data?: unknown;
            };
            setTaskStatus((status) => taskStatusAfter(status, agentEvent));
            if (
              agentEvent.type === "TextDelta" &&
              typeof agentEvent.data === "string"
            ) {
              setChatLines((lines) => {
                const next = [...lines];
                const last = next[next.length - 1];
                if (last?.role === "assistant")
                  next[next.length - 1] = {
                    ...last,
                    content:
                      last.content === "Thinking…"
                        ? (agentEvent.data as string)
                        : last.content + (agentEvent.data as string),
                  };
                else
                  next.push({
                    id: randomUUID(),
                    role: "assistant",
                    content: agentEvent.data as string,
                  });
                return next;
              });
            } else if (
              agentEvent.type === "ToolStarted" &&
              typeof agentEvent.data === "object" &&
              agentEvent.data !== null &&
              "name" in agentEvent.data
            ) {
              const tool = agentEvent.data as { name: string; input?: string };
              setChatLines((lines) => [
                ...lines.filter((line) => line.content !== "Thinking…"),
                {
                  id: randomUUID(),
                  role: "tool",
                  content: `${tool.name}: ${tool.input ?? ""}`,
                  tool: startedTool(tool.name, tool.input ?? "", Date.now()),
                },
              ]);
            } else if (
              agentEvent.type === "ToolFinished" &&
              typeof agentEvent.data === "object" &&
              agentEvent.data !== null &&
              "name" in agentEvent.data
            ) {
              const tool = agentEvent.data as {
                name: string;
                duration_ms?: number;
                failed?: boolean;
              };
              setChatLines((lines) => finishLine(lines, tool));
            } else if (
              agentEvent.type === "SystemMessage" &&
              typeof agentEvent.data === "string"
            ) {
              setChatLines((lines) => [
                ...lines.filter((line) => line.content !== "Thinking…"),
                {
                  id: randomUUID(),
                  role: "status",
                  content: agentEvent.data as string,
                },
              ]);
            } else if (
              agentEvent.type === "Error" &&
              typeof agentEvent.data === "string"
            ) {
              setChatLines((lines) => [
                ...lines.filter((line) => line.content !== "Thinking…"),
                {
                  id: randomUUID(),
                  role: "status",
                  content: `Task note: ${agentEvent.data as string}`,
                },
              ]);
            } else if (
              agentEvent.type === "QuestionRequired" &&
              typeof agentEvent.data === "object" &&
              agentEvent.data !== null
            ) {
              const question = agentEvent.data as {
                question_id?: string;
                prompt?: string;
                choices?: string[];
              };
              if (
                typeof question.question_id === "string" &&
                typeof question.prompt === "string" &&
                Array.isArray(question.choices)
              ) {
                const choices = question.choices.filter(
                  (choice): choice is string => typeof choice === "string",
                );
                setPendingQuestion({
                  taskId: activeTaskId,
                  questionId: question.question_id,
                  prompt: question.prompt,
                  choices,
                });
                setChatLines((lines) => [
                  ...lines.filter((line) => line.content !== "Thinking…"),
                  {
                    id: randomUUID(),
                    role: "status",
                    content: `Question: ${question.prompt}`,
                  },
                ]);
              }
            }
          }
          if (
            [
              "task.completed",
              "task.failed",
              "task.cancelled",
              "task.interrupted",
            ].includes(event.event_type)
          ) {
            setChatLines((lines) =>
              lines.filter((line) => line.content !== "Thinking…"),
            );
            if (event.event_type !== "task.completed") {
              const task = event.payload as { error?: string | null };
              if (task.error)
                setChatLines((lines) => [
                  ...lines.filter((line) => line.content !== "Thinking…"),
                  {
                    id: randomUUID(),
                    role: "assistant",
                    content: `**${event.event_type.replace("task.", "").replaceAll("_", " ")}:** ${task.error}`,
                  },
                ]);
            }
            setActiveTaskId(null);
            setPendingQuestion(null);
          }
        }
      } catch (reason) {
        if (active) setError(userError(reason));
      } finally {
        polling.current = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 900);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [activeTaskId, client, selectedAgent]);

  const toggleRun = (id: string) =>
    setExpandedRuns((current) => ({ ...current, [id]: !current[id] }));

  function startCreating() {
    setCreating(true);
    setNewName("");
  }

  function listAction(action: ListAction) {
    if (!selectedAgent) return;
    if (action === "chat") {
      setChatLines([]);
      setView("chat");
    } else if (action === "settings") {
      setSettingIndex(0);
      setView("settings");
    } else if (action === "pause") void toggleSelectedStatus();
    else if (selectedAgent.id !== "agent_global") setConfirmDelete(true);
  }

  function chooseSetting(id: SettingId) {
    const agent = selectedAgent;
    if (!agent || busy) return;
    setSettingIndex(settingRows(agent).findIndex((row) => row.id === id));
    if (id === "global") void toggleGlobalContext();
    else if (id === "network") void toggleNetworkAccess();
    else {
      setEditing(id);
      setEditValue(
        id === "personality"
          ? agent.configuration.system_prompt
          : id === "workspace"
            ? (agent.configuration.workspace ?? "")
            : id === "skills"
              ? agent.configuration.skills.join(", ")
              : agent.configuration.mascot,
      );
    }
  }

  const goBack = () => {
    // Backing out of a step comes before leaving the screen.
    if (creating) {
      setCreating(false);
      setNewName("");
    } else if (confirmDelete) setConfirmDelete(false);
    else if (view === "list") leave();
    else {
      setView("list");
      setEditing(null);
    }
  };

  useInput((input, key) => {
    const chatInput = chatText.current;
    const chatCursor = chatAt.current;
    if (isTerminalControlInput(input)) return;
    // The exit prompt reads its own keys.
    if (blocked) return;
    if ((key.ctrl || key.meta) && input.toLowerCase() === "f") {
      setFullScreen((current) => !current);
      return;
    }
    if ((key.ctrl || key.meta) && input.toLowerCase() === "c") {
      if (creating && newName.length > 0) {
        setNewName("");
      } else if (editing && editValue.length > 0) {
        setEditValue("");
      } else if (view === "chat" && chatInput.length > 0) {
        replaceChat("");
        moveChatCursor(0);
      } else if (activeTaskId) void cancelActiveTask();
      else if (embedded) onRequestExit?.();
      else setConfirmExit(true);
      return;
    }
    if (key.escape) {
      if (creating && newName.length > 0) {
        setNewName("");
        return;
      }
      if (editing && editValue.length > 0) {
        setEditValue("");
        return;
      }
      if (view === "chat" && chatInput.length > 0) {
        replaceChat("");
        moveChatCursor(0);
        return;
      }
    }
    if (busy) return;
    if (creating) {
      if (key.escape) {
        if (newName.length > 0) setNewName("");
        else setCreating(false);
      } else if (key.return) void createTeammate();
      else if (key.backspace || key.delete)
        setNewName((value) => value.slice(0, -1));
      else if (input && !key.ctrl && !key.meta)
        setNewName((value) => value + input);
      return;
    }
    // So does the delete prompt.
    if (confirmDelete) return;
    if (editing) {
      if (key.escape) {
        if (editValue.length > 0) setEditValue("");
        else setEditing(null);
      } else if (key.return) void saveSetting();
      else if (key.backspace || key.delete)
        setEditValue((value) => value.slice(0, -1));
      else if (input && !key.ctrl && !key.meta)
        setEditValue((value) => value + input);
      return;
    }
    if (view === "chat") {
      if ((key.ctrl || key.meta) && input.toLowerCase() === "o") {
        let start = chatLines.findLastIndex((line) => line.role === "tool");
        while (chatLines[start - 1]?.role === "tool") start -= 1;
        const first = chatLines[start];
        if (first) toggleRun(first.id);
        return;
      }
      if (
        (key.ctrl || key.meta) &&
        input.toLowerCase() === "c" &&
        activeTaskId
      ) {
        void cancelActiveTask();
        return;
      }
      if (key.escape) {
        if (chatInput.length > 0) {
          replaceChat("");
          moveChatCursor(0);
          return;
        }
        setView("list");
        return;
      }
      if (pendingQuestion) {
        const picked = questionChoices.handleKey(input, key);
        if (picked.answer) void sendChat(picked.answer);
        if (picked.handled) return;
      }
      if (key.pageUp) {
        setChatOffset((offset) =>
          Math.min(
            Math.max(0, chatLines.length - chatWindowSize),
            offset + chatWindowSize,
          ),
        );
        return;
      }
      if (key.pageDown) {
        setChatOffset((offset) => Math.max(0, offset - chatWindowSize));
        return;
      }
      if (key.end) {
        if (chatInput.length > 0) moveChatCursor(chatInput.length);
        else setChatOffset(0);
        return;
      }
      if (key.home) {
        if (chatInput.length > 0) moveChatCursor(0);
        else setChatOffset(Math.max(0, chatLines.length - chatWindowSize));
        return;
      }
      if (key.return) {
        if (key.shift) {
          replaceChat(
            (value) =>
              value.slice(0, chatCursor) + "\n" + value.slice(chatCursor),
          );
          moveChatCursor(chatCursor + 1);
        } else void sendChat();
        return;
      }
      if (key.backspace || key.delete) {
        if (chatCursor > 0) {
          replaceChat(
            (value) => value.slice(0, chatCursor - 1) + value.slice(chatCursor),
          );
          moveChatCursor(chatCursor - 1);
        }
      } else if (key.leftArrow)
        moveChatCursor((cursor) => Math.max(0, cursor - 1));
      else if (key.rightArrow)
        moveChatCursor((cursor) => Math.min(chatInput.length, cursor + 1));
      else if (input && !key.ctrl && !key.meta) {
        replaceChat(
          (value) =>
            value.slice(0, chatCursor) + input + value.slice(chatCursor),
        );
        moveChatCursor(chatCursor + input.length);
      }
      return;
    }
    if (view === "settings") {
      if (key.escape || input.toLowerCase() === "q") {
        setView("list");
        return;
      }
      const row = selectedAgent
        ? settingRows(selectedAgent).find((item) => item.key === input.toLowerCase())
        : undefined;
      if (row) chooseSetting(row.id);
      return;
    }
    if (input === "q" || key.escape) {
      leave();
      return;
    }
    const letter = input.toLowerCase();
    // Arrows and Enter belong to the list.
    if (letter === "n") startCreating();
    else if (letter === "r")
      void refresh().catch((reason) => setError(userError(reason)));
    else if (letter === "c") listAction("chat");
    else if (letter === "e") listAction("settings");
    else if (letter === "p") listAction("pause");
    else if (letter === "d") listAction("delete");
  });

  const exitPrompt =
    confirmExit && !embedded ? (
      <ExitPrompt title="Exit Teammates?" onExit={exit} onStay={() => setConfirmExit(false)} />
    ) : null;

  if (!connected) {
    return (
      <Box ref={rootElement} flexDirection="column" paddingX={PAD} paddingY={1}>
        {error ? (
          <Text color={theme.rem}>
            Couldn't connect to Luma Core: {safeText(error).replace(/\s+/g, " ")} Check that
            luma-core is installed, then run luma teammates again. Ctrl+C exits.
          </Text>
        ) : (
          <Text color={theme.dim}>Connecting to Luma…</Text>
        )}
        {exitPrompt}
      </Box>
    );
  }

  const listActive = !busy && !blocked;
  const backLabel =
    view !== "list" ? "esc back to Teammates" : embedded ? "esc back to Luma" : "esc exit";

  return (
    <Box
      ref={rootElement}
      flexDirection="column"
      width="100%"
      paddingX={embedded ? 0 : PAD}
      paddingTop={1}
      height={
        fullScreen && stdout.isTTY ? Math.max(1, stdout.rows - 1) : undefined
      }
    >
      {exitPrompt ? null : creating ? (
        <Box flexDirection="column">
          <Text color={theme.dim}>Name the new teammate</Text>
          <Text color={theme.hi}>
            {newName}
            <Text color={theme.acc}>█</Text>
          </Text>
          <Box marginTop={1}>
            <ActionRow
              actions={[
                { id: "create", label: "create", keyName: "enter" },
                { id: "cancel", label: "cancel", keyName: "esc" },
              ]}
              onAction={(id) => {
                if (id === "create") void createTeammate();
                else {
                  setCreating(false);
                  setNewName("");
                }
              }}
              active={listActive}
            />
          </Box>
        </Box>
      ) : view === "list" ? (
        confirmDelete && selectedAgent ? (
          <DeletePrompt
            name={selectedAgent.name}
            active={listActive}
            onDelete={() => void deleteSelected()}
            onKeep={() => setConfirmDelete(false)}
          />
        ) : (
          <Box flexDirection="column">
            <TeammateList
              agents={agents}
              index={clampIndex(selected, agents.length + 1)}
              active={listActive}
              onIndexChange={setSelected}
              onNew={startCreating}
              onAction={listAction}
            />
            <Box marginTop={1}>
              <KeyHints
                hints={["↑↓ select", "n new", "r refresh", "ctrl+f fullscreen", "q quit", "or click"]}
              />
            </Box>
          </Box>
        )
      ) : view === "settings" && selectedAgent ? (
        <TeammateSettings
          agent={selectedAgent}
          index={settingIndex}
          active={listActive}
          editing={editing}
          editValue={editValue}
          onIndexChange={setSettingIndex}
          onChoose={chooseSetting}
          onSave={() => void saveSetting()}
          onCancel={() => {
            setEditing(null);
            setEditValue("");
          }}
        />
      ) : view === "chat" && selectedAgent ? (
        <TeammateChat
          name={selectedAgent.name}
          lines={visibleChatLines}
          loading={historyLoading}
          older={chatOffset > 0}
          taskId={activeTaskId}
          taskStatus={taskStatus}
          input={chatInput}
          cursor={chatCursor}
          question={pendingQuestion}
          questionIndex={questionChoices.active}
          active={!blocked}
          expanded={expandedRuns}
          fill={fullScreen}
          inputRef={chatInputAction}
          onHighlight={questionChoices.highlight}
          onChoose={(index) => {
            const choice = pendingQuestion?.choices[index];
            if (choice) void sendChat(choice);
            else questionChoices.highlight(index);
          }}
          onCancelTask={() => void cancelActiveTask()}
          onApproveTask={() => void approveActiveTask()}
          onToggle={toggleRun}
        />
      ) : null}

      {error ? (
        <Box marginTop={1}>
          <Text color={theme.rem}>{safeText(error)}</Text>
        </Box>
      ) : null}
      {exitPrompt}
      <Box marginTop={1}>
        <PlaceFooter
          left={view === "list" || !selectedAgent ? "Teammates" : selectedAgent.name}
          back={{ label: backLabel, onBack: goBack }}
        />
      </Box>
    </Box>
  );
}
