import { useEffect, useRef, useState } from "react";
import { stat } from "node:fs/promises";
import { userError } from "./errors";

import { startDesktopServer, stopDesktopServer } from "./server";

import { LumaClient } from "./client";

import { initialState, type UiState } from "./state";
import { parseModeNotice } from "./mode";
import { finishTool, keepIfSame, snapshotUpdate, startedTool } from "./transcript";
import { sendApproveAndAuto, sendDenyAndStop, stillPending } from "./approval";
import type { Confirmation } from "./approval";

import type { AgentEvent, ServerEvent } from "./protocol";
import type { AppConfig, SupportedProvider } from "./protocol";

export const sessionClient = new LumaClient();
const client = sessionClient;

export function useSession(initialSetup = false) {
  const [state, setState] = useState<UiState>(initialState);
  const pendingModel = useRef<{ provider: string; model: string } | null>(null);
  const commandIdRef = useRef<string | null>(null);
  const modelCacheSupported = useRef(false);
  const modelRequests = useRef<{ cached: string | null; fresh: string | null }>({
    cached: null,
    fresh: null,
  });
  /** Background git checks, whose failures must not reach the transcript. */
  const gitPolls = useRef(new Set<string>());
  /** A request answered before the core said it had heard. */
  const answered = useRef<Confirmation | null>(null);
  const computerRequests = useRef(new Map<string, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
  }>());

  function addMessage(
    role: "user" | "assistant" | "error" | "system",
    content: string,
  ) {
    setState((current) => ({
      ...current,

      messages: [
        ...current.messages,

        {
          id: crypto.randomUUID(),
          role,
          content,
          timestamp: Date.now(),
        },
      ],
    }));
  }

  /**
   * Sends a message, reporting a failure instead of throwing. Key handlers
   * call this, and a throw there would take the whole terminal UI down.
   */
  function trySend(message: import("./protocol").ClientMessage): boolean {
    try {
      client.send(message);
      return true;
    } catch (error) {
      addMessage("error", userError(error));
      return false;
    }
  }

  function refreshCommand(id: string) {
    commandIdRef.current = id;
    setState((current) => ({ ...current, commandLoading: true, commandError: null, commandOutput: null }));
    trySend({ type: "run_command", data: { request_id: crypto.randomUUID(), id, query: null } });
  }

  function handleAgentEvent(event: AgentEvent) {
    setState((current) => {
      const messages = [...current.messages];
      let status = current.status;
      let activeTool = current.activeTool;
      let confirmation = current.confirmation;
      let question = current.question;
      let planText = current.planText;

      switch (event.type) {
        case "Thinking":
          status = "thinking";
          break;

        case "Status": {
          const state = event.data.state.toLowerCase();
          status =
            state === "doing"
              ? "working"
              : state === "talking"
                ? "streaming"
                : state === "waiting"
                  ? "waiting"
                  : state === "error"
                    ? "error"
                    : state === "idle"
                      ? "idle"
                      : "thinking";
          break;
        }

        case "TextDelta": {
          status = "streaming";
          const delta = event.data;

          const lastIndex = messages.length - 1;
          const last = messages[lastIndex];

          if (last && last.role === "assistant") {
            messages[lastIndex] = { ...last, content: last.content + delta };
          } else {
            messages.push({
              id: crypto.randomUUID(),
              role: "assistant",
              content: delta,
              timestamp: Date.now(),
            });
          }
          break;
        }

        case "PlanGenerated":
          planText = event.data;
          messages.push({
            id: crypto.randomUUID(),
            role: "plan",
            content: event.data,
            timestamp: Date.now(),
          });
          status = "thinking";
          break;

        case "ChangePreview":
          messages.push({
            id: crypto.randomUUID(),
            role: "preview",
            content: `${event.data.path}\n${event.data.diff}`,
            timestamp: Date.now(),
          });
          break;

        case "ToolStarted":
          messages.push({
            id: crypto.randomUUID(),
            role: "tool",
            content: `${event.data.name}: ${event.data.input}`,
            timestamp: Date.now(),
            tool: startedTool(event.data.name, event.data.input, Date.now()),
          });
          status = "working";
          activeTool = event.data.name;
          break;

        case "ToolFinished":
          messages.splice(0, messages.length, ...finishTool(messages, event.data));
          status = "thinking";
          activeTool = null;
          break;

        case "ConfirmationRequired":
          status = "waiting";
          confirmation = { name: event.data.name, input: event.data.input };
          break;

        case "QuestionRequired":
          status = "waiting";
          question = event.data;
          break;

        case "SystemMessage":
          {
            const modeNotice = parseModeNotice(event.data);
            if (modeNotice) {
              return { ...current, modeNotice };
            }
          }
          messages.push({
            id: crypto.randomUUID(),
            role: "system",
            content: event.data,
            timestamp: Date.now(),
          });
          break;

        case "Error":
          messages.push({
            id: crypto.randomUUID(),
            role: "error",
            content: event.data,
            timestamp: Date.now(),
          });
          status = "error";
          activeTool = null;
          question = null;
          break;

        case "Cancelled":
          status = "done";
          activeTool = null;
          confirmation = null;
          question = null;
          break;

        case "Finished":
          status = "done";
          activeTool = null;
          confirmation = null;
          question = null;
          break;
      }

      return {
        ...current,
        messages,
        planText,
        status,
        cancelPending:
          event.type === "Cancelled" ||
          event.type === "Finished" ||
          event.type === "Error"
            ? false
            : current.cancelPending,
        activeTool,
        confirmation,
        question,
      };
    });
  }

  function handleEvent(event: ServerEvent) {
    switch (event.type) {
      case "ready":
        modelCacheSupported.current = event.data.features?.includes("model_cache") ?? false;
        setState((current) => ({
          ...current,
          connection: "connected",
          connectionError: null,
        }));
        addMessage("system", `Connected to luma-core v${event.data.version}`);
        try {
          client.send({
            type: "history_list",
            data: { request_id: crypto.randomUUID() },
          });
        } catch {
          /* Startup snapshot will retry on reconnect. */
        }
        break;

      case "session": {
        const pending = stillPending(event.data.session.confirmation, answered.current);
        answered.current = pending.answered;
        const modeNotice = [...event.data.session.messages]
          .reverse()
          .filter((message) => message.role === "system")
          .map((message) => parseModeNotice(message.content))
          .find((notice) => notice !== null) ?? null;
        const snapshot = {
          ...event.data.session,
          messages: event.data.session.messages.filter(
            (message) =>
              message.role !== "system" || parseModeNotice(message.content) === null,
          ),
        };
        setState((current) => ({
          ...current,
          session: event.data.session.info,
          activeChatId: event.data.session.chat_id,
          sessionTabs: (() => {
            const existing = current.sessionTabs.find(
              (tab) => tab.id === event.data.session.chat_id,
            );
            const next: import("./protocol").ChatSummary = existing ?? {
              id: event.data.session.chat_id,
              created_at: Math.floor(Date.now() / 1000),
              updated_at: Math.floor(Date.now() / 1000),
              workspace: event.data.session.info.workspace,
              title: "New session",
              messages: event.data.session.messages.length,
              summary: null,
            };
            return [
              next,
              ...current.sessionTabs.filter((tab) => tab.id !== next.id),
            ].slice(0, 6);
          })(),
          usage: event.data.session.usage,
          ...snapshotUpdate(current, snapshot),
          confirmation: pending.confirmation,
          question: event.data.session.question ?? null,
          autoMode: event.data.session.auto_mode === true,
          executionMode: event.data.session.mode ?? (event.data.session.auto_mode ? "auto" : "normal"),
          modeNotice,
          planText: [...event.data.session.messages].reverse().find((message) => message.role === "plan")?.content ?? null,
        }));
        break;
      }

      case "history_list":
        setState((current) => ({
          ...current,
          archivedChats: event.data.chats,
          sessionTabs: [
            ...current.sessionTabs.map(
              (tab) =>
                event.data.chats.find((chat) => chat.id === tab.id) ?? tab,
            ),
            ...event.data.chats.filter(
              (chat) => !current.sessionTabs.some((tab) => tab.id === chat.id),
            ),
          ].slice(0, 6),
        }));
        break;

      case "commands":
        setState((current) => ({ ...current, commands: event.data.commands }));
        break;

      case "command_output":
        gitPolls.current.delete(event.data.request_id);
        setState((current) => {
          if (event.data.id === "git_status") {
            try {
              const value = JSON.parse(event.data.content) as {
                branch?: string;
                files?: Array<{ path?: string; kind?: string }>;
              };
              const gitStatus = keepIfSame(current.gitStatus, {
                branch: value.branch ?? "HEAD",
                files: (value.files ?? []).filter(
                  (file): file is { path: string; kind?: string } =>
                    typeof file.path === "string",
                ),
              });
              return gitStatus === current.gitStatus
                ? current
                : { ...current, gitStatus };
            } catch {
              return current;
            }
          }
          return {
            ...current,
            commandOutput: { id: event.data.id, content: event.data.content },
            commandLoading: false,
            commandError: null,
          };
        });
        break;

      case "computer_result": {
        const pending = computerRequests.current.get(event.data.request_id);
        if (pending) {
          computerRequests.current.delete(event.data.request_id);
          pending.resolve(event.data.result);
        }
        break;
      }

      case "runtime_notice":
        setState((current) => ({
          ...current,
          runtimeNotices: [
            ...current.runtimeNotices.filter(
              (notice) => notice.event_id !== event.data.event.event_id,
            ),
            event.data.event,
          ].slice(-4),
        }));
        break;

      case "task_saved":
        if (commandIdRef.current === "tasks") {
          client.send({
            type: "run_command",
            data: { request_id: crypto.randomUUID(), id: "tasks", query: null },
          });
        }
        break;

      case "approval_resolved":
        if (commandIdRef.current === "approvals") {
          client.send({
            type: "run_command",
            data: {
              request_id: crypto.randomUUID(),
              id: "approvals",
              query: null,
            },
          });
        }
        break;

      case "agent":
        if (event.data.event.type === "Usage") {
          const usage = event.data.event.data;
          setState((current) => ({
            ...current,
            // A call without usage says nothing about the context size.
            lastPromptTokens:
              usage.reported === false
                ? current.lastPromptTokens
                : usage.prompt_tokens,
            usage: {
              prompt_tokens: current.usage.prompt_tokens + usage.prompt_tokens,
              completion_tokens:
                current.usage.completion_tokens + usage.completion_tokens,
              total_tokens: current.usage.total_tokens + usage.total_tokens,
              cost_usd_micros:
                current.usage.cost_usd_micros +
                Math.round(usage.cost_usd * 1_000_000),
              unpriced_calls:
                (current.usage.unpriced_calls ?? 0) +
                (usage.priced ? 0 : 1),
            },
          }));
        }
        if (event.data.event.type === "ConfirmationRequired") answered.current = null;
        handleAgentEvent(event.data.event);
        if (event.data.event.type === "Finished") {
          try {
            client.send({
              type: "history_list",
              data: { request_id: crypto.randomUUID() },
            });
          } catch {
            /* Session remains available; refresh on next open. */
          }
        }
        break;

      case "model_changed":
        addMessage("system", `Model changed to ${event.data.model}`);
        setState((current) => ({
          ...current,
          session: {
            ...current.session,
            provider: event.data.provider,
            model: event.data.model,
          },
        }));
        break;

      case "providers":
        setState((current) =>
          current.modelPicker
            ? {
                ...current,
                modelPicker: {
                  ...current.modelPicker,
                  providers: event.data.providers,
                },
              }
            : current,
        );
        break;

      case "models": {
        const fromCache = event.data.request_id === modelRequests.current.cached;
        const fresh = event.data.request_id === modelRequests.current.fresh;
        // Replies for a provider the user has moved away from are dropped,
        // and an empty saved list keeps the picker waiting for the provider.
        if (!fromCache && !fresh) break;
        if (fromCache && event.data.models.length === 0) break;
        if (fresh) modelRequests.current = { cached: null, fresh: null };
        setState((current) =>
          current.modelPicker
            ? {
                ...current,
                modelPicker: {
                  ...current.modelPicker,
                  models: event.data.models,
                  stage: "models",
                  loading: false,
                  refreshing: fromCache,
                },
              }
            : current,
        );
        break;
      }

      case "setup_config":
        setState((current) =>
          current.modelPicker
            ? {
                ...current,
                modelPicker: {
                  ...current.modelPicker,
                  config: event.data.config,
                  loading: false,
                },
              }
            : current,
        );
        break;

      case "setup_saved":
        if (pendingModel.current) {
          client.send({
            type: "set_model",
            data: {
              request_id: crypto.randomUUID(),
              model: pendingModel.current.model,
            },
          });
          pendingModel.current = null;
          setState((current) => ({ ...current, modelPicker: null }));
        }
        break;

      case "error":
        if (event.data.request_id) {
          const pending = computerRequests.current.get(event.data.request_id);
          if (pending) {
            computerRequests.current.delete(event.data.request_id);
            pending.reject(new Error(event.data.message));
            break;
          }
        }
        if (event.data.request_id && gitPolls.current.delete(event.data.request_id)) {
          // Usually just not a repository: the branch is left out.
          setState((current) =>
            current.gitStatus === null ? current : { ...current, gitStatus: null },
          );
          break;
        }
        addMessage("error", event.data.message);
        setState((current) => ({
          ...current,
          // The core is gone and nothing reconnects, so say so instead of
          // leaving a screen whose every action fails.
          ...(!client.connected && current.connection === "connected"
            ? {
                connection: "failed" as const,
                connectionError: event.data.message,
                confirmation: null,
                question: null,
                cancelPending: false,
              }
            : {}),
          ...(current.commandLoading
            ? { commandLoading: false, commandError: event.data.message }
            : {}),
          ...(event.data.category === "initialization_failed"
            ? {
                connection: "failed" as const,
                connectionError: event.data.message,
              }
            : {}),
          status: "error",
          // A refused or failed cancel must not leave the composer waiting
          // for a stop that is never coming.
          cancelPending: false,
          modelPicker: current.modelPicker
            ? {
                ...current.modelPicker,
                stage: current.modelPicker.selectedProvider
                  ? "models"
                  : current.modelPicker.stage,
                loading: false,
                refreshing: false,
                error: event.data.message,
              }
            : null,
        }));
        break;
    }
  }

  function openModelPicker(scope: "global" | "session" = "global") {
    setState((current) => ({
      ...current,
      modelPicker: {
        scope,
        stage: "providers",
        providers: [],
        models: [],
        selectedProvider: null,
        selectedApiKey: null,
        config: null,
        loading: true,
        refreshing: false,
        error: null,
      },
    }));
    try {
      client.send({
        type: "get_providers",
        data: { request_id: crypto.randomUUID() },
      });
      client.send({
        type: "get_setup_config",
        data: { request_id: crypto.randomUUID() },
      });
    } catch (error) {
      addMessage("error", userError(error));
      setState((current) => ({
        ...current,
        modelPicker: current.modelPicker
          ? {
              ...current.modelPicker,
              loading: false,
              error: userError(error),
            }
          : null,
      }));
    }
  }

  useEffect(() => {
    let mounted = true;
    const unsubscribe = client.subscribe((event) => {
      if (mounted) handleEvent(event);
    });

    try {
      startDesktopServer();
      void client
        .connect()
        .then(() => {
          if (mounted) {
            client.send({ type: "get_session" });
            client.send({
              type: "get_commands",
              data: { request_id: crypto.randomUUID() },
            });
            if (initialSetup) openModelPicker();
          }
        })
        .catch((error) => {
          if (mounted) {
            const message = userError(error);
            setState((current) => ({
              ...current,
              connection: "failed",
              connectionError: message,
            }));
            addMessage("error", message);
          }
        });
    } catch (error) {
      const message = userError(error);
      setState((current) => ({
        ...current,
        connection: "failed",
        connectionError: message,
      }));
      addMessage("error", message);
    }

    return () => {
      mounted = false;
      unsubscribe();
      for (const pending of computerRequests.current.values())
        pending.reject(new Error("Luma Core disconnected."));
      computerRequests.current.clear();
      client.disconnect();
      stopDesktopServer();
    };
  }, []);

  return {
    state,

    send(text: string) {
      if (!text.trim()) {
        return;
      }

      if (text.trim().toLowerCase() === "/cancel") {
        if (
          ["thinking", "working", "streaming", "waiting"].includes(state.status)
        ) {
          if (trySend({ type: "cancel" }))
            setState((current) => ({ ...current, status: "cancelling", cancelPending: true }));
        } else {
          addMessage("system", "There is no active request to cancel.");
        }
        return;
      }

      addMessage("user", text);

      const modelCommand = text.match(/^\/model(?:\s+(.+))?$/);
      if (modelCommand) {
        const requestedModel = modelCommand[1]?.trim();
        if (!requestedModel) {
          openModelPicker();
          return;
        }
        if (requestedModel.toLowerCase() === "session") {
          openModelPicker("session");
          return;
        }
        try {
          client.send({
            type: "set_model",
            data: { request_id: crypto.randomUUID(), model: requestedModel },
          });
        } catch (error) {
          addMessage("error", userError(error));
          setState((current) => ({ ...current, status: "error" }));
        }
        return;
      }

      setState((current) => ({ ...current, status: "thinking" }));

      try {
        client.send({
          type: "prompt",
          data: { text },
        });
      } catch (error) {
        addMessage("error", userError(error));
        setState((current) => ({ ...current, status: "error" }));
      }
    },
    openModelPicker,
    /** Session totals reach the client only in snapshots, so ask for one. */
    refreshSnapshot() {
      try {
        client.send({ type: "get_session" });
      } catch {
        /* The totals shown are then those of the last snapshot. */
      }
    },
    toggleAutoMode() {
      try {
        client.send({
          type: "prompt",
          data: { text: "/mode" },
        });
        setState((current) => {
          const modes = ["normal", "auto", "plan", "yolo"] as const;
          const index = modes.indexOf(current.executionMode);
          const executionMode = modes[(index + 1) % modes.length] ?? "auto";
          return { ...current, executionMode, autoMode: executionMode === "auto" };
        });
      } catch (error) {
        addMessage("error", userError(error));
      }
    },
    runCommand(id: string, query: string | null = null) {
      commandIdRef.current = id;
      setState((current) => ({
        ...current,
        commandLoading: true,
        commandError: null,
        commandOutput: null,
      }));
      try {
        client.send({
          type: "run_command",
          data: { request_id: crypto.randomUUID(), id, query },
        });
      } catch (error) {
        setState((current) => ({
          ...current,
          commandLoading: false,
          commandError: userError(error),
        }));
      }
    },
    computerRequest(action: Record<string, unknown>): Promise<unknown> {
      const request_id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        computerRequests.current.set(request_id, { resolve, reject });
        try {
          client.send({ type: "computer_request", data: { request_id, action } });
        } catch (error) {
          computerRequests.current.delete(request_id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    refreshSessions() {
      try {
        client.send({
          type: "history_list",
          data: { request_id: crypto.randomUUID() },
        });
      } catch {
        /* The lists shown are then those from the last refresh. */
      }
    },
    restoreChat(id: string) {
      if (
        state.status === "thinking" ||
        state.status === "working" ||
        state.status === "streaming" ||
        state.status === "waiting" ||
        state.status === "cancelling"
      ) {
        addMessage(
          "system",
          "Finish or cancel the active request before switching sessions.",
        );
        return;
      }
      setState((current) => ({ ...current, status: "thinking" }));
      try {
        client.send({ type: "prompt", data: { text: `/restore ${id}` } });
      } catch (error) {
        addMessage("system", `Could not switch session: ${userError(error)}`);
        setState((current) => ({ ...current, status: "idle" }));
      }
    },
    async switchWorkspace(workspace: string, chatId?: string) {
      if (
        state.status === "thinking" ||
        state.status === "working" ||
        state.status === "streaming" ||
        state.status === "waiting" ||
        state.status === "cancelling"
      ) {
        addMessage(
          "system",
          "Finish or cancel the active request before switching workspaces.",
        );
        return;
      }
      try {
        const metadata = await stat(workspace);
        if (!metadata.isDirectory())
          throw new Error("The selected workspace is not a directory.");
        setState((current) => ({
          ...current,
          connection: "connecting",
          connectionError: null,
          gitStatus: null,
          commandOutput: null,
        }));
        client.disconnect();
        stopDesktopServer();
        startDesktopServer(workspace);
        await client.connect();
        client.send({ type: "get_session" });
        client.send({
          type: "history_list",
          data: { request_id: crypto.randomUUID() },
        });
        const gitRequest = crypto.randomUUID();
        gitPolls.current.add(gitRequest);
        client.send({
          type: "run_command",
          data: {
            request_id: gitRequest,
            id: "git_status",
            query: null,
          },
        });
        if (chatId)
          client.send({ type: "prompt", data: { text: `/restore ${chatId}` } });
      } catch (error) {
        const message = userError(error, "Could not open that workspace.");
        setState((current) => ({
          ...current,
          connection: "failed",
          connectionError: message,
        }));
      }
    },
    refreshGitStatus() {
      try {
        const request_id = crypto.randomUUID();
        gitPolls.current.add(request_id);
        client.send({
          type: "run_command",
          data: {
            request_id,
            id: "git_status",
            query: null,
          },
        });
      } catch {
        /* The next scheduled refresh retries after transient disconnects. */
      }
    },
    dismissRuntimeNotice(eventId: string) {
      setState((current) => ({
        ...current,
        runtimeNotices: current.runtimeNotices.filter(
          (notice) => notice.event_id !== eventId,
        ),
      }));
    },
    commandAction(
      action: "task_cancel" | "task_retry" | "task_approve" | "approval_resolve" | "mcp_set_enabled" | "mcp_remove" | "plugin_set_enabled" | "plugin_uninstall" | "schedule_set_enabled" | "schedule_delete" | "memory_delete" | "notification_read" | "proposal_resolve" | "source_set_enabled" | "source_delete" | "trigger_set_enabled" | "trigger_delete",
      id: string,
      allowed?: boolean,
    ) {
      const request_id = crypto.randomUUID();
      if (action === "task_cancel")
        trySend({ type: "task_cancel", data: { request_id, id } });
      else if (action === "task_retry")
        trySend({ type: "task_retry", data: { request_id, id } });
      else if (action === "task_approve")
      {
        if (trySend({ type: "task_approve", data: { request_id, id } })) refreshCommand("tasks");
      }
      else if (action === "mcp_set_enabled")
      {
        if (trySend({ type: "mcp_set_enabled", data: { request_id, id, enabled: Boolean(allowed) } })) refreshCommand("mcp");
      }
      else if (action === "mcp_remove")
      {
        if (trySend({ type: "mcp_remove", data: { request_id, id } })) refreshCommand("mcp");
      }
      else if (action === "plugin_set_enabled")
      {
        if (trySend({ type: "plugin_set_enabled", data: { request_id, id, enabled: Boolean(allowed) } })) refreshCommand("plugins");
      }
      else if (action === "plugin_uninstall")
      {
        if (trySend({ type: "plugin_uninstall", data: { request_id, id } })) refreshCommand("plugins");
      }
      else if (action === "schedule_set_enabled")
      {
        if (trySend({ type: "schedule_set_enabled", data: { request_id, id, enabled: Boolean(allowed) } })) refreshCommand("schedules");
      }
      else if (action === "schedule_delete")
      {
        if (trySend({ type: "schedule_delete", data: { request_id, id } })) refreshCommand("schedules");
      }
      else if (action === "memory_delete")
      {
        if (trySend({ type: "memory_delete", data: { request_id, id } })) refreshCommand("memory");
      }
      else if (action === "notification_read")
      {
        if (trySend({ type: "notifications_mark_read", data: { request_id, ids: [id] } })) refreshCommand("notifications");
      }
      else if (action === "proposal_resolve")
      {
        if (trySend({ type: "proposal_resolve", data: { request_id, id, accept: Boolean(allowed) } })) refreshCommand("proposals");
      }
      else if (action === "source_set_enabled")
      {
        if (trySend({ type: "event_source_set_enabled", data: { request_id, id, enabled: Boolean(allowed) } })) refreshCommand("sources");
      }
      else if (action === "source_delete")
      {
        if (trySend({ type: "event_source_delete", data: { request_id, id } })) refreshCommand("sources");
      }
      else if (action === "trigger_set_enabled")
      {
        if (trySend({ type: "event_trigger_set_enabled", data: { request_id, id, enabled: Boolean(allowed) } })) refreshCommand("triggers");
      }
      else if (action === "trigger_delete")
      {
        if (trySend({ type: "event_trigger_delete", data: { request_id, id } })) refreshCommand("triggers");
      }
      else
        trySend({
          type: "approval_resolve",
          data: { request_id, id, allowed: Boolean(allowed) },
        });
    },
    confirm(allowed: boolean) {
      if (!trySend({ type: "confirm", data: { allowed } })) return;
      setState((current) => ({
        ...current,
        confirmation: null,
        status: "working",
      }));
    },
    /** Switches auto mode on, then approves the pending command. */
    approveAndAuto() {
      answered.current = state.confirmation;
      try {
        sendApproveAndAuto((message) => client.send(message));
      } catch (error) {
        answered.current = null;
        addMessage("error", userError(error));
        return;
      }
      setState((current) => ({ ...current, confirmation: null, status: "working" }));
    },
    /** Rejects, then ends the turn so the user can say what to do instead. */
    denyAndStop() {
      try {
        sendDenyAndStop((message) => client.send(message));
      } catch (error) {
        addMessage("error", userError(error));
        return;
      }
      setState((current) => ({
        ...current,
        confirmation: null,
        status: "cancelling",
        cancelPending: true,
      }));
    },
    answerQuestion(questionId: string, answer: string) {
      if (!answer.trim()) return;
      trySend({
        type: "answer_question",
        data: { question_id: questionId, answer: answer.trim() },
      });
    },
    cancel() {
      if (!trySend({ type: "cancel" })) return;
      setState((current) => ({ ...current, status: "cancelling", cancelPending: true }));
    },
    selectProvider(provider: SupportedProvider, apiKey?: string) {
      setState((current) =>
        current.modelPicker
          ? {
              ...current,
              modelPicker: {
                ...current.modelPicker,
                selectedProvider: provider,
                selectedApiKey: apiKey ?? null,
                models: [],
                loading: true,
                refreshing: false,
                error: null,
              },
            }
          : current,
      );
      const currentConfig = state.modelPicker?.config;
      const sameProvider = currentConfig?.model.provider === provider.id;
      const savedProvider = currentConfig?.providers?.find(
        (item) => item.id === provider.id,
      );
      const request = {
        provider,
        api_key:
          apiKey ??
          currentConfig?.provider_api_keys?.[provider.id] ??
          (sameProvider ? (currentConfig?.model.api_key ?? null) : null),
        endpoint: sameProvider
          ? (currentConfig?.model.endpoint ?? provider.endpoint)
          : (savedProvider?.endpoint ?? provider.endpoint),
      };
      const cached = modelCacheSupported.current ? crypto.randomUUID() : null;
      const fresh = crypto.randomUUID();
      modelRequests.current = { cached, fresh };
      // Saved models show at once; the provider's reply adds any new ones.
      if (cached) {
        trySend({
          type: "get_models",
          data: { request_id: cached, ...request, cached: true },
        });
      }
      trySend({
        type: "get_models",
        data: { request_id: fresh, ...request },
      });
    },
    chooseModel(
      model: string,
      providerOverride?: SupportedProvider,
      saveProvider = true,
      apiKey?: string | null,
    ) {
      const picker = state.modelPicker;
      const provider = providerOverride ?? picker?.selectedProvider;
      const currentConfig = picker?.config;
      if (!provider || !currentConfig) {
        addMessage("error", "Model configuration is not ready yet.");
        return;
      }
      const config: AppConfig = {
        ...currentConfig,
        provider_api_keys: {
          ...(currentConfig.provider_api_keys ?? {}),
          ...(apiKey === undefined
            ? {}
            : apiKey
              ? { [provider.id]: apiKey }
              : {}),
          ...(currentConfig.model.provider === provider.id &&
          currentConfig.model.api_key
            ? { [provider.id]: currentConfig.model.api_key }
            : {}),
        },
        model: {
          provider: provider.id,
          endpoint: provider.endpoint,
          name: model,
          api_key:
            apiKey === undefined
              ? (picker.selectedApiKey ??
                currentConfig.provider_api_keys?.[provider.id] ??
                (currentConfig.model.provider === provider.id
                  ? currentConfig.model.api_key
                  : null))
              : apiKey,
        },
        providers:
          saveProvider &&
          !(currentConfig.providers ?? []).some(
            (item) => item.id === provider.id,
          )
            ? [...(currentConfig.providers ?? []), provider]
            : (currentConfig.providers ?? []).filter(
                (item) => item.id !== provider.id || saveProvider,
              ),
      };
      if (picker.scope === "session") {
        if (
          trySend({
            type: "set_session_model",
            data: { request_id: crypto.randomUUID(), model: config.model },
          })
        )
          setState((current) => ({ ...current, modelPicker: null }));
        return;
      }
      pendingModel.current = { provider: provider.id, model };
      if (
        !trySend({
          type: "save_setup_config",
          data: { request_id: crypto.randomUUID(), config },
        })
      ) {
        pendingModel.current = null;
        return;
      }
      setState((current) => ({
        ...current,
        modelPicker: current.modelPicker
          ? { ...current.modelPicker, loading: true }
          : null,
      }));
    },
    closeModelPicker() {
      setState((current) => ({ ...current, modelPicker: null }));
    },
  };
}
