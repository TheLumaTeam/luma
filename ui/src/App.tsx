import { Box, Text, useApp, useInput, useStdout } from "ink";
import { userError } from "./errors";
import type { DOMElement } from "ink";
import { useEffect, useRef, useState } from "react";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { sessionClient, useSession } from "./session";

import { Message } from "./components/Message";
import { Composer } from "./components/Composer";
import { ToolRun } from "./components/ToolRun";
import { Viewport, fillsScreen, type ViewportSize } from "./components/Viewport";
import { ApprovalPrompt } from "./components/ApprovalPrompt";
import { ExitPrompt } from "./components/ExitPrompt";
import { changeNotShown } from "./approval";
import { Opening } from "./components/Opening";
import { lastChat, sessionUsageLines } from "./components/openingLines";
import { Footer } from "./components/ui/Footer";
import { homedir } from "node:os";
import { KeyHints } from "./components/ui/KeyHints";
import { PAD, safeText } from "./components/ui/layout";
import { ModelPicker } from "./components/ModelPicker";
import { CommandPalette } from "./components/CommandPalette";
import { CommandPanel } from "./components/CommandPanel";
import { ConversationSearch } from "./components/ConversationSearch";
import { WorkspaceSwitcher } from "./components/WorkspaceSwitcher";
import { TeammatesManager } from "./TeammatesManager";
import { TerminalPanel } from "./components/TerminalPanel";
import { PlanPanel } from "./components/PlanPanel";
import { RuntimeManagementPanel } from "./components/RuntimeManagementPanel";
import { SystemManagementPanel } from "./components/SystemManagementPanel";
import { ExtensionsManagementPanel } from "./components/ExtensionsManagementPanel";
import { GroupsManagementPanel } from "./components/GroupsManagementPanel";
import { NotificationSettingsPanel } from "./components/NotificationSettingsPanel";
import { TaskDetailPanel } from "./components/TaskDetailPanel";
import { SchedulesMemoryPanel } from "./components/SchedulesMemoryPanel";
import { ComputerManagementPanel } from "./components/ComputerManagementPanel";
import { BrowserManagementPanel } from "./components/BrowserManagementPanel";
import { marked } from "marked";
import { theme } from "./theme";
import { MODE_COLORS } from "./mode";
import { useTerminalMouse } from "./hooks/useTerminalMouse";
import { isTerminalControlInput } from "./hooks/isTerminalControlInput";
import {
  formatChatPrompt,
  type ChatAttachment,
} from "../../shared/attachments";

/** The most messages a full screen keeps laid out to scroll through. */
const MAX_SCROLLED_MESSAGES = 400;
/** Lines one notch of the mouse wheel scrolls. */
const WHEEL_LINES = 3;

const shortPath = (path: string) => {
  const home = homedir();
  return path === home || path.startsWith(`${home}${sep}`)
    ? `~${path.slice(home.length)}`
    : path;
};

export function App({ initialSetup = false }: { initialSetup?: boolean }) {
  const { exit } = useApp();
  const {
    state,
    send,
    openModelPicker,
    selectProvider,
    chooseModel,
    closeModelPicker,
    confirm,
    answerQuestion,
    toggleAutoMode,
    cancel,
    runCommand,
    refreshGitStatus,
    refreshSessions,
    restoreChat,
    switchWorkspace,
    commandAction,
    dismissRuntimeNotice,
    refreshSnapshot,
    approveAndAuto,
    denyAndStop,
    computerRequest,
  } = useSession(initialSetup);

  const [input, setInput] = useState("");
  const inputValueRef = useRef(input);
  inputValueRef.current = input;
  const [expandedToolGroups, setExpandedToolGroups] = useState<
    Record<string, boolean>
  >({});
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachmentMode, setAttachmentMode] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [switcherMode, setSwitcherMode] = useState<
    "sessions" | "workspaces" | null
  >(null);
  const [teammatesOpen, setTeammatesOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [plansOpen, setPlansOpen] = useState(false);
  const [runtimeManagementSection, setRuntimeManagementSection] = useState<
    "notifications" | "proposals" | "sources" | "triggers" | null
  >(null);
  const [systemManagementSection, setSystemManagementSection] = useState<"gateway" | "voice" | null>(null);
  const [extensionManagementSection, setExtensionManagementSection] = useState<"mcp" | "plugins" | null>(null);
  const [groupsManagementSection, setGroupsManagementSection] = useState<"groups" | "presence" | null>(null);
  const [notificationSettingsOpen, setNotificationSettingsOpen] = useState(false);
  const [taskDetailId, setTaskDetailId] = useState<string | null>(null);
  const [schedulesMemorySection, setSchedulesMemorySection] = useState<"schedules" | "memory" | null>(null);
  const [computerManagementOpen, setComputerManagementOpen] = useState(false);
  const [activeComputerId, setActiveComputerId] = useState<string | null>(null);
  const [browserManagementOpen, setBrowserManagementOpen] = useState(false);
  const [exitConfirmation, setExitConfirmation] = useState(false);
  const [focusedMessageIndex, setFocusedMessageIndex] = useState<number | null>(
    null,
  );
  const [commandPanel, setCommandPanel] = useState<
    | "git"
    | "files"
    | "find_files"
    | "search"
    | "doctor"
    | "monitor"
    | "teammates"
    | "tasks"
    | "approvals"
    | "schedules"
    | "memory"
    | "history"
    | "history_show"
    | "history_delete"
    | "history_prune"
    | "workspace"
    | "status"
    | "version"
    | "tools"
    | "skills"
    | "plugins"
    | "mcp"
    | "context"
    | "groups"
    | "presence"
    | "usage"
    | null
  >(null);
  const [transcriptOffset, setTranscriptOffset] = useState(0);
  const rootElement = useRef<DOMElement>(null);
  const { stdout } = useStdout();
  // Full screen is where the transcript scrolls by line, so a terminal starts
  // there; Ctrl+F returns to the inline view.
  const [fullScreen, setFullScreen] = useState(Boolean(stdout.isTTY));
  /** Lines the full-screen transcript is scrolled up from its end. */
  const [scrollLines, setScrollLines] = useState(0);
  const [size, setSize] = useState<ViewportSize>({ view: 0, content: 0 });
  const rowElements = useRef(new Map<string, DOMElement>());
  const maxScroll = Math.max(0, size.content - size.view);
  const scroll = Math.min(scrollLines, maxScroll);
  const scrollTo = (lines: number) =>
    setScrollLines(Math.max(0, Math.min(maxScroll, lines)));
  const measured = (next: ViewportSize) => {
    // Output growing below a reader who has scrolled up must not move what
    // they are reading.
    const grew = next.content - size.content;
    if (grew > 0 && size.content > 0) setScrollLines((lines) => (lines > 0 ? lines + grew : lines));
    setSize((previous) =>
      previous.view === next.view && previous.content === next.content ? previous : next,
    );
  };
  const recentMessages = state.messages;
  const latestUserMessage = recentMessages.findLast((message) => message.role === "user");
  const compactPanelOpen = Boolean(
    commandPanel || terminalOpen || plansOpen || runtimeManagementSection ||
    systemManagementSection || extensionManagementSection || groupsManagementSection ||
    notificationSettingsOpen || taskDetailId || schedulesMemorySection || computerManagementOpen,
  );
  const clientCommands = [
    {
      id: "copy-code",
      command: "/copy-code",
      description: "Copy the latest assistant code block",
      category: "Conversation",
      shortcut: null,
    },
    {
      id: "sessions",
      command: "/sessions",
      description: "Switch between saved conversations",
      category: "Conversation",
      shortcut: "Ctrl+Shift+S",
    },
    {
      id: "workspaces",
      command: "/workspaces",
      description: "Switch projects and view the workspace dashboard",
      category: "Workspace",
      shortcut: "Ctrl+Shift+W",
    },
    {
      id: "terminal",
      command: "/terminal",
      description: "Open persistent Luma Computer shell sessions",
      category: "Developer",
      shortcut: null,
    },
    {
      id: "plans",
      command: "/plans",
      description: "Review and track the current implementation plan",
      category: "Developer",
      shortcut: "Ctrl+P",
    },
  ];
  const availableCommands = [
    ...state.commands,
    ...clientCommands.filter(
      (own) => !state.commands.some((command) => command.command === own.command),
    ),
  ];
  const argumentContext = {
    chats: state.archivedChats.map((chat) => ({ id: chat.id, title: chat.title })),
    models: [
      ...new Set(
        [state.session.model, ...(state.modelPicker?.models.map((model) => model.id) ?? [])].filter(
          (model) => model && model !== "unknown",
        ),
      ),
    ],
  };
  const messageWindowSize = Math.max(5, (stdout.rows || 24) - 12);
  const busy =
    state.status === "thinking" ||
    state.status === "working" ||
    state.status === "streaming" ||
    state.status === "waiting" ||
    state.status === "cancelling";
  /** Whether a list or panel has taken the input's place. */
  const overlayOpen = Boolean(
    state.modelPicker || commandPaletteOpen || conversationSearchOpen ||
      switcherMode || commandPanel || terminalOpen || plansOpen || teammatesOpen || runtimeManagementSection || systemManagementSection || extensionManagementSection || groupsManagementSection || notificationSettingsOpen || taskDetailId || schedulesMemorySection || computerManagementOpen || browserManagementOpen,
  );
  /** The change an edit approval is asking about, which can be paged. */
  const reviewedId =
    (state.confirmation?.name === "write_file" ||
      state.confirmation?.name === "patch_file") &&
    !overlayOpen &&
    !exitConfirmation
      ? state.messages.findLast((message) => message.role === "preview")?.id
      : undefined;
  /** Closes whatever list or panel is open, before opening another. */
  const closeLists = () => {
    closeModelPicker();
    setCommandPaletteOpen(false);
    setConversationSearchOpen(false);
    setSwitcherMode(null);
    setCommandPanel(null);
    setTerminalOpen(false);
    setPlansOpen(false);
    setRuntimeManagementSection(null);
    setSystemManagementSection(null);
    setExtensionManagementSection(null);
    setGroupsManagementSection(null);
    setNotificationSettingsOpen(false);
    setTaskDetailId(null);
    setSchedulesMemorySection(null);
    setComputerManagementOpen(false);
    setActiveComputerId(null);
    setBrowserManagementOpen(false);
  };
  const hasConversation = state.messages.some(
    (message) => message.role !== "system",
  );
  const copyLatestResponse = () => {
    const latest = [...state.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    if (latest)
      process.stdout.write(
        `\u001b]52;c;${Buffer.from(latest.content, "utf8").toString("base64")}\u0007`,
      );
  };
  const copyLatestCodeBlock = () => {
    const latest = [...state.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    if (!latest) return;
    const tokens = marked.lexer(latest.content, { gfm: true });
    const code = tokens
      .filter(
        (token): token is import("marked").Tokens.Code => token.type === "code",
      )
      .at(-1);
    if (code)
      process.stdout.write(
        `\u001b]52;c;${Buffer.from(code.text, "utf8").toString("base64")}\u0007`,
      );
  };
  const jumpToMessage = (index: number) => {
    const row = rowElements.current.get(recentMessages[index]?.id ?? "");
    if (fillScreen && row?.yogaNode) {
      // Put the message at the top of the window.
      scrollTo(size.content - size.view - row.yogaNode.getComputedTop());
    } else {
      setTranscriptOffset(Math.max(0, recentMessages.length - index - 1));
    }
    setFocusedMessageIndex(index);
    setConversationSearchOpen(false);
  };

  useEffect(() => {
    if (!state.question) setInput("");
  }, [state.question]);

  // What is being approved sits at the end of the transcript.
  useEffect(() => {
    if (state.confirmation) {
      setTranscriptOffset(0);
      setScrollLines(0);
    }
  }, [state.confirmation]);

  useEffect(() => {
    if (commandPanel === "status") refreshSnapshot();
  }, [commandPanel]);

  useEffect(() => {
    if (recentMessages.length === 0) {
      setTranscriptOffset(0);
      setScrollLines(0);
    }
  }, [recentMessages.length]);

  useEffect(() => {
    if (state.connection !== "connected") return;
    refreshGitStatus();
    const interval = setInterval(refreshGitStatus, 15_000);
    return () => clearInterval(interval);
  }, [state.connection]);

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    // The exit prompt reads its own keys.
    if (exitConfirmation || terminalOpen || plansOpen) return;
    if (
      !teammatesOpen &&
      (key.ctrl || key.meta) &&
      input.toLowerCase() === "c"
    ) {
      // The approval prompt cancels the request itself, and the half-typed
      // message hidden behind it is kept.
      if (state.confirmation) {
        if (overlayOpen) confirm(false);
        return;
      }
      if (!overlayOpen && inputValueRef.current.length > 0) setInput("");
      else if (state.question) {
        if (overlayOpen) cancel();
      }
      else if (
        state.status === "thinking" ||
        state.status === "working" ||
        state.status === "streaming" ||
        state.status === "waiting" ||
        state.status === "cancelling"
      ) {
        if (overlayOpen) cancel();
      }
      else setExitConfirmation(true);
      return;
    }
    if (
      state.modelPicker ||
      commandPaletteOpen ||
      conversationSearchOpen ||
      switcherMode ||
      teammatesOpen || terminalOpen || plansOpen || runtimeManagementSection || systemManagementSection || extensionManagementSection || groupsManagementSection || notificationSettingsOpen || taskDetailId || schedulesMemorySection || computerManagementOpen || browserManagementOpen
    )
      return;
    if (commandPanel) return;
    if (key.ctrl && input.toLowerCase() === "d" && state.runtimeNotices[0]) {
      dismissRuntimeNotice(state.runtimeNotices[0].event_id);
      return;
    }
    if ((key.ctrl || key.meta) && input.toLowerCase() === "k") {
      setCommandPaletteOpen(true);
      return;
    }
    if ((key.ctrl || key.meta) && input.toLowerCase() === "p") {
      if (state.planText) setPlansOpen(true);
      return;
    }
    if ((key.ctrl || key.meta) && key.shift && input.toLowerCase() === "s") {
      refreshSessions();
      setSwitcherMode("sessions");
      return;
    }
    if ((key.ctrl || key.meta) && key.shift && input.toLowerCase() === "w") {
      refreshSessions();
      runCommand("workspace_dashboard");
      setSwitcherMode("workspaces");
      return;
    }
    if ((key.ctrl || key.meta) && key.shift && input.toLowerCase() === "t") {
      setTeammatesOpen(true);
      return;
    }
    if ((key.ctrl || key.meta) && key.tab) {
      if (state.sessionTabs.length > 1 && state.activeChatId) {
        const current = state.sessionTabs.findIndex(
          (tab) => tab.id === state.activeChatId,
        );
        const delta = key.shift ? -1 : 1;
        const next =
          state.sessionTabs[
            (current + delta + state.sessionTabs.length) %
              state.sessionTabs.length
          ];
        if (next) restoreChat(next.id);
      }
      return;
    }
    if ((key.ctrl || key.meta) && input.toLowerCase() === "n") {
      if (!state.modelPicker && !state.question && !state.confirmation)
        send("/new");
      return;
    }
    if ((key.ctrl || key.meta) && input.toLowerCase() === "f") {
      if (
        !state.modelPicker &&
        !state.question &&
        !state.confirmation &&
        !attachmentMode
      ) {
        if (key.shift) setConversationSearchOpen(true);
        else setFullScreen((current) => !current);
      }
      return;
    }
    if ((key.meta || key.ctrl) && input.toLowerCase() === "o") {
      if (state.modelPicker) return;
      let groupStart = recentMessages.length - 1;
      while (groupStart >= 0 && recentMessages[groupStart]?.role !== "tool")
        groupStart -= 1;
      while (groupStart > 0 && recentMessages[groupStart - 1]?.role === "tool")
        groupStart -= 1;
      const latestGroup = recentMessages[groupStart];
      if (latestGroup?.role === "tool")
        setExpandedToolGroups((current) => ({
          ...current,
          [latestGroup.id]: !(current[latestGroup.id] ?? false),
        }));
      return;
    }
    // While approving, these keys page through the change instead.
    if (state.confirmation && (key.pageUp || key.pageDown)) return;
    if ((key.ctrl || key.meta) && key.upArrow) {
      for (
        let index = Math.min(
          recentMessages.length - 1,
          (focusedMessageIndex ?? recentMessages.length) - 1,
        );
        index >= 0;
        index -= 1
      ) {
        if (recentMessages[index]?.role === "user") {
          jumpToMessage(index);
          break;
        }
      }
      return;
    }
    if ((key.ctrl || key.meta) && key.downArrow) {
      for (
        let index = Math.max(0, (focusedMessageIndex ?? -1) + 1);
        index < recentMessages.length;
        index += 1
      ) {
        if (recentMessages[index]?.role === "user") {
          jumpToMessage(index);
          break;
        }
      }
      return;
    }
    if (fillScreen && !state.modelPicker) {
      const page = Math.max(1, size.view - 2);
      if (key.end) return void scrollTo(0);
      if (key.home) return void scrollTo(maxScroll);
      if (key.pageUp) return void scrollTo(scroll + page);
      if (key.pageDown) return void scrollTo(scroll - page);
    }
    if (!state.modelPicker && key.end) {
      setTranscriptOffset(0);
      return;
    }
    if (!state.modelPicker && key.home) {
      setTranscriptOffset(
        Math.max(0, recentMessages.length - messageWindowSize),
      );
      return;
    }
    if (!state.modelPicker && key.pageUp) {
      setTranscriptOffset((offset) =>
        Math.min(
          Math.max(0, recentMessages.length - messageWindowSize),
          offset + messageWindowSize,
        ),
      );
      return;
    }
    if (!state.modelPicker && key.pageDown) {
      setTranscriptOffset((offset) => Math.max(0, offset - messageWindowSize));
      return;
    }
  });

  const clicksReachTranscript = !(
    exitConfirmation || state.modelPicker || commandPaletteOpen ||
    conversationSearchOpen || switcherMode || commandPanel || teammatesOpen || terminalOpen || plansOpen ||
    state.question || state.confirmation || attachmentMode
  );

  useTerminalMouse(rootElement, (event, contains) => {
    if (
      state.modelPicker || commandPaletteOpen || conversationSearchOpen ||
      switcherMode || commandPanel || teammatesOpen || terminalOpen || plansOpen || state.question ||
      state.confirmation || attachmentMode
    ) return;
    if (event.action === "wheel") {
      if (!contains(rootElement.current)) return;
      if (fillScreen) {
        scrollTo(scroll + (event.wheelDirection === "down" ? -WHEEL_LINES : WHEEL_LINES));
        return;
      }
      setTranscriptOffset((offset) =>
        Math.max(
          0,
          Math.min(
            Math.max(0, recentMessages.length - messageWindowSize),
            offset + (event.wheelDirection === "down" ? -3 : 3),
          ),
        ),
      );
      return;
    }
    if (event.action !== "press" || event.button !== 0) return;
  });

  const fillScreen = fillsScreen({
    fullScreen,
    confirmation: state.confirmation,
    question: state.question,
    overlayOpen,
  });
  // The inline view shows a window of messages; a full screen scrolls by line
  // through (nearly) all of them.
  const messageEnd =
    !fillScreen && transcriptOffset > 0
      ? Math.max(0, recentMessages.length - transcriptOffset)
      : recentMessages.length;
  const visibleMessageStart = fillScreen
    ? Math.max(0, recentMessages.length - MAX_SCROLLED_MESSAGES)
    : Math.max(0, messageEnd - messageWindowSize);
  const visibleMessages = recentMessages.slice(visibleMessageStart, messageEnd);

  async function attachFile(pathInput: string) {
    try {
      // The core's workspace, which a switch changes without moving this
      // process's own directory.
      const workspace = await realpath(state.session.workspace || process.cwd());
      const target = await realpath(resolve(workspace, pathInput));
      const relativePath = relative(workspace, target);
      if (
        relativePath === ".." ||
        relativePath.startsWith(`..${sep}`) ||
        isAbsolute(relativePath)
      ) {
        throw new Error(
          "Only files inside the current workspace can be attached.",
        );
      }
      const metadata = await stat(target);
      if (!metadata.isFile())
        throw new Error("Choose a file, not a directory.");
      if (metadata.size > 1024 * 1024)
        throw new Error("Each attached file must be 1 MiB or smaller.");
      const bytes = await readFile(target);
      if (bytes.includes(0))
        throw new Error("Binary files cannot be attached as text.");
      const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const next = [...attachments, { name: relativePath, content }];
      const totalBytes = next.reduce(
        (total, item) =>
          total + new TextEncoder().encode(item.content).byteLength,
        0,
      );
      if (next.length > 8 || totalBytes > 4 * 1024 * 1024)
        throw new Error("Attach up to 8 text files and 4 MiB of content.");
      setAttachments(next);
      setAttachmentError("");
      setAttachmentMode(false);
      setInput("");
    } catch (reason) {
      setAttachmentError(userError(reason));
    }
  }

  if (state.connection !== "connected") {
    return (
      <Box ref={rootElement} flexDirection="column" paddingX={PAD} paddingY={1}>
        {state.connection === "connecting" ? (
          <Text color={theme.dim}>Connecting to Luma…</Text>
        ) : (
          <Text color={theme.rem}>
            Couldn't connect to Luma Core:{" "}
            {safeText(state.connectionError ?? "the core process failed to start.")
              .replace(/\s+/g, " ")}{" "}
            Check that luma-core is installed, then run luma again. Ctrl+C exits.
          </Text>
        )}
        {exitConfirmation ? (
          <ExitPrompt title="Exit Luma?" onExit={exit} onStay={() => setExitConfirmation(false)} />
        ) : null}
      </Box>
    );
  }

  return (
    <Box
      ref={rootElement}
      flexDirection="column"
      width="100%"
      paddingX={PAD}
      height={
        fillScreen && stdout.isTTY ? Math.max(1, stdout.rows - 1) : undefined
      }
    >
      <>
          {state.runtimeNotices.length > 0 ? (
            <Box flexDirection="column" marginTop={1}>
              {state.runtimeNotices.map((notice) => {
                const payload =
                  typeof notice.payload === "object" && notice.payload !== null
                    ? (notice.payload as Record<string, unknown>)
                    : null;
                const detail =
                  typeof payload?.message === "string"
                    ? payload.message
                    : typeof payload?.title === "string"
                      ? payload.title
                      : notice.event_type;
                const agent = notice.agent_id
                  ? `  (agent ${notice.agent_id.slice(0, 8)})`
                  : "";
                return (
                  <Text key={notice.event_id} color={theme.dim}>
                    {safeText(detail)}
                    {agent}
                  </Text>
                );
              })}
              <KeyHints hints={["ctrl+d dismiss notice"]} />
            </Box>
          ) : null}

          <Viewport fill={fillScreen} scroll={scroll} onMeasure={measured}>
            {!hasConversation ? (
              <Opening
                path={shortPath(state.session.workspace)}
                branch={state.gitStatus?.branch}
                changedCount={state.gitStatus?.files.length}
                last={lastChat(
                  state.archivedChats,
                  state.session.workspace,
                  state.activeChatId,
                )}
                active={clicksReachTranscript}
                onReopen={restoreChat}
              />
            ) : null}
            {!fillScreen && transcriptOffset > 0 ? (
              <Text color={theme.faint}>
                Older messages. Press End for latest.
              </Text>
            ) : null}
            {visibleMessages.map((message, index) => {
              if (message.role === "tool") {
                if (visibleMessages[index - 1]?.role === "tool") return null;
                const absoluteIndex = visibleMessageStart + index;
                let groupStart = absoluteIndex;
                let groupEnd = absoluteIndex + 1;
                while (
                  groupStart > 0 &&
                  recentMessages[groupStart - 1]?.role === "tool"
                )
                  groupStart -= 1;
                while (
                  groupEnd < recentMessages.length &&
                  recentMessages[groupEnd]?.role === "tool"
                )
                  groupEnd += 1;
                const group = recentMessages.slice(groupStart, groupEnd);
                const groupId = group[0]?.id ?? message.id;
                return (
                  <ToolRun
                    key={`tool-group-${message.id}`}
                    tools={group}
                    live={busy && groupEnd === recentMessages.length}
                    expanded={expandedToolGroups[groupId] ?? false}
                    active={clicksReachTranscript}
                    onToggle={() =>
                      setExpandedToolGroups((current) => ({
                        ...current,
                        [groupId]: !(current[groupId] ?? false),
                      }))
                    }
                  />
                );
              }
              const isStreamingMessage =
                message.role === "assistant" &&
                state.status === "streaming" &&
                message.id === recentMessages[recentMessages.length - 1]?.id;
              return (
                <Box
                  key={message.id}
                  flexDirection="column"
                  ref={(element) => {
                    if (element) rowElements.current.set(message.id, element);
                    else rowElements.current.delete(message.id);
                  }}
                >
                  <Message
                    message={message}
                    streaming={isStreamingMessage}
                    reviewing={message.id === reviewedId}
                  />
                </Box>
              );
            })}
          </Viewport>
          {compactPanelOpen ? (
            <Box flexDirection="column" marginTop={1}>
              <Text color={theme.faint}>{"─".repeat(Math.max(12, Math.min(72, stdout.columns ?? 40)))}</Text>
              {latestUserMessage ? (
                <Box borderStyle="round" borderColor={theme.faint} paddingX={1} flexDirection="column">
                  <Text color={theme.acc} bold>You</Text>
                  <Text color={theme.tx}>{safeText(latestUserMessage.content)}</Text>
                </Box>
              ) : null}
            </Box>
          ) : null}
          <TerminalPanel
            visible={terminalOpen}
            request={(action) => computerRequest(activeComputerId ? { ...action, computer_id: activeComputerId } : action)}
            onClose={() => { setTerminalOpen(false); setActiveComputerId(null); }}
          />
          <PlanPanel plan={state.planText ?? ""} visible={plansOpen} onClose={() => setPlansOpen(false)} />
          {!terminalOpen && fillScreen && scroll > 0 ? (
            <Text color={theme.faint}>
              {`↓ ${scroll} more ${scroll === 1 ? "line" : "lines"} below · End for latest`}
            </Text>
          ) : null}

          {exitConfirmation ? (
            <ExitPrompt title="Exit Luma?" onExit={exit} onStay={() => setExitConfirmation(false)} />
          ) : overlayOpen && !terminalOpen && !plansOpen ? (
            <Box flexDirection="column" marginTop={1}>
              {teammatesOpen ? (
                <TeammatesManager
                  client={sessionClient}
                  embedded
                  onExit={() => setTeammatesOpen(false)}
                  onRequestExit={() => setExitConfirmation(true)}
                  exitConfirmation={exitConfirmation}
                />
              ) : null}
              {state.confirmation || state.question ? (
                <Box marginBottom={1}>
                  <Text color={theme.acc}>
                    Luma is waiting for your {state.confirmation ? "approval" : "answer"}. Close this to reply.
                  </Text>
                </Box>
              ) : null}
              {state.modelPicker ? (
                <ModelPicker
                  providers={state.modelPicker.providers}
                  scope={state.modelPicker.scope}
                  savedApiKeys={state.modelPicker.config?.provider_api_keys}
                  models={state.modelPicker.models}
                  stage={state.modelPicker.stage}
                  loading={state.modelPicker.loading}
                  refreshing={state.modelPicker.refreshing}
                  error={state.modelPicker.error}
                  onSelectProvider={selectProvider}
                  onChooseModel={chooseModel}
                  onClose={closeModelPicker}
                />
              ) : null}

              {conversationSearchOpen ? (
                <ConversationSearch
                  messages={recentMessages}
                  onClose={() => setConversationSearchOpen(false)}
                  onSelect={jumpToMessage}
                />
              ) : null}

              {commandPaletteOpen ? (
                <CommandPalette
                  commands={availableCommands}
                  onClose={() => setCommandPaletteOpen(false)}
                  onSelect={(command) => {
                    setCommandPaletteOpen(false);
                    if (command === "/model" || command === "/model session")
                      openModelPicker(
                        command === "/model session" ? "session" : "global",
                      );
                    else if (command === "/commands") setCommandPaletteOpen(true);
                    else if (command === "/terminal") setTerminalOpen(true);
                    else if (command === "/computer") setComputerManagementOpen(true);
                    else if (command === "/browser") setBrowserManagementOpen(true);
                    else if (command === "/plans") setPlansOpen(true);
                    else if (command === "/auto") toggleAutoMode();
                    else if (command === "/fullscreen")
                      setFullScreen((current) => !current);
                    else if (command === "/quit") setExitConfirmation(true);
                    else if (command === "/git") {
                      setCommandPanel("git");
                      runCommand("git", "status");
                    } else if (command === "/files") {
                      setCommandPanel("files");
                      runCommand("files");
                    } else if (command === "/find") setCommandPanel("find_files");
                    else if (command === "/search") setCommandPanel("search");
                    else if (command === "/doctor") {
                      setCommandPanel("doctor");
                      runCommand("doctor");
                    } else if (command === "/monitor") {
                      setCommandPanel("monitor");
                      runCommand("monitor");
                    } else if (command === "/teammates" || command === "/agents")
                      setTeammatesOpen(true);
                    else if (command === "/tasks") {
                      setCommandPanel("tasks");
                      runCommand("tasks");
                    } else if (command === "/approvals") {
                      setCommandPanel("approvals");
                      runCommand("approvals");
                    } else if (command === "/schedules") {
                      setSchedulesMemorySection("schedules");
                    } else if (command === "/memory") {
                      setSchedulesMemorySection("memory");
                    } else if (["/notifications", "/proposals", "/sources", "/triggers"].includes(command)) {
                      setRuntimeManagementSection(command.slice(1) as "notifications" | "proposals" | "sources" | "triggers");
                    } else if (["/groups", "/presence", "/gateway", "/voice"].includes(command)) {
                      if (command === "/gateway" || command === "/voice")
                        setSystemManagementSection(command.slice(1) as "gateway" | "voice");
                      else setGroupsManagementSection(command.slice(1) as "groups" | "presence");
                    } else if (command === "/usage") {
                      setCommandPanel("usage");
                    } else if (command === "/settings") {
                      setNotificationSettingsOpen(true);
                    } else if (command === "/mcp" || command === "/plugins") {
                      setExtensionManagementSection(command.slice(1) as "mcp" | "plugins");
                    } else if (
                      command === "/history" ||
                      command === "/history list"
                    ) {
                      setCommandPanel("history");
                      runCommand("history");
                    } else if (command === "/history show")
                      setCommandPanel("history_show");
                    else if (command === "/history delete")
                      setCommandPanel("history_delete");
                    else if (command === "/history prune")
                      setCommandPanel("history_prune");
                    else if (
                      [
                        "/workspace",
                        "/status",
                        "/version",
                        "/tools",
                        "/skills",
                        "/context",
                        "/groups",
                        "/presence",
                      ].includes(command)
                    ) {
                      const id = command.slice(1) as
                        | "workspace"
                        | "status"
                        | "version"
                        | "tools"
                        | "skills"
                        | "plugins"
                        | "mcp"
                        | "context"
                        | "groups"
                        | "presence"
                        | "usage";
                      setCommandPanel(id);
                      runCommand(id);
                    } else if (command === "/restore") setInput("/restore ");
                    else if (command === "/plan") setInput("/plan ");
                    else if (command === "/rename") setInput("/rename ");
                    else if (command === "/summary:add") setInput("/summary:add ");
                    else if (command === "/copy") copyLatestResponse();
                    else if (command === "/copy-code") copyLatestCodeBlock();
                    else if (command === "/sessions") {
                      refreshSessions();
                      setSwitcherMode("sessions");
                    } else if (command === "/workspaces") {
                      refreshSessions();
                      runCommand("workspace_dashboard");
                      setSwitcherMode("workspaces");
                    } else send(command);
                  }}
                />
              ) : null}

              {switcherMode ? (
                <WorkspaceSwitcher
                  mode={switcherMode}
                  chats={state.archivedChats}
                  activeChatId={state.activeChatId}
                  activeWorkspace={state.session.workspace}
                  gitBranch={state.gitStatus?.branch}
                  changedFiles={state.gitStatus?.files.length}
                  dashboardOutput={
                    state.commandOutput?.id === "workspace_dashboard"
                      ? state.commandOutput.content
                      : null
                  }
                  onRestore={restoreChat}
                  onSwitchWorkspace={(workspace, chatId) => {
                    void switchWorkspace(workspace, chatId);
                  }}
                  onClose={() => setSwitcherMode(null)}
                />
              ) : null}

              {commandPanel ? (
                <CommandPanel
                  id={commandPanel}
                  output={
                    commandPanel === "usage"
                      ? sessionUsageLines(state.usage).join("\n")
                      : state.commandOutput &&
                    (state.commandOutput.id === commandPanel ||
                      ((commandPanel === "files" ||
                        commandPanel === "find_files") &&
                        state.commandOutput.id === "read_file"))
                      ? commandPanel === "status"
                        ? [state.commandOutput.content, ...sessionUsageLines(state.usage)].join("\n")
                        : state.commandOutput.content
                      : null
                  }
                  loading={state.commandLoading}
                  error={state.commandError}
                  onClose={() => setCommandPanel(null)}
                  onDismissNotice={() => {
                    const oldest = state.runtimeNotices[0];
                    if (oldest) dismissRuntimeNotice(oldest.event_id);
                  }}
                  onRun={(id, query) => {
                    if (id === "history_delete" && query)
                      send(`/history delete ${query}`);
                    else if (id === "history_prune" && query?.trim() === "confirm")
                      send("/history prune");
                    else runCommand(id, query);
                  }}
                  onAttach={(path) => {
                    void attachFile(path);
                    setCommandPanel(null);
                  }}
                  onAction={(action, id, allowed) => {
                    if (action === "history_restore") {
                      setCommandPanel(null);
                      restoreChat(id);
                    } else commandAction(action, id, allowed);
                  }}
                  onOpenTask={(id) => {
                    setCommandPanel(null);
                    setTaskDetailId(id);
                  }}
                />
              ) : null}
              {runtimeManagementSection ? (
                <RuntimeManagementPanel
                  section={runtimeManagementSection}
                  onClose={() => setRuntimeManagementSection(null)}
                />
              ) : null}
              {systemManagementSection ? (
                <SystemManagementPanel
                  section={systemManagementSection}
                  onClose={() => setSystemManagementSection(null)}
                />
              ) : null}
              {extensionManagementSection ? (
                <ExtensionsManagementPanel
                  section={extensionManagementSection}
                  onClose={() => setExtensionManagementSection(null)}
                />
              ) : null}
              {groupsManagementSection ? (
                <GroupsManagementPanel
                  section={groupsManagementSection}
                  onClose={() => setGroupsManagementSection(null)}
                />
              ) : null}
              {notificationSettingsOpen ? (
                <NotificationSettingsPanel onClose={() => setNotificationSettingsOpen(false)} />
              ) : null}
              {taskDetailId ? (
                <TaskDetailPanel
                  taskId={taskDetailId}
                  onClose={() => {
                    setTaskDetailId(null);
                    setCommandPanel("tasks");
                    runCommand("tasks");
                  }}
                />
              ) : null}
              {schedulesMemorySection ? (
                <SchedulesMemoryPanel
                  section={schedulesMemorySection}
                  onClose={() => setSchedulesMemorySection(null)}
                />
              ) : null}
              {computerManagementOpen ? (
                <ComputerManagementPanel
                  request={computerRequest}
                  onOpenTerminal={(computerId) => {
                    setActiveComputerId(computerId);
                    setComputerManagementOpen(false);
                    setTerminalOpen(true);
                  }}
                  onClose={() => setComputerManagementOpen(false)}
                />
              ) : null}
              {browserManagementOpen ? (
                <BrowserManagementPanel onClose={() => setBrowserManagementOpen(false)} />
              ) : null}
            </Box>
          ) : state.confirmation ? (
            <ApprovalPrompt
              key={`${state.confirmation.name}\u0000${state.confirmation.input}`}
              confirmation={state.confirmation}
              truncated={changeNotShown(state.confirmation, state.messages)}
              autoMode={state.autoMode}
              active
              onApprove={() => confirm(true)}
              onApproveAndAuto={approveAndAuto}
              onDeny={denyAndStop}
              onCancel={cancel}
            />
          ) : !terminalOpen && !teammatesOpen && !runtimeManagementSection && !systemManagementSection && !extensionManagementSection && !groupsManagementSection && !notificationSettingsOpen && !taskDetailId && !schedulesMemorySection && !computerManagementOpen && !browserManagementOpen ? (
            <Box width="100%" flexDirection="column" marginTop={1}>
              <Composer
                commands={availableCommands}
                argumentContext={argumentContext}
                status={state.status}
                cancelPending={state.cancelPending}
                question={state.question}
                onAnswer={answerQuestion}
                onCancelQuestion={cancel}
                onCancelRequest={cancel}
                value={input}
                onChange={setInput}
                onOpenModelPicker={openModelPicker}
                onToggleMode={toggleAutoMode}
                onAttach={() => {
                  setAttachmentMode(true);
                  setAttachmentError("");
                  setInput("");
                }}
                attachments={attachments}
                attachmentMode={attachmentMode}
                attachmentError={attachmentError}
                onCancelAttachment={() => {
                  setAttachmentMode(false);
                  setInput("");
                }}
                onRemoveAttachment={(index) =>
                  setAttachments((items) =>
                    items.filter((_, itemIndex) => itemIndex !== index),
                  )
                }
                onSubmit={() => {
                  if (attachmentMode) {
                    void attachFile(input.trim());
                    return;
                  }
                  if (input.trim().toLowerCase() === "/quit") {
                    setExitConfirmation(true);
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/fullscreen") {
                    setFullScreen((current) => !current);
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/commands") {
                    setCommandPaletteOpen(true);
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/copy") {
                    copyLatestResponse();
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/copy-code") {
                    copyLatestCodeBlock();
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/terminal") {
                    setTerminalOpen(true);
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/computer") {
                    setComputerManagementOpen(true);
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/browser") {
                    setBrowserManagementOpen(true);
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/plans") {
                    setPlansOpen(true);
                    setInput("");
                    return;
                  }
                  const panelCommands: Record<
                    string,
                    { id: NonNullable<typeof commandPanel>; query?: string | null; load?: boolean }
                  > = {
                    "/git": { id: "git", query: "status" },
                    "/files": { id: "files" },
                    "/find": { id: "find_files", load: false },
                    "/search": { id: "search", load: false },
                    "/doctor": { id: "doctor" },
                    "/monitor": { id: "monitor" },
                    "/tasks": { id: "tasks" },
                    "/approvals": { id: "approvals" },
                    "/history": { id: "history" },
                    "/history list": { id: "history" },
                    "/history show": { id: "history_show", load: false },
                    "/history delete": { id: "history_delete", load: false },
                    "/history prune": { id: "history_prune", load: false },
                    "/workspace": { id: "workspace" },
                    "/status": { id: "status" },
                    "/tools": { id: "tools" },
                    "/skills": { id: "skills" },
                    "/context": { id: "context" },
                    "/usage": { id: "usage", load: false },
                  };
                  const panelCommand = panelCommands[input.trim().toLowerCase()];
                  if (panelCommand) {
                    setCommandPanel(panelCommand.id);
                    if (panelCommand.load !== false)
                      runCommand(panelCommand.id, panelCommand.query ?? null);
                    setInput("");
                    return;
                  }
                  if (["/mcp", "/plugins"].includes(input.trim().toLowerCase())) {
                    setExtensionManagementSection(input.trim().slice(1).toLowerCase() as "mcp" | "plugins");
                    setInput("");
                    return;
                  }
                  if (["/groups", "/presence"].includes(input.trim().toLowerCase())) {
                    setGroupsManagementSection(input.trim().slice(1).toLowerCase() as "groups" | "presence");
                    setInput("");
                    return;
                  }
                  if (["/schedules", "/memory"].includes(input.trim().toLowerCase())) {
                    setSchedulesMemorySection(input.trim().slice(1).toLowerCase() as "schedules" | "memory");
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/settings") {
                    setNotificationSettingsOpen(true);
                    setInput("");
                    return;
                  }
                  if (["/notifications", "/proposals", "/sources", "/triggers"].includes(input.trim().toLowerCase())) {
                    setRuntimeManagementSection(input.trim().slice(1).toLowerCase() as "notifications" | "proposals" | "sources" | "triggers");
                    setInput("");
                    return;
                  }
                  if (["/gateway", "/voice"].includes(input.trim().toLowerCase())) {
                    setSystemManagementSection(input.trim().slice(1).toLowerCase() as "gateway" | "voice");
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/sessions") {
                    refreshSessions();
                    setSwitcherMode("sessions");
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/workspaces") {
                    refreshSessions();
                    runCommand("workspace_dashboard");
                    setSwitcherMode("workspaces");
                    setInput("");
                    return;
                  }
                  if (input.trim().toLowerCase() === "/workspace-dashboard") {
                    refreshSessions();
                    runCommand("workspace_dashboard");
                    setSwitcherMode("workspaces");
                    setInput("");
                    return;
                  }
                  if (
                    input.trim().toLowerCase() === "/teammates" ||
                    input.trim().toLowerCase() === "/agents"
                  ) {
                    setTeammatesOpen(true);
                    setInput("");
                    return;
                  }
                  if (!input.trim() && attachments.length === 0) return;
                  setTranscriptOffset(0);
                  send(
                    formatChatPrompt(
                      input.trim() || "Please inspect the attached files.",
                      attachments,
                    ),
                  );
                  setInput("");
                  setAttachments([]);
                }}
              />
            </Box>
          ) : null}
          {state.modeNotice ? (
            <Box
              width="100%"
              paddingX={1}
              marginTop={1}
              backgroundColor={MODE_COLORS[state.modeNotice.mode].background}
            >
              <Text color={MODE_COLORS[state.modeNotice.mode].foreground} bold>
                {safeText(state.modeNotice.text)}
              </Text>
            </Box>
          ) : null}
          <Box marginTop={1}>
            <Footer
              branch={state.gitStatus?.branch}
              model={state.session.model}
              autoMode={state.autoMode}
              executionMode={state.executionMode}
              contextTokens={state.lastPromptTokens}
              onModel={() => {
                closeLists();
                openModelPicker();
              }}
              onToggleMode={toggleAutoMode}
              onContext={() => {
                closeLists();
                setCommandPanel("context");
                runCommand("context");
              }}
            />
          </Box>
      </>
      {exitConfirmation && teammatesOpen ? (
        <ExitPrompt title="Exit Luma?" onExit={exit} onStay={() => setExitConfirmation(false)} />
      ) : null}
    </Box>
  );
}
