import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "./hooks/useFocusTrap";

import "./monacoSetup";
import MonacoEditor from "@monaco-editor/react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

import LumaWordmark, { LumaMark } from "./components/LumaWordmark";

import { themes, useTheme } from "./renderer/Theme";

import { useLuma, type AgentTool } from "./renderer/hooks/useLuma";

import SetupWizard from "./setup/SetupWizard";
import ModelPickerDialog from "./components/ModelPickerDialog";
import ExtensionsPanel from "./components/ExtensionsPanel";
import RichResponse from "./components/RichResponse";
import CommandPalette from "./components/CommandPalette";
import CommandOutputDialog from "./components/CommandOutputDialog";
import CommandQueryDialog from "./components/CommandQueryDialog";
import RuntimeNoticeCenter from "./components/RuntimeNoticeCenter";
import { EventSources } from "./components/EventSources";
import { approvalSentence } from "./utils/approvalText";
import { VoicePanel } from "./components/VoicePanel";
import { VoiceIcon, VoiceStrip } from "./components/VoiceMode";
import { useVoiceConversation } from "./renderer/hooks/useVoiceConversation";
import PagesView from "./components/PagesView";

import type { SetupConfig, SetupModel, SetupProvider } from "./stores/setupStore";
import { useSetupStore } from "./stores/setupStore";

import { useWorkspaceStore, type Chat } from "./stores/workspaceStore";
import { MascotAvatar } from "./components/MascotAvatar";
import { ReplyBubbles, TypingBubble } from "./components/ChatBubbles";
import { teammateAccent } from "./utils/teammateAccent";
import { setDeveloperMode, useDeveloperMode } from "./utils/developerMode";
import { getMascotAppearance } from "../../shared/mascot";
import { activityForTool, type MascotActivity } from "../../shared/mascotActivity";
import RenameDialog from "./components/RenameDialog";
import { alertUser, confirmAction } from "./utils/dialogs";
import TaskRecoveryPanel from "./components/TaskRecoveryPanel";
import InspectorResizeHandle from "./components/InspectorResizeHandle";
import { ToolCallList } from "./components/ToolCalls";
import ErrorNotice from "./components/ErrorNotice";
import "./components/ModelMenu.css";
import "./components/NewTeammate.css";
import SuggestionMenu from "./components/SuggestionMenu";
import { formatUsageCost, LEAD_CHECK_IN_SCHEDULE_ID, mainConversationId, SILENT_REPLY } from "../../shared/protocol";
import { ApprovalCard } from "./components/ApprovalCard";
import { BrowserPanel } from "./components/BrowserPanel";
import { GroupChat } from "./components/GroupChat";
import { GroupList } from "./components/GroupList";
import { useGroups } from "./renderer/hooks/useGroups";
import { NotificationSettings } from "./components/NotificationSettings";
import ProviderSettings from "./components/ProviderSettings";
import { TeammatePresenceRow } from "./components/TeammatePresenceRow";
import { QuestionPrompt } from "./components/QuestionPrompt";
import { useTeammatePresence } from "./renderer/hooks/useTeammatePresence";
import { useDismissedTasks } from "./renderer/hooks/useDismissedTasks";
import { relativeTime } from "./utils/relativeTime";
import { describeError } from "./utils/describeError";
import { summarizeActivity } from "./utils/summarizeActivity";
import { describeSchedule } from "./utils/describeSchedule";
import BudgetSettings from "./components/BudgetSettings";
import type { AgentConfiguration, AgentRecord, ApprovalRecord, CommandDescriptor, MemoryEntry, MemoryScope, ScheduleRecord, EventTriggerRecord, EventSourceRecord, TaskRecord, TaskActionRecord, RuntimeEvent, UsageSummary } from "../../shared/protocol";
import { formatChatPrompt, type ChatAttachment } from "../../shared/attachments";
import { completeArguments, type ArgumentContext } from "../../shared/slashArguments";
import { MascotCustomizer } from "./components/MascotCustomizer";
import { getProfileDisplayName, useProfileStore } from "./stores/profileStore";

type AppMode = "agent" | "ide" | "teammates";
type SettingsSection = "appearance" | "general" | "providers" | "gateway" | "voice" | "behavior" | "extensions";
type NavigationSnapshot = { mode: AppMode; chatId: string | null; settingsOpen: boolean; settingsSection: SettingsSection };
type TitlebarStatus = { text: string; color: "blue" | "green" | "amber" | "red" | "muted" };
type TeammateToolRun = { id: string; name: string; input: string; durationMs?: number; failed?: boolean; diff?: string; output?: string; error?: string };
type TeammateTimelineSegment =
  | { kind: "text"; id: string; content: string }
  | { kind: "tools"; id: string; tools: TeammateToolRun[] }
  // A message this run sent to another Teammate.
  | { kind: "handoff"; id: string; to: string; content: string }
  // A message the user added while the run was in progress.
  | { kind: "user"; id: string; content: string; delivered: boolean };

export type WorkspaceNode =
  | {
      type: "folder";
      name: string;
      path: string;
      children: WorkspaceNode[];
    }
  | {
      type: "file";
      name: string;
      path: string;
    };

export type GitChange = {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  kind: "added" | "modified" | "deleted" | "renamed" | "untracked";
  additions?: number;
  deletions?: number;
};

function parseGitChangesOutput(output: string): { isRepository?: boolean; branch: string; files: GitChange[] } {
  const parsed: unknown = JSON.parse(output);
  if (typeof parsed !== "object" || parsed === null || typeof (parsed as { branch?: unknown }).branch !== "string" || !Array.isArray((parsed as { files?: unknown }).files) || ((parsed as { isRepository?: unknown }).isRepository !== undefined && typeof (parsed as { isRepository?: unknown }).isRepository !== "boolean")) {
    throw new Error("Luma Core returned an invalid Git status response.");
  }
  return parsed as { branch: string; files: GitChange[] };
}

const SLASH_COMMANDS = [
  { command: "/help", description: "Show available commands" },
  { command: "/clear", description: "Clear the conversation" },
  { command: "/new", description: "Start a fresh conversation" },
  { command: "/quit", description: "Quit Luma" },
  { command: "/exit", description: "Quit Luma (alias)" },
  { command: "/history", description: "List recent saved chats" },
  { command: "/history list", description: "List saved chats" },
  { command: "/history show", description: "Inspect an archived chat by ID" },
  { command: "/history delete", description: "Delete an archived chat by ID" },
  { command: "/history prune", description: "Delete every saved chat" },
  { command: "/restore", description: "Restore a saved chat by ID" },
  { command: "/summary:add", description: "Save a summary for this chat" },
  { command: "/status", description: "Show model, workspace and session status" },
  { command: "/workspace", description: "Show the active workspace" },
  { command: "/version", description: "Show the Luma version" },
  { command: "/doctor", description: "Inspect model, workspace and session health" },
  { command: "/tools", description: "List tools enabled in this session" },
  { command: "/skills", description: "Discover available Agent Skills" },
  { command: "/plugins", description: "List installed native Luma plugins" },
  { command: "/mcp", description: "List configured MCP servers" },
  { command: "/teammates", description: "List persistent personal agents" },
  { command: "/agents", description: "List persistent personal agents (alias)" },
  { command: "/tasks", description: "List recent persistent tasks" },
  { command: "/approvals", description: "List pending approvals" },
  { command: "/schedules", description: "List scheduled teammate work" },
  { command: "/memory", description: "List saved user and workspace memories" },
  { command: "/resume", description: "Resume an interrupted task" },
  { command: "/plan", description: "Create a plan without implementing" },
  { command: "/init", description: "Initialize workspace instructions" },
  { command: "/model", description: "Change the default model" },
  { command: "/model session", description: "Change the model for this session only" },
];

const TEAMMATE_SLASH_COMMANDS = [
  { command: "/help", description: "Show Teammates commands" },
  { command: "/new", description: "Start a side thread apart from the main chat" },
  { command: "/history", description: "Show this teammate's full history" },
  { command: "/settings", description: "Open teammate settings" },
  { command: "/memory", description: "Open teammate memory" },
  { command: "/schedule", description: "Manage recurring work" },
  { command: "/status", description: "Show teammate status" },
  { command: "/pause", description: "Pause this teammate" },
  { command: "/resume", description: "Resume this teammate" },
  { command: "/stop", description: "Stop the active task" },
];

const SPECIALIZATION_PRESETS = [
  "Software Architect",
  "Frontend Developer",
  "Backend Developer",
  "Security Reviewer",
  "QA Engineer",
  "DevOps Engineer",
  "Code Reviewer",
  "Technical Writer",
  "Research Analyst",
  "Data Analyst",
  "Product Strategist",
  "Performance Engineer",
];

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`transition-transform ${open ? "rotate-90" : ""}`}
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2h6.5A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11z" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 3.5h8l4 4v13H6z" />
      <path d="M14 3.5v4h4" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 5 5" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function PanelCloseIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M14.5 4.5v15" /></svg>;
}

const MEMORY_SCOPE_LABELS: Record<string, string> = { agent: "This teammate", user: "Shared user memory", project: "Current workspace" };
const TRIGGER_EVENT_LABELS: Record<string, string> = {
  "task.completed": "A task completes", "task.failed": "A task fails",
  "approval.requested": "An approval is requested", "memory.created": "Memory is saved",
  "workspace.files_changed": "Files change", "webhook.received": "A webhook arrives",
};

function statusLabel(status: string) {
  const labels: Record<string, string> = {
    queued: "Queued", running: "Working", waiting_for_approval: "Needs approval", waiting_for_input: "Needs your answer",
    completed: "Completed", failed: "Failed", interrupted: "Interrupted", cancelled: "Cancelled",
  };
  if (labels[status]) return labels[status];
  const text = status.replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A failed run. When the model or its provider is the problem, offer another one. */
function TeammateFailure({ error, onChangeModel }: { error?: string | null; onChangeModel: () => void }) {
  const modelProblem = ["auth", "limit", "model", "network", "provider"].includes(describeError(error).kind);
  return <ErrorNotice error={error} fallbackTitle="Task failed" {...(modelProblem ? { hint: "Change this teammate's model, or check the provider in Settings, under Providers.", onRetry: onChangeModel, retryLabel: "Change model" } : {})} />;
}

/** Shown when a chat message is hovered or focused. */
function MessageTime({ seconds }: { seconds: number }) {
  const date = new Date(seconds * 1000);
  const today = date.toDateString() === new Date().toDateString();
  return <time className="luma-message-time" dateTime={date.toISOString()} title={date.toLocaleString()}>{date.toLocaleString(undefined, today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>;
}

/** One wording per Teammate state, shared by the chat header and settings. */
function agentStatusLabel(status: string) {
  const labels: Record<string, string> = { idle: "Ready", active: "Working", waiting: "Needs you", paused: "Paused", stopped: "Stopped" };
  return labels[status] ?? statusLabel(status);
}

function toolActivityLabel(tools: { name: string }[]) {
  const displayNames: Record<string, string> = {
    read_file: "Read", list_directory: "List", search_files: "Grep", write_file: "Write",
    patch_file: "Edit", run_command: "Terminal", web_search: "Search", fetch_url: "Fetch",
    http_request: "HTTP",
  };
  const labels = [...new Set(tools.map((tool) => displayNames[tool.name] ?? tool.name.split(/[_-]/g).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ")))];
  const names = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}` : labels[0] ?? "tools";
  return `Used ${tools.length} ${names}`;
}

function editedToolFiles(tools: Array<{ id: string; name: string; input: string; diff?: string; failed?: boolean }>) {
  const files = tools.flatMap((tool) => {
    if ((tool.name !== "write_file" && tool.name !== "patch_file") || tool.failed) return [];
    let path = "";
    try {
      const input = JSON.parse(tool.input) as Record<string, unknown>;
      const candidate = input.path ?? input.file_path ?? input.filePath ?? input.target;
      if (typeof candidate === "string") path = candidate;
    } catch {
      const match = tool.input.match(/(?:^|[,{\s])(?:"?(?:path|file_path|filePath|target)"?)\s*[:=]\s*["']([^"']+)["']/);
      if (match) path = match[1];
    }
    if (!path) return [];
    const additions = tool.diff?.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
    const deletions = tool.diff?.split("\n").filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
    return [{ id: tool.id, path, additions, deletions }];
  });
  return [...new Map(files.map((file) => [file.path, file])).values()];
}

function toolActivitySummary(tools: Array<{ id: string; name: string; input: string; diff?: string; failed?: boolean }>) {
  const editedCount = editedToolFiles(tools).length;
  return editedCount > 0
    ? `Edited ${editedCount} ${editedCount === 1 ? "file" : "files"}`
    : toolActivityLabel(tools);
}

function EditedFilesList({ tools }: { tools: Array<{ id: string; name: string; input: string; diff?: string; failed?: boolean }> }) {
  const files = editedToolFiles(tools);
  if (files.length === 0) return null;
  return <div className="luma-edited-files" aria-label="Edited files">
    {files.map((file) => <div key={file.id} className="luma-edited-file">
      <FileIcon />
      <span className="luma-edited-file-path" title={file.path}>{file.path.split(/[\\/]/).pop() || file.path}</span>
      {file.additions !== undefined && file.additions > 0 && <span className="luma-diff-additions">+{file.additions}</span>}
      {file.deletions !== undefined && file.deletions > 0 && <span className="luma-diff-deletions">−{file.deletions}</span>}
      <span className="luma-edited-file-status">Edited</span>
    </div>)}
  </div>;
}

/** Whether a routine or event trigger started this run, not the user. */
/** The core's shared-defaults record. Hidden from every teammate list. */
const GLOBAL_AGENT_ID = "agent_global";

function isBackgroundTask(task: TaskRecord) {
  return !task.parent_task_id && Boolean(task.schedule_id || task.origin_trigger_id);
}

/** The name of the Teammate whose message started this run, if one did. */
function peerSender(task: TaskRecord, agents: AgentRecord[]) {
  const origin = task.origin_trigger_id;
  if (!origin?.startsWith("peer:")) return undefined;
  return agents.find((agent) => agent.id === origin.slice("peer:".length))?.name ?? "a teammate";
}

function routeTeammateMentions(prompt: string, agents: AgentRecord[]) {
  const destinations = agents.filter((agent) => {
    const escaped = agent.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|\\s)@${escaped}(?=$|\\s|[,.;:!?])`, "i").test(prompt);
  });
  let routedPrompt = prompt;
  for (const agent of destinations) {
    const escaped = agent.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    routedPrompt = routedPrompt.replace(new RegExp(`(^|\\s)@${escaped}(?=$|\\s|[,.;:!?])`, "gi"), "$1");
  }
  return { destinations, prompt: routedPrompt.replace(/\s+/g, " ").trim() };
}

function TeammateModelDropdown({ agent, scope = "global", onChanged, onOpenAdvanced }: { agent?: AgentRecord; scope?: "global" | "session"; onChanged: (config?: SetupConfig) => void; onOpenAdvanced?: (scope: "global" | "session") => void }) {
  const [open, setOpen] = useState(false);
  const [selectionScope, setSelectionScope] = useState(scope);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [config, setConfig] = useState<SetupConfig | null>(null);
  const [provider, setProvider] = useState<SetupProvider | null>(null);
  const [models, setModels] = useState<SetupModel[]>([]);
  const [search, setSearch] = useState("");
  const [activeModelIndex, setActiveModelIndex] = useState(0);
  const [selectedLabels, setSelectedLabels] = useState<{ global: string; session: string }>({ global: agent?.configuration.model ?? "", session: "" });
  const [selectedModelIds, setSelectedModelIds] = useState<{ global: string; session: string }>({ global: agent?.configuration.model ?? "", session: "" });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const currentLabel = selectedLabels[selectionScope] || (selectionScope === "session" ? "Conversation model" : agent?.configuration.model || config?.model.name || "Loading model…");

  useEffect(() => { setSelectionScope(scope); }, [scope]);

  useEffect(() => {
    let active = true;
    void window.luma.getSetupConfig().then((saved) => { if (active) setConfig(saved); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setSelectedLabels({ global: agent?.configuration.model ?? "", session: "" });
  }, [agent?.configuration.model]);

  useEffect(() => {
    if (!open) { setMenuPosition(null); return; }
    const updatePosition = () => {
      const anchor = triggerRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const menuHeight = Math.min(410, window.innerHeight - 24);
      const openAbove = rect.top >= menuHeight + 12;
      const top = openAbove ? rect.top - menuHeight - 8 : Math.min(rect.bottom + 8, window.innerHeight - menuHeight - 12);
      const menuWidth = Math.min(320, window.innerWidth - 16);
      const preferred = rect.left + rect.width / 2 < window.innerWidth / 2 ? rect.left : rect.right - menuWidth;
      const left = Math.max(8, Math.min(preferred, window.innerWidth - menuWidth - 8));
      setMenuPosition({ top: Math.max(8, top), left });
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); triggerRef.current?.focus(); } };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function showModels() {
    setOpen((value) => !value);
    if (open || models.length > 0 || loading) return;
    setLoading(true);
    setError("");
    try {
      setSearch("");
      setActiveModelIndex(0);
      const [saved, available] = await Promise.all([window.luma.getSetupConfig(), window.luma.getProviders()]);
      if (!saved) throw new Error("Configure a model before choosing one.");
      const providerId = agent?.configuration.provider ?? saved.model.provider;
      const selectedProvider = available.find((item) => item.id === providerId) ?? null;
      if (!selectedProvider) throw new Error(`Provider not found: ${providerId}`);
      setConfig(saved);
      setSelectedModelIds((current) => ({ ...current, global: agent?.configuration.model ?? saved.model.name }));
      setProvider(selectedProvider);
      const endpoint = agent?.configuration.endpoint ?? saved.model.endpoint;
      const apiKey = saved.provider_api_keys?.[providerId]
        ?? (saved.model.provider === providerId ? saved.model.api_key ?? undefined : undefined);
      setModels(await window.luma.getModels(selectedProvider, { apiKey, endpoint }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }

  async function chooseModel(model: SetupModel) {
    if (!provider) return;
    setLoading(true);
    setError("");
    try {
      const endpoint = agent?.configuration.endpoint ?? config?.model.endpoint ?? provider.endpoint;
      if (agent) {
        await window.luma.updateAgent({
          id: agent.id,
          configuration: { ...agent.configuration, provider: provider.id, model: model.id, endpoint },
        });
      } else if (config) {
        const selectedApiKey = config.provider_api_keys?.[provider.id]
          ?? (config.model.provider === provider.id ? config.model.api_key ?? null : null);
        const next: SetupConfig = {
          ...config,
          providers: provider.category === "Custom"
            ? [...(config.providers ?? []).filter((item) => item.id !== provider.id), { ...provider, endpoint }]
            : config.providers ?? [],
          model: { provider: provider.id, endpoint, name: model.id, api_key: selectedApiKey },
        };
        const persistedConfig = selectionScope === "session" ? { ...next, model: config.model } : next;
        await window.luma.saveSetupConfig(persistedConfig);
        if (selectionScope === "session") await window.luma.setSessionModel(next.model);
        setConfig(persistedConfig);
        onChanged(persistedConfig);
      }
      setSelectedLabels((current) => ({ ...current, [selectionScope]: model.name }));
      setSelectedModelIds((current) => ({ ...current, [selectionScope]: model.id }));
      setOpen(false);
      if (agent) onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }

  const filtered = models.filter((model) => `${model.name} ${model.id}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="relative shrink-0">
    <button ref={triggerRef} type="button" aria-label={`Current model ${currentLabel}. Choose a model`} aria-haspopup="dialog" aria-expanded={open} onKeyDown={(event) => {
      if (["ArrowDown", "Enter", " "].includes(event.key)) { event.preventDefault(); if (!open) void showModels(); }
    }} onClick={() => void showModels()} disabled={loading} className="luma-model-inline max-w-[220px]" title={`Current model: ${currentLabel}. Change model`}>
      <span className="luma-model-inline-label">{currentLabel.slice(currentLabel.lastIndexOf("/") + 1)}</span><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {open && menuPosition && createPortal(<div ref={menuRef} role="dialog" aria-label="Choose a model" style={{ position: "fixed", top: menuPosition.top, left: menuPosition.left, width: "min(300px, calc(100vw - 16px))", maxHeight: "min(380px, calc(100vh - 24px))", zIndex: 9999 }} className="luma-modelmenu">
      <div className="luma-modelmenu-search"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="6.8" cy="6.8" r="4.6"/><path d="m10.2 10.2 3.2 3.2"/></svg><input autoFocus role="combobox" aria-autocomplete="list" aria-expanded="true" value={search} onChange={(event) => { setSearch(event.target.value); setActiveModelIndex(0); }} aria-activedescendant={filtered[activeModelIndex] ? `teammate-model-option-${activeModelIndex}` : undefined} onKeyDown={(event) => {
        if (["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(event.key) && filtered.length) {
          event.preventDefault();
          const direction = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1;
          const next = (activeModelIndex + direction + filtered.length) % filtered.length;
          setActiveModelIndex(next);
          document.getElementById(`teammate-model-option-${next}`)?.scrollIntoView({ block: "nearest" });
        }
        else if (event.key === "Enter" && filtered[activeModelIndex]) { event.preventDefault(); void chooseModel(filtered[activeModelIndex]); }
        else if (event.key === "Escape") { event.preventDefault(); setOpen(false); triggerRef.current?.focus(); }
      }} placeholder={models.length > 0 ? `Search ${models.length} models` : "Search models"} aria-label="Search models" aria-controls="teammate-model-options" /></div>
      <div className="luma-modelmenu-list" id="teammate-model-options" role="listbox" aria-label="Available models">
        {loading ? <div className="luma-modelmenu-state" role="status"><span className="luma-modelmenu-spinner" />Loading models…</div> : filtered.map((model, index) => {
          const selected = selectedModelIds[selectionScope] === model.id;
          return <button id={`teammate-model-option-${index}`} key={model.id} type="button" role="option" aria-selected={selected} data-active={index === activeModelIndex} onMouseEnter={() => setActiveModelIndex(index)} onClick={() => void chooseModel(model)} className="luma-modelmenu-option">
            <span className="luma-modelmenu-name">{model.name}</span>
            {model.id !== model.name && <span className="luma-modelmenu-id">{model.id}</span>}
            {selected && <svg className="luma-modelmenu-check" aria-label="Current" viewBox="0 0 16 16"><path d="m3 8 3.2 3.2L13 4.5" /></svg>}
          </button>;
        })}
        {!loading && filtered.length === 0 && <div className="luma-modelmenu-state">{search ? `No model matches “${search}”.` : "No models available for this provider."}</div>}
      </div>
      {error && <div className="luma-modelmenu-error"><ErrorNotice error={error} variant="inline" /></div>}
      <div className="luma-modelmenu-footer">
        {!agent ? <div className="luma-modelmenu-scope" role="group" aria-label="Apply model to"><button type="button" aria-pressed={selectionScope === "global"} onClick={() => setSelectionScope("global")}>All chats</button><button type="button" aria-pressed={selectionScope === "session"} onClick={() => setSelectionScope("session")}>This chat</button></div> : <span />}
        <button type="button" className="luma-modelmenu-link" onClick={() => { setOpen(false); onOpenAdvanced?.(selectionScope); }} disabled={!onOpenAdvanced}>Provider settings</button>
      </div>
    </div>, document.body)}
  </div>;
}

function PinIcon({ filled }: { filled?: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 4.5 19.5 9l-3.2.8a2 2 0 0 0-1.5 1.5L14 15l-5-5 .7-.8a2 2 0 0 0 1.5-1.5L12 4.5z" />
      <path d="m9 15-5 5" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.64 5.64l1.42 1.42M16.94 16.94l1.42 1.42M18.36 5.64l-1.42 1.42M7.06 16.94l-1.42 1.42" />
      <circle cx="12" cy="12" r="3.5" />
    </svg>
  );
}

function FastForwardIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 6.2v11.6a.8.8 0 0 0 1.25.66L13 13.1V17.8a.8.8 0 0 0 1.25.66l8.2-5.8a.8.8 0 0 0 0-1.32l-8.2-5.8A.8.8 0 0 0 13 6.2v4.7L5.25 5.54A.8.8 0 0 0 4 6.2Z" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 12h15" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  );
}

function SettingsPanel({
  open,
  onClose,
  initialSection,
  connected,
  setupConfig,
  workspacePath,
  sidebarBlur,
  onSidebarBlurChange,
  compactHistory,
  onCompactHistoryChange,
  reducedMotion,
  onReducedMotionChange,
  sendWithEnter,
  onSendWithEnterChange,
  autoScrollToLatest,
  onAutoScrollToLatestChange,
  showToolActivity,
  onShowToolActivityChange,
  onChangeModel,
  onOpenTour,
  onRerunSetup,
}: {
  open: boolean;
  onClose: () => void;
  initialSection: SettingsSection;
  connected: boolean;
  setupConfig: SetupConfig | null;
  workspacePath: string;
  sidebarBlur: boolean;
  onSidebarBlurChange: (enabled: boolean) => void;
  compactHistory: boolean;
  onCompactHistoryChange: (enabled: boolean) => void;
  reducedMotion: boolean;
  onReducedMotionChange: (enabled: boolean) => void;
  sendWithEnter: boolean;
  onSendWithEnterChange: (enabled: boolean) => void;
  autoScrollToLatest: boolean;
  onAutoScrollToLatestChange: (enabled: boolean) => void;
  showToolActivity: boolean;
  onShowToolActivityChange: (enabled: boolean) => void;
  onChangeModel: () => void;
  onOpenTour: () => void;
  onRerunSetup: () => void;
}) {
  const { theme, setTheme, definition } = useTheme();
  const profileName = useProfileStore((state) => state.name);
  const setProfileName = useProfileStore((state) => state.setName);
  const trapRef = useFocusTrap(open);
  const [accentColor, setAccentColor] = useState(() => {
    try { return window.localStorage.getItem("luma.accent") ?? ""; }
    catch { return ""; }
  });
  const [gatewayStatus, setGatewayStatus] = useState<"running" | "stopped" | "unknown">("unknown");
  const [gatewayBusy, setGatewayBusy] = useState(false);
  const [gatewayError, setGatewayError] = useState("");
  const [gatewayLogs, setGatewayLogs] = useState("");
  const [gatewayInfo, setGatewayInfo] = useState<{ directory: string; endpoint: string; runtimeDatabase: string; logFile: string } | null>(null);
  const [coreBinaryMode, setCoreBinaryMode] = useState<"bundled" | "path" | "custom">("bundled");
  const [coreBinaryPath, setCoreBinaryPath] = useState("");
  const [coreBinaryCurrent, setCoreBinaryCurrent] = useState("");
  const [coreBinaryOverride, setCoreBinaryOverride] = useState(false);
  const [coreBinaryInstalled, setCoreBinaryInstalled] = useState(false);
  const [coreBinaryBusy, setCoreBinaryBusy] = useState(false);
  const [coreBinaryError, setCoreBinaryError] = useState("");

  useEffect(() => {
    const root = document.documentElement;
    if (/^#[0-9a-f]{6}$/i.test(accentColor)) {
      root.dataset.customAccent = "true";
      root.style.setProperty("--luma-accent", accentColor);
      root.style.setProperty("--luma-accent-soft", `color-mix(in srgb, ${accentColor} 12%, transparent)`);
      try { window.localStorage.setItem("luma.accent", accentColor); } catch { /* Keep the current session preference. */ }
    } else {
      delete root.dataset.customAccent;
      root.style.removeProperty("--luma-accent");
      root.style.removeProperty("--luma-accent-soft");
      try { window.localStorage.removeItem("luma.accent"); } catch { /* Keep the current session preference. */ }
    }
  }, [accentColor]);

  const [section, setSection] = useState<SettingsSection>(initialSection);

  useEffect(() => {
    if (open) setSection(initialSection);
  }, [initialSection, open]);

  const refreshGateway = useCallback(async () => {
    const [status, logs, info] = await Promise.all([
      window.luma.gatewayCommand("status"),
      window.luma.getGatewayLogs(100),
      window.luma.getGatewayInfo(),
    ]);
    setGatewayStatus(status.trim() === "running" ? "running" : "stopped");
    setGatewayLogs(logs);
    setGatewayInfo(info);
    setGatewayError("");
  }, []);

  useEffect(() => {
    if (!open || section !== "gateway") return;
    let active = true;
    void refreshGateway().catch((reason: unknown) => {
      if (active) setGatewayError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { active = false; };
  }, [open, refreshGateway, section]);

  useEffect(() => {
    if (!open || section !== "general") return;
    let active = true;
    void window.luma.getCoreBinary().then((settings) => {
      if (!active) return;
      setCoreBinaryMode(settings.mode);
      setCoreBinaryPath(settings.customPath ?? "");
      setCoreBinaryCurrent(settings.binary);
      setCoreBinaryOverride(settings.environmentOverride);
      setCoreBinaryInstalled(settings.installed);
      setCoreBinaryError("");
    }).catch((reason: unknown) => {
      if (active) setCoreBinaryError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { active = false; };
  }, [open, section]);

  async function applyCoreBinary() {
    setCoreBinaryBusy(true);
    setCoreBinaryError("");
    try {
      const settings = await window.luma.setCoreBinary({
        mode: coreBinaryMode,
        customPath: coreBinaryMode === "custom" ? coreBinaryPath : null,
      });
      setCoreBinaryCurrent(settings.binary);
      setCoreBinaryPath(settings.customPath ?? "");
      setCoreBinaryOverride(settings.environmentOverride);
      setCoreBinaryInstalled(settings.installed);
    } catch (reason) {
      setCoreBinaryError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setCoreBinaryBusy(false);
    }
  }

  async function chooseCoreBinary() {
    try {
      const selected = await window.luma.chooseCoreBinary();
      if (selected) {
        setCoreBinaryPath(selected);
        setCoreBinaryMode("custom");
        setCoreBinaryError("");
      }
    } catch (reason) {
      setCoreBinaryError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function manageGateway(command: "start" | "stop" | "restart") {
    setGatewayBusy(true);
    setGatewayError("");
    try {
      await window.luma.gatewayCommand(command);
      await refreshGateway();
    } catch (reason) {
      setGatewayError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setGatewayBusy(false);
    }
  }

  useEffect(() => {
    if (!open) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        aria-label="Close settings"
        onClick={onClose}
        className="luma-modal-overlay fixed inset-0 z-30 cursor-default bg-[var(--luma-scrim)]"
      />

      <div
        ref={trapRef as React.RefObject<HTMLDivElement>}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        aria-describedby="settings-description"
        className="
          luma-modal-content
          no-drag
          fixed left-1/2 top-1/2 z-40
          flex h-[560px] w-[720px]
          -translate-x-1/2 -translate-y-1/2
          overflow-hidden
          rounded-lg
          border border-[var(--luma-border-strong)]
          bg-[var(--luma-surface-raised)]
          shadow-lg ring-1 ring-[var(--luma-border)]
        "
      >
        <button type="button" onClick={onClose} aria-label="Close settings" title="Close settings" className="luma-settings-close luma-settings-close--corner">×</button>
        <div
          className="
            w-[140px] shrink-0
            border-r border-[var(--luma-border)]
            bg-[var(--luma-surface)]
            p-2
          "
        >
          <div className="mb-1 flex items-center justify-between px-2 py-1"><div id="settings-title" className="luma-kicker">Settings</div></div>
          <div id="settings-description" className="sr-only">
            Configure Luma's appearance, connection, and model settings
          </div>

          <SettingsNavButton
            active={section === "appearance"}
            onClick={() => setSection("appearance")}
          >
            Appearance
          </SettingsNavButton>

          <SettingsNavButton
            active={section === "general"}
            onClick={() => setSection("general")}
          >
            General
          </SettingsNavButton>
          <SettingsNavButton active={section === "providers"} onClick={() => setSection("providers")}>Providers</SettingsNavButton>
          <SettingsNavButton active={section === "gateway"} onClick={() => setSection("gateway")}>Gateway</SettingsNavButton>
          <SettingsNavButton active={section === "voice"} onClick={() => setSection("voice")}>Voice</SettingsNavButton>
          <SettingsNavButton
            active={section === "behavior"}
            onClick={() => setSection("behavior")}
          >
            Behavior
          </SettingsNavButton>
          <SettingsNavButton active={section === "extensions"} onClick={() => setSection("extensions")}>Extensions</SettingsNavButton>
        </div>

        <div className="min-w-0 flex-1 overflow-y-auto p-4">
          {section === "appearance" && (
            <>
          <div className="mb-4">
            <h2 className="text-[13px] font-medium text-[var(--luma-text)]">Appearance</h2>
            <p className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">
              Customize the look and feel of Luma.
            </p>
          </div>

              <div className="grid grid-cols-2 gap-2">
                {themes.map((item) => (
                  <ThemeCard
                    key={item.id}
                    theme={item}
                    selected={theme === item.id}
                    onClick={() => setTheme(item.id)}
                  />
                ))}
              </div>

              <div className="mt-4 flex items-center justify-between border-b border-[var(--luma-border)] py-3">
                <div><div className="text-[13px] font-medium">Accent color</div><div className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">Customize highlights and controls without changing surface colors.</div></div>
                <div className="flex items-center gap-2"><input aria-label="Custom accent color" type="color" value={accentColor || definition.accent} onChange={(event) => setAccentColor(event.target.value)} className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent p-0" /><button type="button" onClick={() => setAccentColor("")} className="text-[12px] text-[var(--luma-text-muted)] hover:text-[var(--luma-text)]">Reset</button></div>
              </div>

      {window.luma.platform !== "linux" && <SettingsRow
        title="Sidebar blur"
        description="Use the native translucent surface"
        value={sidebarBlur ? "Enabled" : "Disabled"}
        actionLabel={sidebarBlur ? "Disable" : "Enable"}
        onAction={() => onSidebarBlurChange(!sidebarBlur)}
      />}

              <div
                className="
                  mt-3 rounded-md
                  border border-[var(--luma-border)]
                  bg-[var(--luma-surface)]
                  p-3
                "
              >
                <div className="flex items-center gap-2">
                  <div
                    className="
                      h-7 w-7 rounded-md
                      bg-[var(--luma-accent-soft)]
                    "
                  />

                  <div>
                    <div className="text-[13px] font-medium">
                      {definition.name}
                    </div>

                    <div className="text-[12px] text-[var(--luma-text-muted)]">
                      {definition.description}
                    </div>
                  </div>

                  <div
                    className="
                      ml-auto h-2 w-2 rounded-full
                      bg-[var(--luma-accent)]
                    "
                  />
                </div>
              </div>
            </>
          )}

          {section === "general" && (
            <>
              <div className="mb-4">
                <h2 className="text-[13px] font-medium text-[var(--luma-text)]">General</h2>
                <p className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">
                  Workspace and connection settings.
                </p>
              </div>

              <div className="mb-3 border-b border-[var(--luma-border)] pb-4">
                <label className="block text-[12px] font-medium text-[var(--luma-text)]" htmlFor="luma-profile-name">What should Luma call you?</label>
                <input id="luma-profile-name" value={profileName} onChange={(event) => setProfileName(event.target.value)} maxLength={48} placeholder="User" autoComplete="nickname" className="luma-input mt-2 h-9 w-full text-[12px]" />
                <p className="mt-1.5 text-[11.5px] text-[var(--luma-text-muted)]">Used for your profile in the sidebar. Leave blank to use “User”.</p>
              </div>

              <DeveloperModeSetting />

              <SettingsRow
                title="Workspace"
                description="Files shown in the IDE panel"
                value={workspacePath || "Loading…"}
              />

              <SettingsRow
                title="Connection"
                description="Desktop server status"
                value={connected ? "Connected" : "Disconnected"}
              />

              <div className="mt-4 border-t border-[var(--luma-border)] pt-4">
                <div className="mb-3">
                  <h3 className="text-[13px] font-medium text-[var(--luma-text)]">Luma core runtime</h3>
                  <p className="mt-0.5 text-[12px] leading-5 text-[var(--luma-text-muted)]">Choose which luma-core executable powers this desktop app. Changing it restarts the core connection.</p>
                </div>
                <label htmlFor="luma-core-source" className="mb-1.5 block text-[12px] font-medium text-[var(--luma-text-secondary)]">Core source</label>
                <select id="luma-core-source" value={coreBinaryMode} onChange={(event) => setCoreBinaryMode(event.target.value as "bundled" | "path" | "custom")} className="luma-input h-9 w-full text-[12px]">
                  <option value="bundled">{coreBinaryInstalled ? "Installed Luma Core" : "Bundled with Luma"}</option>
                  <option value="path">Global executable on PATH</option>
                  <option value="custom">Custom executable…</option>
                </select>
                {coreBinaryMode === "custom" && <div className="mt-2 flex gap-2">
                  <input aria-label="Custom Luma core executable path" readOnly value={coreBinaryPath} placeholder="Choose an executable file…" className="luma-input h-9 min-w-0 flex-1 text-[11.5px]" />
                  <button type="button" disabled={coreBinaryBusy} onClick={() => void chooseCoreBinary()} className="luma-inspector-action">Browse…</button>
                </div>}
                <div className="mt-2 break-all rounded-md bg-[var(--luma-surface)] px-2.5 py-2 font-mono text-[11.5px] leading-4 text-[var(--luma-text-muted)]">Current: {coreBinaryCurrent || "Loading…"}</div>
                {coreBinaryOverride && <p className="mt-1.5 text-[11.5px] text-[var(--luma-warning)]">LUMA_BINARY overrides this selection. Unset that environment variable before applying a different core source.</p>}
                {coreBinaryError && <div className="mt-2"><ErrorNotice error={coreBinaryError} variant="inline" /></div>}
                <div className="mt-2 flex justify-end"><button type="button" disabled={coreBinaryBusy || coreBinaryOverride || (coreBinaryMode === "custom" && !coreBinaryPath.trim())} onClick={() => void applyCoreBinary()} className="luma-inspector-action is-primary">{coreBinaryBusy ? "Restarting core…" : "Apply and restart"}</button></div>
              </div>

              <SettingsRow
                title="Model"
                description={setupConfig ? setupConfig.model.provider : "No provider configured"}
                value={setupConfig?.model.name ?? "Not configured"}
                actionLabel="Providers"
                onAction={() => setSection("providers")}
              />

              <SettingsRow
                title="Confirmations"
                description="Luma asks before running tools that change files"
                value="Required"
              />

              <SettingsRow
                title="Desktop tour"
                description="Take another look around the Luma interface"
                value="Available"
                actionLabel="Show tour"
                onAction={onOpenTour}
              />
              <SettingsRow
                title="Run setup again"
                description="Revisit your profile, provider, and model configuration"
                value="Available"
                actionLabel="Open setup"
                onAction={onRerunSetup}
              />
            </>
          )}

          {section === "behavior" && (
            <>
              <div className="mb-4">
                <h2 className="text-[13px] font-medium text-[var(--luma-text)]">Behavior</h2>
                <p className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">Tune motion and workspace density.</p>
              </div>
              <SettingsRow
                title="Compact history"
                description="Use denser conversation rows in the sidebar"
                value={compactHistory ? "Enabled" : "Disabled"}
                actionLabel={compactHistory ? "Disable" : "Enable"}
                onAction={() => onCompactHistoryChange(!compactHistory)}
              />
              <SettingsRow
                title="Reduce motion"
                description="Minimize interface transitions and animations"
                value={reducedMotion ? "Enabled" : "Disabled"}
                actionLabel={reducedMotion ? "Disable" : "Enable"}
                onAction={() => onReducedMotionChange(!reducedMotion)}
              />
              <SettingsRow
                title="Send with Enter"
                description="Send messages with Enter; use Shift+Enter for a new line"
                value={sendWithEnter ? "Enabled" : "Disabled"}
                actionLabel={sendWithEnter ? "Disable" : "Enable"}
                onAction={() => onSendWithEnterChange(!sendWithEnter)}
              />
              <SettingsRow
                title="Auto-scroll to latest message"
                description="Keep the Code conversation pinned to its newest activity"
                value={autoScrollToLatest ? "Enabled" : "Disabled"}
                actionLabel={autoScrollToLatest ? "Disable" : "Enable"}
                onAction={() => onAutoScrollToLatestChange(!autoScrollToLatest)}
              />
              <SettingsRow
                title="Show tool activity"
                description="Show tool runs and results in the Code conversation"
                value={showToolActivity ? "Shown" : "Hidden"}
                actionLabel={showToolActivity ? "Hide" : "Show"}
                onAction={() => onShowToolActivityChange(!showToolActivity)}
              />
            </>
          )}
          {section === "gateway" && (
            <>
              <div className="mb-4">
                <h2 className="text-[13px] font-medium text-[var(--luma-text)]">Gateway</h2>
                <p className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">Manage the persistent Luma core service that runs Teammates tasks and schedules.</p>
              </div>
              <div className="flex items-center justify-between rounded-md border border-[var(--luma-border)] px-3 py-2.5">
                <div><div className="text-[12px] font-medium">Gateway status</div><div className={`mt-0.5 text-[11.5px] ${gatewayStatus === "running" ? "text-[var(--luma-success)]" : "text-[var(--luma-text-muted)]"}`}>{gatewayStatus === "unknown" ? "Checking…" : gatewayStatus === "running" ? "Running" : "Stopped"}</div></div>
                <button type="button" onClick={() => void refreshGateway().catch((reason: unknown) => setGatewayError(reason instanceof Error ? reason.message : String(reason)))} disabled={gatewayBusy} className="luma-btn-secondary h-7 px-2.5 text-[11.5px]">Refresh</button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={gatewayBusy || gatewayStatus === "running"} onClick={() => void manageGateway("start")} className="luma-btn-primary h-8 px-3 text-[11.5px]">Start</button>
                <button type="button" disabled={gatewayBusy || gatewayStatus !== "running"} onClick={() => void manageGateway("stop")} className="luma-btn-secondary h-8 px-3 text-[11.5px]">Stop</button>
                <button type="button" disabled={gatewayBusy} onClick={() => void manageGateway("restart")} className="luma-btn-secondary h-8 px-3 text-[11.5px]">Restart</button>
              </div>
              {gatewayBusy && <p className="mt-2 text-[11.5px] text-[var(--luma-text-muted)]">Applying gateway command…</p>}
              {gatewayError && <div className="mt-2"><ErrorNotice error={gatewayError} variant="inline" /></div>}
              {gatewayInfo && <div className="mt-4 space-y-2 rounded-md border border-[var(--luma-border)] p-3 text-[11.5px]"><div className="luma-kicker">Service paths</div><div><div className="text-[var(--luma-text-muted)]">Control endpoint</div><div className="break-all font-mono text-[var(--luma-text-secondary)]">{gatewayInfo.endpoint}</div></div><div><div className="text-[var(--luma-text-muted)]">Runtime database</div><div className="break-all font-mono text-[var(--luma-text-secondary)]">{gatewayInfo.runtimeDatabase}</div></div><div><div className="text-[var(--luma-text-muted)]">Log file</div><div className="break-all font-mono text-[var(--luma-text-secondary)]">{gatewayInfo.logFile}</div></div></div>}
              <div className="mt-4"><div className="mb-2 flex items-center justify-between"><h3 className="luma-kicker">Recent logs</h3><div className="flex gap-2"><button type="button" onClick={() => void window.luma.getGatewayLogs(100).then(setGatewayLogs).catch((reason: unknown) => setGatewayError(reason instanceof Error ? reason.message : String(reason)))} className="luma-inspector-action is-ghost">Refresh logs</button><button type="button" onClick={() => void window.luma.openGatewayLog()} className="luma-inspector-action is-ghost">Open log file</button></div></div><pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md border border-[var(--luma-border)] bg-[var(--luma-bg)] p-2 font-mono text-[11.5px] leading-4 text-[var(--luma-text-muted)]">{gatewayLogs || "No gateway log output yet."}</pre></div>
            </>
          )}
          {section === "providers" && <ProviderSettings onChangeModel={onChangeModel} />}

          {section === "voice" && <VoicePanel />}
          {section === "extensions" && <ExtensionsPanel />}
        </div>
      </div>
    </>
  );
}

function DeveloperModeSetting() {
  const developer = useDeveloperMode();
  return (
    <label className="mb-3 flex cursor-pointer items-start justify-between gap-4 border-b border-[var(--luma-border)] pb-4">
      <span className="min-w-0">
        <span className="block text-[12px] font-medium text-[var(--luma-text)]">Developer mode</span>
        <span className="mt-0.5 block text-[11.5px] leading-5 text-[var(--luma-text-muted)]">Show commands, file paths, code and raw data for each step in chats. When off, steps are described in plain words.</span>
      </span>
      <input type="checkbox" className="mt-0.5 shrink-0" checked={developer} onChange={(event) => setDeveloperMode(event.target.checked)} />
    </label>
  );
}

function SettingsNavButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={`
        mb-0.5 flex w-full items-center
        rounded-md px-2 py-1.5
        text-left text-[12px]
        transition-colors
        ${
          active
            ? `
              bg-[var(--luma-accent-soft)]
              text-[var(--luma-text)]
            `
            : `
              text-[var(--luma-text-muted)]
              hover:bg-[var(--luma-surface-hover)]
              hover:text-[var(--luma-text-secondary)]
            `
        }
      `}
    >
      {children}
    </button>
  );
}

function SettingsRow({
  title,
  description,
  value,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  value: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex items-center justify-between border-b border-[var(--luma-border)] py-3 last:border-none">
      <div className="min-w-0 pr-4">
        <div className="text-[13px] font-medium">{title}</div>
        <div className="mt-0.5 text-[12px] text-[var(--luma-text-muted)]">
          {description}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <span className="text-[12px] text-[var(--luma-text-secondary)]">
          {value}
        </span>

        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="text-[12px] font-medium text-[var(--luma-accent)] hover:underline"
          >
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}

function ThemeCard({
  theme,
  selected,
  onClick,
}: {
  theme: (typeof themes)[number];
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`
        text-left
        rounded-md
        p-2.5
        transition-colors
        ${
          selected
            ? `
              bg-[var(--luma-accent-soft)]
              ring-1 ring-[var(--luma-accent)]
            `
            : `
              hover:bg-[var(--luma-surface-hover)]
            `
        }
      `}
    >
      <div className="flex items-center gap-2">
        <span
          className="h-2 w-2 rounded-full shrink-0"
          style={{
            backgroundColor: theme.accent,
          }}
        />

        <span className="text-[12px] font-medium">{theme.name}</span>
      </div>

      <div className="mt-1 text-[12px] leading-4 text-[var(--luma-text-muted)]">
        {theme.description}
      </div>
    </button>
  );
}

function filterWorkspace(nodes: WorkspaceNode[], query: string): WorkspaceNode[] {
  const normalized = query.trim().toLowerCase();

  if (!normalized) {
    return nodes;
  }

  const next: WorkspaceNode[] = [];

  for (const node of nodes) {
    if (node.type === "file") {
      if (
        node.name.toLowerCase().includes(normalized) ||
        node.path.toLowerCase().includes(normalized)
      ) {
        next.push(node);
      }

      continue;
    }

    const children = filterWorkspace(node.children, query);

    if (children.length > 0 || node.name.toLowerCase().includes(normalized)) {
      next.push({
        ...node,
        children,
      });
    }
  }

  return next;
}

function formatChatTime(timestamp: number) {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return date.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}

function SidebarSection({
  title,
  section,
  actionLabel,
  onAction,
  children,
}: {
  title: string;
  section?: "projects" | "pinned" | "today" | "earlier";
  actionLabel?: string;
  onAction?: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className={`mb-3 ${section ? `luma-sidebar-section-${section}` : ""}`}>
      <div className="mb-1 flex h-6 items-center px-1">
        <span className="luma-kicker">{title}</span>

        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="
              ml-auto
              text-[12px]
              text-[var(--luma-text-muted)]
              hover:text-[var(--luma-text-secondary)]
            "
          >
            {actionLabel}
          </button>
        )}
      </div>

      {children}
    </section>
  );
}

function ChatRow({
  chat,
  active,
  projectName,
  onSelect,
  onTogglePin,
  onRename,
  onDelete,
}: {
  chat: Chat;
  active: boolean;
  projectName?: string;
  onSelect: () => void;
  onTogglePin: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={`
        luma-chat-row group relative mb-0.5 flex items-center
        rounded-md
        ${
          active
            ? "bg-[var(--luma-accent-soft)]"
            : "hover:bg-[var(--luma-surface-hover)]"
        }
      `}
      data-active={active}
    >
      <button
        type="button"
        onClick={onSelect}
        title={projectName ? `${chat.title} · ${projectName}` : chat.title}
        className="luma-chat-row-select min-w-0 flex-1 text-left"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {chat.pinned && (
            <span className="text-[var(--luma-accent)]">
              <PinIcon filled />
            </span>
          )}

          <span
            className={`
              truncate text-[12px]
              ${active ? "text-[var(--luma-text)]" : "text-[var(--luma-text-secondary)]"}
            `}
          >
            {chat.title}
          </span>
        </div>
        <span className="luma-chat-row-time">{formatChatTime(chat.updatedAt)}</span>
      </button>

      <div className={`luma-chat-row-actions absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-1 rounded-md pl-1 opacity-0 pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 transition-opacity ${active ? "bg-[var(--luma-accent-soft)]" : "bg-[var(--luma-surface-hover)]"}`}>
        <button
          type="button"
          onClick={onTogglePin}
          aria-label={chat.pinned ? 'Unpin chat' : 'Pin chat'}
          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--luma-text-muted)] hover:text-[var(--luma-text-secondary)] focus:text-[var(--luma-text-secondary)]"
        >
          <PinIcon filled={chat.pinned} />
        </button>
        <button
          type="button"
          onClick={onRename}
          aria-label={`Rename chat ${chat.title}`}
          className="px-1 text-[12px] text-[var(--luma-text-muted)] hover:text-[var(--luma-text-secondary)] focus:text-[var(--luma-text-secondary)]"
        >
          Rename
        </button>
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete chat ${chat.title}`}
          className="px-1 text-[12px] text-[var(--luma-text-muted)] hover:text-[var(--luma-danger)] focus:text-[var(--luma-danger)]"
        >
          Delete
        </button>
      </div>
    </div>
  );
}

function Sidebar({ mode, onOpenChat, onOpenTeammates, onProjectFolderChange, teammatesSidebar, sidebarBlur, sidebarVisible, onToggleSidebar, onSettings }: { mode: AppMode; onOpenChat: () => void; onOpenTeammates: () => void; onProjectFolderChange: (projectId: string, path: string) => Promise<void>; teammatesSidebar: React.ReactNode; sidebarBlur: boolean; sidebarVisible: boolean; onToggleSidebar: () => void; onSettings: (section: SettingsSection) => void }) {
  const profileName = useProfileStore((state) => state.name);
  const displayName = getProfileDisplayName(profileName);
  const chats = useWorkspaceStore((state) => state.chats);
  const syncHistory = useWorkspaceStore((state) => state.syncHistory);
  const projects = useWorkspaceStore((state) => state.projects);
  const activeChatId = useWorkspaceStore((state) => state.activeChatId);
  const activeProjectId = useWorkspaceStore((state) => state.activeProjectId);
  const startNewChat = useWorkspaceStore((state) => state.startNewChat);
  const selectChat = useWorkspaceStore((state) => state.selectChat);
  const togglePin = useWorkspaceStore((state) => state.togglePin);
  const renameChat = useWorkspaceStore((state) => state.renameChat);
  const deleteChat = useWorkspaceStore((state) => state.deleteChat);
  const createProject = useWorkspaceStore((state) => state.createProject);
  const selectProject = useWorkspaceStore((state) => state.selectProject);
  const renameProject = useWorkspaceStore((state) => state.renameProject);
  const deleteProject = useWorkspaceStore((state) => state.deleteProject);

  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [projectsOpen, setProjectsOpen] = useState(() => {
    try { return window.localStorage.getItem("luma.projects-section-open") !== "false"; }
    catch { return true; }
  });
  const [creatingProject, setCreatingProject] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [renaming, setRenaming] = useState<{ kind: "chat" | "project"; id: string; value: string } | null>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const profileMenuContentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { window.localStorage.setItem("luma.projects-section-open", String(projectsOpen)); } catch { /* Keep this for the current session. */ }
  }, [projectsOpen]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    profileMenuContentRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileMenuRef.current?.contains(event.target)) setProfileMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProfileMenuOpen(false);
        profileMenuRef.current?.querySelector<HTMLButtonElement>(".luma-sidebar-account")?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("pointerdown", onPointerDown); window.removeEventListener("keydown", onKeyDown); };
  }, [profileMenuOpen]);

  useEffect(() => {
    let mounted = true;
    const refreshHistory = async () => {
      try {
        const history = await window.luma.getHistory();
        if (mounted) syncHistory(history);
      } catch {
        // Keep the current sidebar usable while the core is starting or reconnecting.
      }
    };
    void refreshHistory();
    const timer = window.setInterval(() => void refreshHistory(), 4000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [syncHistory]);

  useEffect(() => {
    const focusHistorySearch = () => {
      setSearchOpen(true);
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    window.addEventListener("luma:focus-history-search", focusHistorySearch);
    return () => window.removeEventListener("luma:focus-history-search", focusHistorySearch);
  }, []);

  const projectById = useMemo(() => {
    const map = new Map<string, string>();

    for (const project of projects) {
      map.set(project.id, project.name);
    }

    return map;
  }, [projects]);

  const visibleChats = useMemo(() => {
    const normalized = query.trim().toLowerCase();

    return chats
      .filter((chat) => {
        if (activeProjectId && chat.projectId !== activeProjectId) {
          return false;
        }

        if (!normalized) {
          return true;
        }

        const projectName = chat.projectId
          ? projectById.get(chat.projectId) ?? ""
          : "";

        return (
          chat.title.toLowerCase().includes(normalized) ||
          projectName.toLowerCase().includes(normalized)
        );
      })
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }, [activeProjectId, chats, projectById, query]);

  const pinnedChats = visibleChats.filter((chat) => chat.pinned);
  const historyChats = visibleChats.filter((chat) => !chat.pinned);
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayChats = historyChats.filter((chat) => chat.updatedAt >= todayStart.getTime());
  const earlierChats = historyChats.filter((chat) => chat.updatedAt < todayStart.getTime());

  function submitProject() {
    const name = projectName.trim();

    if (!name) {
      setCreatingProject(false);
      setProjectName("");
      return;
    }

    createProject(name);
    setProjectName("");
    setCreatingProject(false);
    setProjectsOpen(true);
  }

  function handleRenameChat(chat: Chat) {
    setRenaming({ kind: "chat", id: chat.id, value: chat.title });
  }

  async function handleDeleteChat(chat: Chat) {
    if (!(await confirmAction(`Delete “${chat.title}”?`, { confirmLabel: "Delete", danger: true }))) {
      return;
    }

    // Deleting only the local entry would let the next history sync bring the
    // conversation back, so remove the saved archive in the core first. The
    // core refuses to delete its active chat; start a fresh one and retry.
    try {
      let result = await window.luma.runCommand("history_delete", chat.id);
      if (/active chat/i.test(result)) {
        await window.luma.clearSession();
        result = await window.luma.runCommand("history_delete", chat.id);
      }
      if (!/^Deleted chat|not found/i.test(result)) {
        await alertUser(result || "The conversation could not be deleted.");
        return;
      }
    } catch (error) {
      await alertUser(error instanceof Error ? error.message : String(error));
      return;
    }

    deleteChat(chat.id);
  }

  function handleRenameProject(projectId: string, currentName: string) {
    setRenaming({ kind: "project", id: projectId, value: currentName });
  }

  async function handleDeleteProject(projectId: string, currentName: string) {
    if (!(await confirmAction(`Delete project “${currentName}”? Chats stay in history.`, { confirmLabel: "Delete", danger: true }))) {
      return;
    }

    deleteProject(projectId);
  }

  async function handleChooseProjectFolder(project: (typeof projects)[number]) {
    try {
      const result = await window.luma.chooseProjectWorkspace();
      if (result.canceled || !result.path) return;
      await onProjectFolderChange(project.id, result.path);
    } catch (error) {
      await alertUser(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <aside
      className={`
        luma-sidebar flex w-full min-w-0 shrink-0 flex-col
        border-r border-[var(--luma-border)]
        ${sidebarBlur ? "luma-sidebar-glass" : "bg-[var(--luma-surface)]"}
      `}
      data-sidebar-blur={sidebarBlur}
      data-mode={mode === "teammates" ? "teammates" : "code"}
      role="navigation"
      aria-label={mode === "teammates" ? "Teammates and workspace navigation" : "Chat and project navigation"}
    >
      <div className="luma-sidebar-brand drag-region">
        <div className="no-drag"><LumaWordmark compact section={mode === "teammates" ? "teammates" : undefined} /></div>
        <button type="button" className="no-drag luma-sidebar-icon-button" onClick={onToggleSidebar} aria-label={sidebarVisible ? "Hide sidebar" : "Show sidebar"} title={`${sidebarVisible ? "Hide" : "Show"} sidebar (${window.luma.platform === "darwin" ? "⌘" : "Ctrl"}+B)`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M9.5 4.5v15" /></svg>
        </button>
      </div>
      <nav className="luma-primary-switcher no-drag" aria-label="Luma workspace" data-mode={mode === "teammates" ? "teammates" : "code"}>
        <span className="luma-primary-switcher-indicator" aria-hidden="true" />
        <button type="button" aria-current={mode !== "teammates" ? "page" : undefined} data-active={mode !== "teammates"} onClick={onOpenChat}>
          <svg className="luma-primary-switcher-code-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14" /></svg>
          Code
        </button>
        <button type="button" aria-current={mode === "teammates" ? "page" : undefined} data-active={mode === "teammates"} onClick={onOpenTeammates}>
          <span className="luma-primary-switcher-mascot" aria-hidden="true"><MascotAvatar seed="luma-teammates" mascot="sprout" size={18} /></span>
          Teammates
        </button>
      </nav>

      {mode !== "teammates" && <div className="luma-new-chat px-4 pb-6">
        <button
          type="button"
          onClick={() => {
            startNewChat();
            onOpenChat();
          }}
          className="
            flex h-10 w-full items-center justify-center gap-2
            rounded-lg border border-[var(--luma-border-strong)]
            bg-[var(--luma-surface-raised)] px-4
            text-[13px] font-medium text-[var(--luma-text)]
            shadow-sm transition-colors
            hover:border-[var(--luma-accent)] hover:bg-[var(--luma-surface-hover)]
          "
        >
          <span className="text-[var(--luma-accent)]"><PlusIcon /></span>
          New session
          <span className="ml-auto text-[12px] font-normal text-[var(--luma-text-muted)]">{window.luma.platform === "darwin" ? "⌘ N" : "Ctrl N"}</span>
        </button>
        <button type="button" onClick={() => setSearchOpen((value) => !value)} aria-pressed={searchOpen} className="luma-sidebar-search">
          <SearchIcon /> <span>Search</span>
        </button>
      </div>}

      {mode !== "teammates" && searchOpen && (
        <div className="luma-sidebar-search-field px-2.5 pb-2">
          <input
            ref={searchInputRef}
            aria-label="Search chats"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search chats"
            className="luma-input h-8 w-full"
            autoFocus
          />
        </div>
      )}

      {mode !== "teammates" && <div className="luma-sidebar-projects px-1.5">
        <SidebarSection
          title="Projects"
          section="projects"
          actionLabel="New"
          onAction={() => {
            setCreatingProject(true);
            setProjectsOpen(true);
          }}
        >
          <button
            type="button"
            aria-expanded={projectsOpen}
            onClick={() => setProjectsOpen((value) => !value)}
            className="
              mb-0.5 flex h-7 w-full items-center gap-1
              rounded-md px-1
              text-left text-[12px]
              text-[var(--luma-text-secondary)]
              hover:bg-[var(--luma-surface-hover)]
            "
          >
            <ChevronIcon open={projectsOpen} />
            <FolderIcon />
            <span className="truncate">
              {activeProjectId
                ? projectById.get(activeProjectId) ?? "Projects"
                : "All chats"}
            </span>
          </button>

          {projectsOpen && (
            <div id="luma-project-list" className="mb-1">
              <button
                type="button"
                aria-pressed={activeProjectId === null}
                onClick={() => selectProject(null)}
                className={`
                  mb-0.5 flex h-7 w-full items-center
                  rounded-md px-2
                  text-left text-[12px]
                  ${
                    activeProjectId === null
                      ? "bg-[var(--luma-accent-soft)] text-[var(--luma-text)]"
                      : "text-[var(--luma-text-secondary)] hover:bg-[var(--luma-surface-hover)]"
                  }
                `}
              >
                All chats
              </button>

              {projects.map((project) => (
                <div
                  key={project.id}
                  className={`
                    group mb-0.5 flex items-center
                    rounded-md
                    ${
                      activeProjectId === project.id
                        ? "bg-[var(--luma-accent-soft)]"
                        : "hover:bg-[var(--luma-surface-hover)]"
                    }
                  `}
                >
                  <button
                    type="button"
                    aria-pressed={activeProjectId === project.id}
                    onClick={() => selectProject(project.id)}
                    title={project.workspacePath ?? "Choose a folder for this Project"}
                    className={`
                      min-w-0 flex-1 truncate
                      px-2 py-1.5
                      text-left text-[12px]
                      ${
                        activeProjectId === project.id
                          ? "text-[var(--luma-text)]"
                          : "text-[var(--luma-text-secondary)]"
                      }
                    `}
                  >
                    <span className="truncate">{project.name}</span>
                    <span className="ml-2 shrink-0 text-[11.5px] text-[var(--luma-text-muted)]" aria-label={project.workspacePath ? "Folder assigned" : "Folder not assigned"}>
                      {project.workspacePath ? "Folder" : "Set folder"}
                    </span>
                  </button>

                  <div className="mr-1 flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => void handleChooseProjectFolder(project)}
                      aria-label={`Choose folder for ${project.name}`}
                      title={project.workspacePath ?? "Choose Project folder"}
                      className="px-1 text-[12px] text-[var(--luma-text-muted)] hover:text-[var(--luma-accent)] focus:text-[var(--luma-accent)]"
                    >
                      <FolderIcon />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRenameProject(project.id, project.name)}
                      aria-label={`Rename project ${project.name}`}
                      title={`Rename ${project.name}`}
                      className="px-1 text-[12px] text-[var(--luma-text-muted)] hover:text-[var(--luma-text-secondary)] focus:text-[var(--luma-text-secondary)]"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16z" /></svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProject(project.id, project.name)}
                      aria-label={`Delete project ${project.name}`}
                      title={`Delete ${project.name}`}
                      className="px-1 text-[12px] text-[var(--luma-text-muted)] hover:text-[var(--luma-danger)] focus:text-[var(--luma-danger)]"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 14h10l1-14M9 7V4h6v3" /></svg>
                    </button>
                  </div>
                </div>
              ))}

              {creatingProject && (
                <input
                  value={projectName}
                  onChange={(event) => setProjectName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      submitProject();
                    }

                    if (event.key === "Escape") {
                      setCreatingProject(false);
                      setProjectName("");
                    }
                  }}
                  onBlur={submitProject}
                  placeholder="Project name"
                  className="luma-input mt-1 h-8 w-full"
                  autoFocus
                />
              )}

              {!creatingProject && projects.length === 0 && (
                <div className="px-2 py-1 text-[12px] text-[var(--luma-text-muted)]">
                  No projects yet.
                </div>
              )}
            </div>
          )}
        </SidebarSection>
      </div>}

      {mode === "teammates" ? (
        <div className="min-h-0 flex-1 overflow-auto px-2.5 py-3">{teammatesSidebar}</div>
      ) : <>
      <div className="luma-sidebar-history-list min-h-0 flex-1 overflow-auto px-1.5 pb-2">


        {pinnedChats.length > 0 && (
          <SidebarSection title="Pinned" section="pinned">
            {pinnedChats.map((chat) => (
              <ChatRow
                key={chat.id}
                chat={chat}
                active={chat.id === activeChatId}
                projectName={
                  chat.projectId ? projectById.get(chat.projectId) : undefined
                }
                onSelect={() => {
                  selectChat(chat.id);
                  onOpenChat();
                }}
                onTogglePin={() => togglePin(chat.id)}
                onRename={() => handleRenameChat(chat)}
                onDelete={() => void handleDeleteChat(chat)}
              />
            ))}
          </SidebarSection>
        )}

        {(todayChats.length > 0 || !query.trim() || visibleChats.length === 0) && <SidebarSection title="Today" section="today">
          {todayChats.length === 0 ? (
            <div className="px-2 py-1 text-[12px] text-[var(--luma-text-muted)]">
              {query.trim()
                ? "No matching chats."
                : "Start a chat to see it here."}
            </div>
          ) : (
            todayChats.map((chat) => (
              <ChatRow
                key={chat.id}
                chat={chat}
                active={chat.id === activeChatId}
                projectName={
                  chat.projectId ? projectById.get(chat.projectId) : undefined
                }
                onSelect={() => {
                  selectChat(chat.id);
                  onOpenChat();
                }}
                onTogglePin={() => togglePin(chat.id)}
                onRename={() => handleRenameChat(chat)}
                onDelete={() => void handleDeleteChat(chat)}
              />
            ))
          )}
        </SidebarSection>}
        {earlierChats.length > 0 && <SidebarSection title="Earlier" section="earlier">
          {earlierChats.map((chat) => <ChatRow
            key={chat.id}
            chat={chat}
            active={chat.id === activeChatId}
            projectName={chat.projectId ? projectById.get(chat.projectId) : undefined}
            onSelect={() => { selectChat(chat.id); onOpenChat(); }}
            onTogglePin={() => togglePin(chat.id)}
            onRename={() => handleRenameChat(chat)}
            onDelete={() => void handleDeleteChat(chat)}
          />)}
        </SidebarSection>}
      </div>
      </>}
      {renaming && <RenameDialog
        title={renaming.kind === "chat" ? "Rename chat" : "Rename project"}
        label={renaming.kind === "chat" ? "Chat title" : "Project name"}
        initialValue={renaming.value}
        onClose={() => setRenaming(null)}
        onSubmit={(value) => {
          if (renaming.kind === "chat") renameChat(renaming.id, value);
          else renameProject(renaming.id, value);
          setRenaming(null);
        }}
      />}
      <footer className="luma-sidebar-footer no-drag">
        <div className="luma-profile-menu-anchor" ref={profileMenuRef}>
          <button type="button" className="luma-sidebar-account" aria-haspopup="menu" aria-expanded={profileMenuOpen} onClick={() => setProfileMenuOpen((open) => !open)}>
            <span className="luma-sidebar-account-avatar">{displayName.slice(0, 1).toLocaleUpperCase()}</span>
            <span className="min-w-0 flex-1 text-left"><strong>{displayName}</strong></span>
          </button>
          {profileMenuOpen && <div ref={profileMenuContentRef} className="luma-profile-menu" role="menu" aria-label="User menu" onKeyDown={(event) => {
            if (event.key === "Tab") { setProfileMenuOpen(false); return; }
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            const direction = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            const target = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + direction + items.length) % items.length;
            if (items.length && (direction || event.key === "Home" || event.key === "End")) {
              event.preventDefault();
              items[target]?.focus();
            }
          }}>
            <div className="luma-profile-menu-heading"><strong>{displayName}</strong><span>Personal preferences</span></div>
            {([ ["appearance", "Appearance"], ["general", "General"], ["providers", "Providers"], ["behavior", "Behavior"], ["gateway", "Gateway"], ["voice", "Voice"], ["extensions", "Extensions"] ] as const).map(([section, label]) => <button key={section} type="button" role="menuitem" onClick={() => { setProfileMenuOpen(false); onSettings(section); }}><span>{label}</span>{section === "appearance" ? <span className="luma-profile-menu-shortcut">{modifierLabel()},</span> : null}</button>)}
          </div>}
        </div>
        <button type="button" className="luma-sidebar-settings" aria-label="Settings" title="Settings" onClick={() => onSettings("general")}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
        </button>
      </footer>
    </aside>
  );
}

function WorkspaceTree({
  nodes,
  selectedFile,
  onFileSelect,
  depth = 0,
  expandAll = false,
}: {
  nodes: WorkspaceNode[];
  selectedFile: string | null;
  onFileSelect: (path: string) => void;
  depth?: number;
  expandAll?: boolean;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.type === "folder") {
          return (
            <FolderRow
              key={`${depth}-${node.name}`}
              node={node}
              selectedFile={selectedFile}
              onFileSelect={onFileSelect}
              depth={depth}
              expandAll={expandAll}
            />
          );
        }

        return (
          <button
            key={node.path}
            type="button"
            onClick={() => onFileSelect(node.path)}
            className={`
              flex h-7 w-full items-center gap-1.5
              rounded-md pr-2
              text-left text-[12px]
              ${
                selectedFile === node.path
                  ? `
                    bg-[var(--luma-accent-soft)]
                    text-[var(--luma-text)]
                  `
                  : `
                    text-[var(--luma-text-secondary)]
                    hover:bg-[var(--luma-surface-hover)]
                  `
              }
            `}
            style={{
              paddingLeft: 8 + depth * 14,
            }}
          >
            <FileIcon />

            <span className="truncate">{node.name}</span>
          </button>
        );
      })}
    </>
  );
}

function FolderRow({
  node,
  selectedFile,
  onFileSelect,
  depth,
  expandAll,
}: {
  node: Extract<WorkspaceNode, { type: "folder" }>;
  selectedFile: string | null;
  onFileSelect: (path: string) => void;
  depth: number;
  expandAll: boolean;
}) {
  const [open, setOpen] = useState(depth < 1);
  const expanded = open || expandAll;

  return (
    <>
      <button
        type="button"
        aria-expanded={expanded}
        disabled={expandAll}
        onClick={() => setOpen((value) => !value)}
        className="
          flex h-7 w-full items-center gap-1
          rounded-md pr-2
          text-left text-[12px]
          text-[var(--luma-text-secondary)]
          hover:bg-[var(--luma-surface-hover)]
        "
        style={{
          paddingLeft: 6 + depth * 14,
        }}
      >
        <ChevronIcon open={expanded} />

        <FolderIcon />

        <span className="truncate">{node.name}</span>
      </button>

      {expanded && (
        <WorkspaceTree
          nodes={node.children}
          selectedFile={selectedFile}
          onFileSelect={onFileSelect}
          depth={depth + 1}
          expandAll={expandAll}
        />
      )}
    </>
  );
}

function EmptyAgentState({ onPrompt }: { onPrompt: (prompt: string) => void }) {
  return (
    <div className="luma-agent-empty-scene pointer-events-none absolute inset-0 flex items-center justify-center">
      <div className="luma-agent-empty pointer-events-auto relative z-10 max-w-[560px] px-6">
        <div
          className="
            luma-agent-empty-mark mx-auto mb-5
            flex h-11 w-11 items-center justify-center
            rounded-lg
            bg-transparent
            text-[var(--luma-accent)]
            shadow-none
          "
        >
          <LumaMark />
        </div>

        <h1 className="luma-agent-empty-title">
          What are we working on?
        </h1>

        <p className="mt-3 max-w-[390px] text-[13px] leading-6 text-[var(--luma-text-muted)]">
          Ask about this codebase, trace a problem, or describe the change you want to make.
        </p>

        <div className="luma-agent-prompts mt-7 flex flex-wrap gap-2">
          {[
            { label: "Understand this codebase", prompt: "Give me a high-level overview of this codebase and its architecture." },
            { label: "Find a bug", prompt: "Inspect this project for likely bugs and explain the most important findings." },
            { label: "Build a feature", prompt: "Help me plan and implement a feature in this project." },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => onPrompt(item.prompt)}
              className="
                rounded-md border border-[var(--luma-border-strong)]
                bg-[var(--luma-surface)] px-3 py-2
                text-[12px] text-[var(--luma-text-secondary)]
                transition-colors hover:border-[var(--luma-accent)]
                hover:bg-[var(--luma-accent-soft)] hover:text-[var(--luma-text)]
              "
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function AgentMessageView({
  role,
  content,
  detailsExpanded = false,
  onAction,
}: {
  role: "user" | "assistant" | "error";
  content: string;
  detailsExpanded?: boolean;
  onAction?: (prompt: string) => void;
}) {
  if (role === "error") return <ErrorNotice key={String(detailsExpanded)} error={content} detailsOpen={detailsExpanded} />;
  if (role === "user") {
    return (
      <div className="luma-message-row is-user">
        <div className="luma-bubble is-me whitespace-pre-wrap">{content}</div>
      </div>
    );
  }
  return (
    <div className="luma-message-row is-assistant">
      <div className="luma-message-mark flex items-center justify-center" aria-hidden="true">
        <LumaMark />
      </div>
      <div className="luma-message-content luma-message-bubbles">
        {/* Code replies stream in as they're written, so bubbles show at once. */}
        <ReplyBubbles id="" content={content} animate={false} render={(chunk) => <RichResponse content={chunk} onAction={onAction} />} />
      </div>
    </div>
  );
}

function ToolActivity({
  tools,
  errorCount,
  expanded,
  onToggle,
}: {
  tools: AgentTool[];
  errorCount: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (tools.length === 0 && errorCount === 0) {
    return null;
  }

  const uniqueEditedFiles = editedToolFiles(tools);

  return (
    <section className="luma-tool-group">
      <button type="button" aria-expanded={expanded} onClick={onToggle} className="luma-tool-group-trigger">
        <svg className="luma-tool-chevron" data-expanded={expanded} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
        <span>{toolActivitySummary(tools)}{errorCount > 0 ? ` · ${errorCount} failed` : ""}</span>
        <span className="luma-tool-group-count">{tools.length} {tools.length === 1 ? "step" : "steps"}</span>
      </button>
      {expanded && <div className="luma-tool-group-content">
        {uniqueEditedFiles.length > 0 && <EditedFilesList tools={tools} />}
        <ToolCallList tools={tools} label="Code tool activity" />
      </div>}
    </section>
  );
}

function ThinkingIndicator() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Luma is thinking"
      className="flex items-center gap-2"
    >
      <div className="luma-thinking-mark"
      >
        <LumaMark />
      </div>

      <div className="flex items-center gap-1">
        <span className="h-1 w-1 animate-pulse rounded-full bg-[var(--luma-text-muted)]" />
        <span className="h-1 w-1 animate-pulse rounded-full bg-[var(--luma-text-muted)] [animation-delay:120ms]" />
        <span className="h-1 w-1 animate-pulse rounded-full bg-[var(--luma-text-muted)] [animation-delay:240ms]" />
      </div>
    </div>
  );
}

function ConfirmationCard({
  confirmation,
  onConfirm,
}: {
  confirmation: {
    name: string;
    input: string;
  };
  onConfirm: (allowed: boolean) => void;
}) {
  return (
    <div
      className="
        rounded-lg
        border border-[var(--luma-border-strong)]
        bg-[var(--luma-surface-raised)]
        p-3
      "
    >
      <div className="text-[13px] font-medium">Luma needs confirmation</div>

      <div className="mt-1 text-[12px] text-[var(--luma-text-muted)]">
        {confirmation.name}
      </div>

      {confirmation.input && (
        <pre
          className="
            mt-2 max-h-28 overflow-auto
            rounded-md
            bg-[var(--luma-bg)]
            p-2
            font-mono text-[12px]
            leading-4
            text-[var(--luma-text-secondary)]
          "
        >
          {confirmation.input}
        </pre>
      )}

      <div className="mt-2 flex gap-1.5">
        <button
          type="button"
          onClick={() => onConfirm(true)}
          className="luma-inspector-action is-primary"
        >
          Allow
        </button>

        <button
          type="button"
          onClick={() => onConfirm(false)}
          className="luma-inspector-action"
        >
          Deny
        </button>
      </div>
    </div>
  );
}

function TaskQuestionCard({ task, name, busy, onAnswer }: { task: TaskRecord; name: string; busy: boolean; onAnswer: (taskId: string, questionId: string, answer: string) => Promise<void> }) {
  if (task.status !== "waiting_for_input" || !task.checkpoint || typeof task.checkpoint !== "object") return null;
  const question = task.checkpoint as { question_id?: unknown; prompt?: unknown; choices?: unknown };
  if (typeof question.question_id !== "string" || typeof question.prompt !== "string" || !Array.isArray(question.choices) || !question.choices.every((choice) => typeof choice === "string")) return null;
  const questionId = question.question_id;
  return <div className="mt-3"><QuestionPrompt key={questionId} title={`${name} needs your input`} prompt={question.prompt} choices={question.choices as string[]} busy={busy} onAnswer={(answer) => void onAnswer(task.id, questionId, answer)} /></div>;
}

function ErrorMessage({ error }: { error: string }) {
  return <ErrorNotice error={error} />;
}

/** Enter sends (Shift+Enter for a newline), or ⌘/Ctrl+Enter sends when "Send with Enter" is off. */
function isSendKey(event: React.KeyboardEvent, sendWithEnter: boolean) {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return false;
  if (sendWithEnter) return !event.shiftKey;
  return window.luma.platform === "darwin" ? event.metaKey : event.ctrlKey;
}

function sendHint(sendWithEnter: boolean) {
  return sendWithEnter ? "↵ to send" : `${window.luma.platform === "darwin" ? "⌘" : "Ctrl+"}↵ to send`;
}

function resizePrompt(textarea: HTMLTextAreaElement | null, minHeight: number, maxHeight: number) {
  if (!textarea) return;
  textarea.style.height = `${minHeight}px`;
  const height = Math.min(textarea.scrollHeight, maxHeight);
  textarea.style.height = `${height}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
}

type PromptToken = { text: string; kind?: "command" | "mention" };

/** Splits a prompt into plain text, a leading /command, and @mentions so the bar can colour them. */
function tokenizePrompt(value: string, mentions: string[]): PromptToken[] {
  const tokens: PromptToken[] = [];
  let start = 0;
  const lead = value.match(/^\/[^\s]*/);
  if (lead) { tokens.push({ text: lead[0], kind: "command" }); start = lead[0].length; }
  const tail = value.slice(start);
  const names = mentions.filter(Boolean).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(^|\\s)(@(?:${[...names, "[^\\s@,.;:!?]+"].join("|")}))(?=$|[\\s,.;:!?])`, "gi");
  let last = 0;
  for (let match = pattern.exec(tail); match; match = pattern.exec(tail)) {
    const index = match.index + match[1].length;
    if (index > last) tokens.push({ text: tail.slice(last, index) });
    tokens.push({ text: match[2], kind: "mention" });
    last = index + match[2].length;
  }
  if (last < tail.length) tokens.push({ text: tail.slice(last) });
  return tokens;
}

const PROMPT_MIRRORED_STYLES = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "wordSpacing", "textAlign", "textIndent", "tabSize", "paddingTop", "paddingBottom", "paddingLeft"] as const;

function PromptInput({ inputRef, value, onChange, onKeyDown, placeholder, ariaLabel = "Message Luma", disabled = false, maxHeight = 112, mentions = [] }: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  placeholder: string;
  ariaLabel?: string;
  disabled?: boolean;
  maxHeight?: number;
  /** Teammate names, so an @mention that contains spaces is coloured as one piece. */
  mentions?: string[];
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const mentionKey = mentions.join("\u0000");
  const tokens = useMemo(() => tokenizePrompt(value, mentionKey ? mentionKey.split("\u0000") : []), [value, mentionKey]);

  // The coloured text is drawn by a layer behind the (transparent) textarea, so it
  // has to match the textarea's box and type exactly, whichever layout it sits in.
  const syncOverlay = useCallback(() => {
    const textarea = inputRef.current;
    const overlay = overlayRef.current;
    if (!textarea || !overlay) return;
    const computed = getComputedStyle(textarea);
    for (const property of PROMPT_MIRRORED_STYLES) overlay.style[property] = computed[property];
    const scrollbar = textarea.offsetWidth - textarea.clientWidth;
    overlay.style.paddingRight = `${(parseFloat(computed.paddingRight) || 0) + Math.max(0, scrollbar)}px`;
    overlay.style.left = `${textarea.offsetLeft}px`;
    overlay.style.top = `${textarea.offsetTop}px`;
    overlay.style.width = `${textarea.offsetWidth}px`;
    overlay.style.height = `${textarea.offsetHeight}px`;
    overlay.scrollTop = textarea.scrollTop;
  }, [inputRef]);

  useEffect(() => resizePrompt(inputRef.current, 24, maxHeight), [inputRef, maxHeight, value]);
  useLayoutEffect(() => { syncOverlay(); });
  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    const observer = new ResizeObserver(syncOverlay);
    observer.observe(textarea);
    window.addEventListener("resize", syncOverlay);
    return () => { observer.disconnect(); window.removeEventListener("resize", syncOverlay); };
  }, [inputRef, syncOverlay]);

  return <>
    <div ref={overlayRef} className={`luma-prompt-highlight${disabled ? " is-disabled" : ""}`} aria-hidden="true">
      {tokens.map((token, index) => token.kind ? <span key={index} className={`is-${token.kind}`}>{token.text}</span> : token.text)}{"\u200b"}
    </div>
    <textarea
      ref={inputRef}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      onScroll={syncOverlay}
      placeholder={placeholder}
      aria-label={ariaLabel}
      disabled={disabled}
      rows={1}
      className="luma-prompt-input has-highlight"
    />
  </>;
}

function ComposerQuickSettings({ sendWithEnter, onSendWithEnterChange, autoScrollToLatest, onAutoScrollToLatestChange, showToolActivity, onShowToolActivityChange, onOpenSettings, showCodeOptions = true }: {
  sendWithEnter: boolean;
  onSendWithEnterChange: (value: boolean) => void;
  autoScrollToLatest: boolean;
  onAutoScrollToLatestChange: (value: boolean) => void;
  showToolActivity: boolean;
  onShowToolActivityChange: (value: boolean) => void;
  onOpenSettings: () => void;
  showCodeOptions?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", key); };
  }, [open]);
  return <div className="luma-composer-quick-settings" ref={menuRef}>
    <button ref={triggerRef} type="button" aria-label="Prompt settings" title="Quick settings" aria-expanded={open} onKeyDown={(event) => {
      if (["ArrowDown", "Enter", " "].includes(event.key)) { event.preventDefault(); setOpen(true); }
    }} onClick={() => setOpen((value) => !value)}>···</button>
    {open && <div autoFocus tabIndex={-1} className="luma-composer-quick-menu" role="group" aria-label="Prompt settings" onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); triggerRef.current?.focus(); }
    }}>
      <label><input type="checkbox" checked={sendWithEnter} onChange={(event) => onSendWithEnterChange(event.target.checked)} /> Enter to send</label>
      {showCodeOptions && <>
        <label><input type="checkbox" checked={autoScrollToLatest} onChange={(event) => onAutoScrollToLatestChange(event.target.checked)} /> Auto-scroll to latest</label>
        <label><input type="checkbox" checked={showToolActivity} onChange={(event) => onShowToolActivityChange(event.target.checked)} /> Show tool activity</label>
      </>}
      <button type="button" onClick={() => { setOpen(false); onOpenSettings(); }}>Open settings…</button>
    </div>}
  </div>;
}

function Composer({
  thinking,
  preparing,
  onSend,
  onCommand,
  autoMode,
  onNewChat,
  onQuit,
  onCancel,
  value,
  onChange,
  onChangeModel,
  sendWithEnter,
  onSendWithEnterChange,
  autoScrollToLatest,
  onAutoScrollToLatestChange,
  showToolActivity,
  onShowToolActivityChange,
  onOpenSettings,
  commands,
  argumentContext,
}: {
  thinking: boolean;
  preparing: boolean;
  onSend: (text: string) => void;
  onCommand: (text: string) => void;
  onNewChat: () => void;
  onQuit: () => void;
  onCancel: () => void;
  /** Safe shell commands run without asking. */
  autoMode: boolean;
  value: string;
  onChange: (value: string) => void;
  onChangeModel: (scope: "global" | "session") => void;
  sendWithEnter: boolean;
  onSendWithEnterChange: (value: boolean) => void;
  autoScrollToLatest: boolean;
  onAutoScrollToLatestChange: (value: boolean) => void;
  showToolActivity: boolean;
  onShowToolActivityChange: (value: boolean) => void;
  onOpenSettings: () => void;
  commands: CommandDescriptor[];
  /** What the arguments of slash commands can be completed with. */
  argumentContext: ArgumentContext;
}) {
  const [selectedCommand, setSelectedCommand] = useState(0);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState("");
  const [attaching, setAttaching] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const voice = useVoiceConversation();
  const openVoiceSettings = () => window.dispatchEvent(new Event("luma:open-voice-settings"));
  const hasContent = value.trim().length > 0 || attachments.length > 0;
  // The word being typed after a command's name, when that command takes one.
  const argument = useMemo(
    () => (suggestionsDismissed ? null : completeArguments(value, argumentContext)),
    [argumentContext, suggestionsDismissed, value],
  );
  const matches = useMemo(() => {
    if (argument) return argument.suggestions.map((item) => ({ command: item.value, description: item.note ?? "" }));
    if (suggestionsDismissed || !value.startsWith("/")) return [];
    const query = value.toLowerCase();
    const source = commands.length ? commands : SLASH_COMMANDS;
    return source.filter((item) => item.command.startsWith(query));
  }, [argument, commands, suggestionsDismissed, value]);

  useEffect(() => setSelectedCommand(0), [value]);
  function chooseCommand(command: string) {
    if (argument) {
      const head = value.slice(0, argument.start) + command;
      // Another argument can follow, so leave room for it.
      onChange(completeArguments(`${head} `, argumentContext) ? `${head} ` : head);
      return;
    }
    onChange(`${command} `);
  }

  function submit() {
    const text = value.trim() || (attachments.length ? "Please inspect the attached files." : "");

    if (!text) {
      return;
    }

    const modelCommand = text.match(/^\/model(?:\s+(session))?$/i);
    const localNewChat = /^\/(?:new|clear)$/i.test(text);
    const localQuit = /^\/(?:quit|exit)$/i.test(text);
    if (attachments.length === 0 && modelCommand) {
      onChangeModel(modelCommand[1] ? "session" : "global");
    } else if (attachments.length === 0 && localNewChat) {
      onNewChat();
    } else if (attachments.length === 0 && localQuit) {
      onQuit();
    } else if (attachments.length === 0 && text.startsWith("/")) {
      onCommand(text);
    } else {
      onSend(formatChatPrompt(text, attachments));
    }
    setAttachments([]);
    setAttachmentError("");
    onChange("");
  }

  async function attachFiles() {
    setAttaching(true);
    setAttachmentError("");
    try {
      const selected = await window.luma.chooseChatAttachments();
      const next = [...attachments, ...selected];
      const totalBytes = next.reduce((total, item) => total + new TextEncoder().encode(item.content).byteLength, 0);
      if (next.length > 8 || totalBytes > 4 * 1024 * 1024) {
        throw new Error("A chat can include up to 8 text files and 4 MiB of content.");
      }
      setAttachments(next);
    } catch (reason) {
      setAttachmentError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAttaching(false);
    }
  }

  return (
    <div className="luma-composer-shell relative border-t border-[var(--luma-border)] bg-[var(--luma-surface)] px-4 pb-4 pt-3">
      {attachments.length > 0 && <div className="mx-auto mb-2 flex max-w-[860px] flex-wrap gap-1.5">
        {attachments.map((attachment, index) => <span key={`${attachment.name}-${index}`} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-[var(--luma-border)] px-2 py-1 text-[11.5px] text-[var(--luma-text-secondary)]"><span className="max-w-56 truncate">{attachment.name}</span><button type="button" aria-label={`Remove ${attachment.name}`} onClick={() => setAttachments((items) => items.filter((_, itemIndex) => itemIndex !== index))} className="text-[var(--luma-text-muted)] hover:text-[var(--luma-text)]">×</button></span>)}
      </div>}
      {attachmentError && <div className="mx-auto mb-2 max-w-[860px]"><ErrorNotice error={attachmentError} variant="inline" /></div>}
      <VoiceStrip voice={voice} onOpenVoiceSettings={openVoiceSettings} />
      <div
        className="luma-composer relative
          mx-auto flex max-w-[860px]
          items-end gap-2
          rounded-lg
          border border-[var(--luma-border-strong)]
          bg-[var(--luma-surface-raised)]
          px-2.5 py-1.5
          shadow-sm transition-colors
          focus-within:border-[var(--luma-accent)]
        "
      >
        {!thinking && <SuggestionMenu items={matches.map((item) => ({ id: item.command, label: item.command, detail: item.description }))} activeIndex={selectedCommand} onActiveChange={setSelectedCommand} onPick={(item) => chooseCommand(item.label)} ariaLabel="Slash commands" typed={argument ? value.slice(argument.start) : value} idPrefix="code-command" />}
        <PromptInput
          inputRef={promptRef}
          value={value}
          onChange={(nextValue) => { setSuggestionsDismissed(false); onChange(nextValue); }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && matches.length > 0) {
              event.preventDefault();
              setSuggestionsDismissed(true);
              return;
            }
            if (matches.length > 0 && ["ArrowDown", "ArrowRight"].includes(event.key)) {
              event.preventDefault();
              setSelectedCommand((current) => (current + 1) % matches.length);
              return;
            }
            if (matches.length > 0 && ["ArrowUp", "ArrowLeft"].includes(event.key)) {
              event.preventDefault();
              setSelectedCommand((current) => (current - 1 + matches.length) % matches.length);
              return;
            }
            if (matches.length > 0 && event.key === "Tab") {
              event.preventDefault();
              chooseCommand(matches[selectedCommand].command);
              return;
            }
            if (isSendKey(event, sendWithEnter)) {
              event.preventDefault();
              if (matches.length > 0) {
                const selected = matches[selectedCommand].command;
                // A half-typed argument is completed; a whole one is sent.
                const typed = argument ? value.slice(argument.start) : value.trim();
                if (argument ? selected.toLowerCase() !== typed.toLowerCase() : selected !== typed) {
                  chooseCommand(selected);
                  return;
                }
              }
              submit();
            }
          }}
          placeholder={preparing ? "Preparing a new conversation…" : thinking ? "Luma is working..." : "Ask Luma anything..."}
          disabled={thinking || preparing}
          maxHeight={112}
        />
        <div className="luma-composer-actions">
          <button type="button" onClick={() => void attachFiles()} disabled={thinking || preparing || attaching} aria-label="Attach files" title="Attach text files" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--luma-text-secondary)] hover:bg-[var(--luma-surface-hover)] hover:text-[var(--luma-text)] disabled:opacity-40"><PlusIcon /></button>
          <TeammateModelDropdown scope="global" onChanged={(config) => { if (config) window.dispatchEvent(new CustomEvent<SetupConfig>("luma:setup-config-changed", { detail: config })); }} onOpenAdvanced={(scope) => onChangeModel(scope)} />
          <ComposerQuickSettings sendWithEnter={sendWithEnter} onSendWithEnterChange={onSendWithEnterChange} autoScrollToLatest={autoScrollToLatest} onAutoScrollToLatestChange={onAutoScrollToLatestChange} showToolActivity={showToolActivity} onShowToolActivityChange={onShowToolActivityChange} onOpenSettings={onOpenSettings} />
          <button type="button" className="luma-auto-mode" aria-pressed={autoMode} disabled={preparing} onClick={() => onCommand(autoMode ? "/auto off" : "/auto on")} title={autoMode ? "Auto mode is on: shell commands judged safe run without asking. Click to turn off." : "Auto mode is off: Luma asks before running shell commands. Click to let safe ones run."}>Auto</button>
          <span className="luma-composer-shortcut">{sendHint(sendWithEnter)}</span>
          {thinking ? (
          <button
            type="button"
            onClick={onCancel}
            className="
              flex h-8 w-8 shrink-0
              items-center justify-center
              rounded-md
              bg-[var(--luma-surface-hover)]
              text-[var(--luma-text-secondary)]
              hover:text-[var(--luma-text)]
            "
            aria-label="Stop"
          >
            <StopIcon />
          </button>
        ) : hasContent ? (
          <button
            type="button"
            onClick={submit}
            disabled={preparing}
            className="
              flex h-8 w-8 shrink-0
              items-center justify-center
              rounded-md
              bg-[var(--luma-accent)]
              text-[var(--luma-on-accent)]
              disabled:cursor-default
              disabled:opacity-30
            "
            aria-label="Send"
          >
            <SendIcon />
          </button>
        ) : voice.active ? (
          <button
            type="button"
            onClick={() => void voice.stop()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[var(--luma-accent)] text-[var(--luma-on-accent)]"
            aria-label="End voice mode"
            title="End voice mode"
          >
            <StopIcon />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void voice.start()}
            disabled={preparing || voice.starting}
            className="
              flex h-8 w-8 shrink-0
              items-center justify-center
              rounded-md
              bg-[var(--luma-accent)]
              text-[var(--luma-on-accent)]
              disabled:cursor-default
              disabled:opacity-30
            "
            aria-label="Voice mode"
            title="Voice mode"
          >
            <VoiceIcon />
          </button>
          )}
        </div>
      </div>

    </div>
  );
}

function AgentView({ onChangeModel, sendWithEnter, onSendWithEnterChange, autoScrollToLatest, onAutoScrollToLatestChange, showToolActivity, onShowToolActivityChange, onOpenSettings, workspacePath, onToggleInspector, inspectorVisible, onOpenEditor, handoffPrompt, onHandoffConsumed, titlebarStatus, onTitlebarStatusSettled, commands }: { onChangeModel: (scope: "global" | "session") => void; sendWithEnter: boolean; onSendWithEnterChange: (value: boolean) => void; autoScrollToLatest: boolean; onAutoScrollToLatestChange: (value: boolean) => void; showToolActivity: boolean; onShowToolActivityChange: (value: boolean) => void; onOpenSettings: () => void; workspacePath: string; onToggleInspector: () => void; inspectorVisible: boolean; onOpenEditor: () => void; handoffPrompt: string; onHandoffConsumed: () => void; titlebarStatus: TitlebarStatus | null; onTitlebarStatusSettled: () => void; commands: CommandDescriptor[] }) {
  const [draft, setDraft] = useState("");
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [toolGroupExpansion, setToolGroupExpansion] = useState<Record<string, boolean>>({});
  const [branch, setBranch] = useState("");
  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const {
    sessionId,
    messages,
    tools,
    thinking,
    error,
    confirmation,
    question,
    autoMode,
    sendPrompt,
    runCommand,
    respondToConfirmation,
    respondToQuestion,
    cancel,
  } = useLuma();

  useEffect(() => {
    if (!handoffPrompt) return;
    setDraft(handoffPrompt);
    onHandoffConsumed();
  }, [handoffPrompt, onHandoffConsumed]);

  useEffect(() => {
    const copyLatestResponse = () => {
      const latest = [...messages].reverse().find((message) => message.role === "assistant");
      if (!latest) return;
      void navigator.clipboard.writeText(latest.content).catch((error: unknown) => {
        void alertUser(error instanceof Error ? error.message : "Could not access the system clipboard.");
      });
    };
    window.addEventListener("luma:copy-last-response", copyLatestResponse);
    return () => window.removeEventListener("luma:copy-last-response", copyLatestResponse);
  }, [messages]);

  useEffect(() => {
    if (!autoScrollToLatest) return;
    const container = transcriptScrollRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [autoScrollToLatest, messages, tools, thinking, error, confirmation]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPrimaryModifier(event) || event.key.toLowerCase() !== "o" || isTerminalTarget(event)) return;
      event.preventDefault();
      const latestGroup = [...messages].reverse().find((message) => message.role === "tools");
      if (latestGroup) {
        setToolGroupExpansion((current) => ({
          ...current,
          [latestGroup.id]: !(current[latestGroup.id] ?? false),
        }));
      } else {
        setDetailsExpanded((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [messages]);

  const chats = useWorkspaceStore((state) => state.chats);
  const openChatIds = useWorkspaceStore((state) => state.openChatIds);
  const activeChatId = useWorkspaceStore((state) => state.activeChatId);
  const isPendingNewChat = useWorkspaceStore((state) => state.isPendingNewChat);
  const draftChat = useWorkspaceStore((state) => state.draft);
  const historyLoaded = useWorkspaceStore((state) => state.historyLoaded);
  const setActiveChatId = useWorkspaceStore((state) => state.setActiveChatId);
  const setChatMessages = useWorkspaceStore((state) => state.setChatMessages);
  const startNewChat = useWorkspaceStore((state) => state.startNewChat);
  const selectChat = useWorkspaceStore((state) => state.selectChat);
  const closeChatTab = useWorkspaceStore((state) => state.closeChatTab);
  const activeChat = chats.find((chat) => chat.id === activeChatId);
  const argumentContext = useMemo<ArgumentContext>(
    () => ({ chats: chats.map(({ id, title }) => ({ id, title })), models: [] }),
    [chats],
  );

  useEffect(() => {
    let active = true;
    const refreshBranch = () => void window.luma.runCommand("git", "status_json").then((output) => {
      if (active) setBranch(parseGitChangesOutput(output).branch);
    }).catch(() => {
      if (active) setBranch("");
    });
    refreshBranch();
    const timer = window.setInterval(refreshBranch, 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [workspacePath]);

  const handleCommand = useCallback((text: string) => {
    const restore = text.match(/^\/restore\s+(\S+)$/i);
    if (restore && chats.some((chat) => chat.id === restore[1])) {
      selectChat(restore[1]);
      return;
    }
    void runCommand(text);
  }, [chats, runCommand, selectChat]);
  const preparingNewChat = isPendingNewChat && (!sessionId || sessionId !== activeChatId);

  const loadedChatId = useRef<string | null>(null);
  const skipPersist = useRef(false);
  const clearRequestedForDraft = useRef<string | null>(null);
  const previousSessionForDraft = useRef<string | null>(null);
  const restoreAttempt = useRef<{ id: string; sessionId: string | null } | null>(null);

  useEffect(() => {
    if (!historyLoaded) {
      return;
    }

    if (!activeChatId) return;

    if (draftChat?.id === activeChatId) {
      if (clearRequestedForDraft.current !== draftChat.id) {
        if (thinking || confirmation !== null) void cancel();
        previousSessionForDraft.current = sessionId;
        clearRequestedForDraft.current = draftChat.id;
        skipPersist.current = true;
        loadedChatId.current = draftChat.id;
        void window.luma.clearSession();
        return;
      }

      // /clear is serialized before get_session in the main process. Wait for
      // its new core chat ID before associating the in-memory draft with it.
      if (sessionId && sessionId !== previousSessionForDraft.current && sessionId !== draftChat.id) {
        clearRequestedForDraft.current = sessionId;
        loadedChatId.current = sessionId;
        setActiveChatId(sessionId);
      }
      return;
    }

    const chat = chats.find((item) => item.id === activeChatId);

    if (chat) {
      // Wait for the first session snapshot: after returning from another
      // mode the core may still be busy with this chat's own run.
      if (!sessionId) return;
      if (sessionId === activeChatId) {
        loadedChatId.current = activeChatId;
        restoreAttempt.current = null;
        return;
      }
      // The core refuses to restore while busy. Cancel first and let this
      // effect run again once the session is idle, instead of persisting the
      // still-active old conversation under the new chat's ID.
      if (thinking || confirmation !== null || question !== null) {
        void cancel();
        return;
      }
      const attempt = restoreAttempt.current;
      if (attempt?.id === activeChatId && attempt.sessionId === sessionId) return;
      restoreAttempt.current = { id: activeChatId, sessionId };
      void window.luma.restoreChat(activeChatId);
      return;
    }

    if (loadedChatId.current === activeChatId) return;
    if (sessionId) setActiveChatId(sessionId);
  }, [activeChatId, cancel, chats, confirmation, draftChat, historyLoaded, question, sessionId, setActiveChatId, thinking]);

  useEffect(() => {
    if (!activeChatId || loadedChatId.current !== activeChatId) {
      return;
    }

    if (skipPersist.current) {
      skipPersist.current = false;
      return;
    }

    setChatMessages(activeChatId, messages);
  }, [activeChatId, messages, setChatMessages]);

  const hasContent =
    messages.length > 0 ||
    tools.length > 0 ||
    thinking ||
    error !== null ||
    confirmation !== null || question !== null;

  // A pending chat is still an empty conversation: show the welcome state
  // until the first prompt is sent instead of leaving a blank transcript.
  const showEmptyState = preparingNewChat || !hasContent;
  // A status the model set describes the work in progress, so it ends with that work.
  const wasThinking = useRef(false);
  useEffect(() => {
    if (wasThinking.current && !thinking) onTitlebarStatusSettled();
    wasThinking.current = thinking;
  }, [thinking, onTitlebarStatusSettled]);
  const visibleStatus = titlebarStatus ?? { text: confirmation ? "Needs approval" : question ? "Needs input" : thinking ? "Working" : "Ready", color: confirmation || question ? "amber" as const : thinking ? "blue" as const : "green" as const };

  return (
    <div className="luma-agent-view relative flex h-full flex-col">
      <header className="luma-conversation-header shrink-0">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold">{activeChat?.title || "New session"}</div>
          <div className="luma-conversation-location truncate">{workspacePath ? `${workspacePath.split(/[\\/]/).filter(Boolean).pop() || workspacePath}${branch ? ` · ${branch}` : ""}` : "Choose a project workspace"}</div>
        </div>
        <span className={`luma-activity-pill ${thinking ? "is-working" : ""}`} data-status-color={visibleStatus.color}><i />{visibleStatus.text}</span>
        <div className="ml-auto flex items-center gap-1">
          <button type="button" className="luma-conversation-action" onClick={onOpenEditor} title="Open workspace in editor">Open in editor</button>
          <button type="button" className="luma-inspector-icon-button" onClick={onToggleInspector} aria-label={inspectorVisible ? "Hide inspector" : "Show inspector"} title={inspectorVisible ? "Hide inspector" : "Show inspector"}><PanelCloseIcon /></button>
        </div>
      </header>
      <nav className="luma-session-tabs shrink-0" aria-label="Open conversations">
        <div className="luma-session-tabs-list" role="tablist" aria-label="Code conversations">
          {openChatIds.map((chatId) => {
            const chat = chats.find((item) => item.id === chatId);
            if (!chat && chatId !== activeChatId) return null;
            const title = chat?.title || "New session";
            const active = chatId === activeChatId;
            return (
              <div className="luma-session-tab" key={chatId} data-active={active} role="presentation">
                <button type="button" id={`luma-session-tab-${chatId}`} role="tab" aria-selected={active} aria-controls="luma-code-transcript" title={title} onClick={() => selectChat(chatId)}>
                  <span>{title}</span>
                </button>
                <button type="button" className="luma-session-tab-close" aria-label={`Close ${title}`} title={`Close ${title}`} onClick={() => closeChatTab(chatId)}><span aria-hidden="true">×</span></button>
              </div>
            );
          })}
        </div>
        <button type="button" className="luma-session-tab-new" onClick={() => startNewChat()} title="New tab" aria-label="New tab">＋</button>
      </nav>
      <div id="luma-code-transcript" ref={transcriptScrollRef} className="min-h-0 flex-1 overflow-auto" role="tabpanel" aria-labelledby={activeChatId ? `luma-session-tab-${activeChatId}` : undefined}>
        {showEmptyState && (
          <>
            <EmptyAgentState onPrompt={setDraft} />
          </>
        )}

        {!showEmptyState && (
          <div className="luma-agent-transcript mx-auto max-w-[720px] space-y-4 px-6 py-5">
            {messages.filter((message) => showToolActivity || message.role !== "tools").map((message) => message.role === "tools" ? (
              <ToolActivity
                key={message.id}
                tools={message.tools ?? []}
                errorCount={message.tools?.filter((tool) => tool.failed).length ?? 0}
                expanded={toolGroupExpansion[message.id] ?? false}
                onToggle={() => setToolGroupExpansion((current) => ({
                  ...current,
                  [message.id]: !(current[message.id] ?? false),
                }))}
              />
            ) : (
              <AgentMessageView
                key={message.id}
                role={message.role}
                content={message.content}
                detailsExpanded={detailsExpanded}
                onAction={(prompt) => void sendPrompt(prompt)}
              />
            ))}

            {thinking && <ThinkingIndicator />}

            {confirmation && (
              <ConfirmationCard
                confirmation={confirmation}
                onConfirm={respondToConfirmation}
              />
            )}

            {question && <QuestionPrompt key={question.question_id} title="Luma needs your input" prompt={question.prompt} choices={question.choices} autoFocus onAnswer={(answer) => void respondToQuestion(answer)} />}

            {error && <ErrorMessage error={error} />}
          </div>
        )}
      </div>

      <Composer
        thinking={thinking}
        preparing={preparingNewChat}
        onSend={sendPrompt}
        onCommand={handleCommand}
        autoMode={autoMode}
        onNewChat={startNewChat}
        onQuit={() => void window.luma.quit()}
        onCancel={cancel}
        value={draft}
        onChange={setDraft}
        onChangeModel={onChangeModel}
        sendWithEnter={sendWithEnter}
        onSendWithEnterChange={onSendWithEnterChange}
        autoScrollToLatest={autoScrollToLatest}
        onAutoScrollToLatestChange={onAutoScrollToLatestChange}
        showToolActivity={showToolActivity}
        onShowToolActivityChange={onShowToolActivityChange}
        onOpenSettings={onOpenSettings}
        commands={commands}
        argumentContext={argumentContext}
      />
    </div>
  );
}

/** Label for the primary modifier: ⌘ on macOS, Ctrl+ elsewhere. */
function modifierLabel() {
  return window.luma.platform === "darwin" ? "⌘" : "Ctrl+";
}

/** ⌘ on macOS, Ctrl elsewhere; never the other one (Ctrl+key is terminal input on macOS). */
function isPrimaryModifier(event: KeyboardEvent) {
  return window.luma.platform === "darwin" ? event.metaKey : event.ctrlKey;
}

/** True when the key event came from the embedded terminal, which owns all keyboard input. */
function isTerminalTarget(event: KeyboardEvent) {
  return event.target instanceof Element && event.target.closest(".xterm") !== null;
}

function getLanguage(file: string | null) {
  if (!file) {
    return "plaintext";
  }

  if (file.endsWith(".rs")) {
    return "rust";
  }

  if (file.endsWith(".ts") || file.endsWith(".tsx")) {
    return "typescript";
  }

  if (file.endsWith(".js") || file.endsWith(".jsx")) {
    return "javascript";
  }

  if (file.endsWith(".json")) {
    return "json";
  }

  if (file.endsWith(".css")) {
    return "css";
  }

  if (file.endsWith(".html")) {
    return "html";
  }

  if (file.endsWith(".md")) {
    return "markdown";
  }

  if (file.endsWith(".toml")) {
    return "ini";
  }

  if (file.endsWith(".yml") || file.endsWith(".yaml")) {
    return "yaml";
  }

  return "plaintext";
}

function FilesPanel({
  selectedFile,
  onFileSelect,
  nodes,
  workspacePath,
  onChooseWorkspace,
}: {
  selectedFile: string | null;
  onFileSelect: (path: string) => void;
  nodes: WorkspaceNode[];
  workspacePath: string;
  onChooseWorkspace: () => void;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");

  const visible = filterWorkspace(nodes, query);

  return (
    <aside
      className="
        flex w-[220px] shrink-0 flex-col
        border-r border-[var(--luma-border)]
        bg-[var(--luma-surface)]
      "
      role="navigation"
      aria-label="File explorer"
    >
      <div className="flex h-9 items-center px-2.5">
        <span className="luma-kicker">Files</span>

        <div className="ml-auto flex items-center">
          <button
            type="button"
            onClick={onChooseWorkspace}
            title="Choose workspace folder"
            aria-label="Choose workspace folder"
            className="flex h-6 items-center rounded px-1.5 text-[11.5px] text-[var(--luma-text-muted)] hover:bg-[var(--luma-surface-hover)] hover:text-[var(--luma-text)]"
          >
            Open folder
          </button>
          <button
            type="button"
            className="
              flex h-6 w-6 items-center justify-center
              rounded-md
              text-[var(--luma-text-muted)]
              hover:bg-[var(--luma-surface-hover)]
              hover:text-[var(--luma-text-secondary)]
            "
            aria-label="Search files"
            aria-pressed={searchOpen}
            onClick={() => setSearchOpen((value) => !value)}
          >
            <SearchIcon />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="px-2.5 pb-2">
          <input
            aria-label="Search workspace files"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter files"
            className="luma-input h-8 w-full"
            autoFocus
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {visible.length > 0 ? <WorkspaceTree
          nodes={visible}
          selectedFile={selectedFile}
          onFileSelect={onFileSelect}
          expandAll={Boolean(query.trim())}
        /> : <p className="px-2 py-3 text-[12px] text-[var(--luma-text-muted)]">{query.trim() ? "No matching files." : "No files in this workspace."}</p>}
      </div>

      <div
        className="
          flex h-8 shrink-0 items-center
          border-t border-[var(--luma-border)]
          px-2.5
          text-[12px]
          text-[var(--luma-text-muted)]
        "
      >
        <span className="truncate" title={workspacePath}>{workspacePath}</span>
      </div>
    </aside>
  );
}

function IDEView({
  visible = true,
  selectedFile,
  onFileSelect,
  onWorkspaceChange,
  onChooseWorkspace,
}: {
  visible?: boolean;
  selectedFile: string | null;
  onFileSelect: (path: string) => void;
  onWorkspaceChange: (path: string) => void;
  onChooseWorkspace: () => Promise<boolean>;
}) {
  const { appearance, theme } = useTheme();
  const [nodes, setNodes] = useState<WorkspaceNode[]>([]);
  const [workspacePath, setWorkspacePath] = useState("");
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The path whose text is currently in the editor. Saving is only allowed for
  // this file, never for whichever file happens to be selected mid-load.
  const [loadedFile, setLoadedFile] = useState<string | null>(null);

  const refreshWorkspace = useCallback(async () => {
    const [workspaceInfo, tree] = await Promise.all([
      window.luma.getWorkspace(),
      window.luma.listWorkspaceFiles(),
    ]);
    setWorkspacePath(workspaceInfo.path);
    setNodes(tree);
    onWorkspaceChange(workspaceInfo.path);
  }, [onWorkspaceChange]);

  useEffect(() => {
    void refreshWorkspace().catch((error: unknown) => {
      setFileError(error instanceof Error ? error.message : String(error));
    });
  }, [refreshWorkspace]);

  useEffect(() => {
    let active = true;
    setLoadedFile(null);
    setDirty(false);
    setSaveError(null);
    if (!selectedFile) {
      setContent("");
      setFileError(null);
      return () => { active = false; };
    }
    setContent("");
    setLoading(true);
    setFileError(null);
    window.luma.readWorkspaceFile(selectedFile)
      .then((value) => {
        if (active) {
          setContent(value);
          setDirty(false);
          setLoadedFile(selectedFile);
        }
      })
      .catch((error: unknown) => {
        if (active) setFileError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selectedFile]);

  const saveFile = useCallback(async () => {
    if (!selectedFile || loadedFile !== selectedFile || !dirty || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await window.luma.writeWorkspaceFile(selectedFile, content);
      setDirty(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }, [content, dirty, loadedFile, saving, selectedFile]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isPrimaryModifier(event) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveFile();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, saveFile]);

  const chooseWorkspace = async () => {
    if (dirty && !(await confirmAction("Discard unsaved changes before opening another workspace?", { confirmLabel: "Discard", danger: true }))) return;
    try {
      const changed = await onChooseWorkspace();
      if (!changed) return;
      onFileSelect("");
      await refreshWorkspace();
    } catch (error) {
      setFileError(error instanceof Error ? error.message : String(error));
    }
  };

  const selectFile = async (path: string) => {
    if (dirty && !(await confirmAction("Discard unsaved changes in the current file?", { confirmLabel: "Discard", danger: true }))) return;
    onFileSelect(path);
  };

  const fileName = selectedFile
    ? (selectedFile.split("/").pop() ?? selectedFile)
    : "untitled";

  const language = getLanguage(selectedFile);

  const monacoTheme = appearance === "light" ? "vs" : theme === "luma" ? "luma-dark" : "vs-dark";

  return (
    <div className="flex h-full min-w-0">
      <FilesPanel
        selectedFile={selectedFile}
        onFileSelect={selectFile}
        nodes={nodes}
        workspacePath={workspacePath}
        onChooseWorkspace={chooseWorkspace}
      />

      <div className="flex min-w-0 flex-1 flex-col bg-[var(--luma-bg)]">
      <div
        className="
          flex h-9 shrink-0 items-center
          border-b border-[var(--luma-border)]
          bg-[var(--luma-surface)]
        "
      >
        <div
          className="
            flex h-full items-center
            border-r border-[var(--luma-border)]
            px-3
            text-[12px]
            text-[var(--luma-text-secondary)]
          "
        >
          <FileIcon />

          <span className="ml-1.5">{fileName}</span>
        </div>

        {selectedFile && (
          <span className="ml-3 truncate text-[12px] text-[var(--luma-text-muted)]">
            {selectedFile}
          </span>
        )}

        <div className="ml-auto px-3 text-[12px] text-[var(--luma-text-muted)]">
          {dirty ? "Modified" : language}
        </div>
        <button
          type="button"
          onClick={() => void saveFile()}
          disabled={!dirty || saving || loadedFile !== selectedFile}
          className="mr-2 rounded-md border border-[var(--luma-border)] px-2 py-1 text-[12px] text-[var(--luma-text-secondary)] hover:bg-[var(--luma-surface-hover)] disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>

      {saveError && <div className="px-3 pt-2"><ErrorMessage error={`Could not save ${selectedFile ?? "file"}: ${saveError}`} /></div>}
      <div className="min-h-0 flex-1">
        {fileError ? (
          <div className="p-4"><ErrorMessage error={fileError} /></div>
        ) : loading ? (
          <div className="p-4 text-[12px] text-[var(--luma-text-muted)]">Loading file…</div>
        ) : selectedFile && loadedFile === selectedFile ? <MonacoEditor
          height="100%"
          language={language}
          theme={monacoTheme}
          beforeMount={(monaco) => {
            monaco.editor.defineTheme("luma-dark", {
              base: "vs-dark",
              inherit: true,
              rules: [
                { token: "comment", foreground: "8F8D88" },
                { token: "keyword", foreground: "9DB2F8" },
                { token: "string", foreground: "A7B3AB" },
                { token: "number", foreground: "E9B85C" },
                { token: "type", foreground: "F0955A" },
                { token: "type.identifier", foreground: "F0955A" },
                { token: "identifier", foreground: "ECEBE8" },
                { token: "delimiter", foreground: "A8A6A1" },
              ],
              colors: {
                "editor.background": "#161615",
                "editor.foreground": "#ECEBE8",
                "editorLineNumber.foreground": "#8F8D88",
                "editorLineNumber.activeForeground": "#A8A6A1",
                "editorCursor.foreground": "#9DB2F8",
                "editor.selectionBackground": "#22305C",
                "editor.inactiveSelectionBackground": "#2A3866",
                "editor.lineHighlightBackground": "#1F1E1C",
                "editorIndentGuide.background1": "#2E2D2B",
                "editorIndentGuide.activeBackground1": "#4A4845",
                "editorWidget.background": "#232220",
                "editorWidget.border": "#3A3937",
                "input.background": "#232220",
                "input.border": "#3A3937",
                "scrollbarSlider.background": "#3A3937",
                "scrollbarSlider.hoverBackground": "#4A4845",
                "editorGutter.background": "#161615",
                "editorOverviewRuler.border": "#2E2D2B",
                "editor.findMatchBackground": "#4A2E1C",
              },
            });
          }}
          value={content}
          onChange={(value) => {
            setContent(value ?? "");
            setDirty(true);
          }}
          options={{
            automaticLayout: true,

            minimap: {
              enabled: false,
            },

            fontSize: 12,
            lineHeight: 19,

            fontFamily: "'JetBrains Mono', SFMono-Regular, Menlo, Monaco, Consolas, monospace",

            padding: {
              top: 10,
              bottom: 10,
            },

            scrollBeyondLastLine: false,
            smoothScrolling: true,

            cursorBlinking: "smooth",

            renderWhitespace: "selection",

            roundedSelection: false,

            overviewRulerBorder: false,
            hideCursorInOverviewRuler: true,

            folding: true,
            glyphMargin: false,

            lineNumbersMinChars: 3,

            tabSize: 2,

            wordWrap: "off",

            scrollbar: {
              verticalScrollbarSize: 8,
              horizontalScrollbarSize: 8,
            },

            suggest: {
              showMethods: true,
              showFunctions: true,
              showVariables: true,
            },

            bracketPairColorization: {
              enabled: true,
            },

            guides: {
              bracketPairs: true,
              indentation: true,
            },
          }}
        /> : <div className="flex h-full items-center justify-center text-[12px] text-[var(--luma-text-muted)]">{selectedFile ? "Loading file…" : "Choose a file to start editing."}</div>}
      </div>

      <div
        className="
          flex h-6 shrink-0 items-center
          border-t border-[var(--luma-border)]
          bg-[var(--luma-surface)]
          px-3
          text-[12px]
          text-[var(--luma-text-muted)]
        "
      >
        <span>{language}</span>

        <span className="mx-2 opacity-40">•</span>

        <span>UTF-8</span>

        <span className="mx-2 opacity-40">•</span>

        <span>Spaces: 2</span>

        <span className="ml-auto">{dirty ? `Unsaved changes · ${modifierLabel()}S to save` : "Luma Editor"}</span>
      </div>
      </div>
    </div>
  );
}

type CodeInspectorTab = "changes" | "history" | "branches" | "files" | "terminal";

function EmbeddedTerminal({ workspacePath }: { workspacePath: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionRef = useRef("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const pendingData: Array<{ id: string; data: string }> = [];
    let pendingExit: { id: string; code: number | null; signal: NodeJS.Signals | null } | null = null;
    const terminal = new Terminal({
      cursorBlink: true,
      convertEol: true,
      scrollback: 3000,
      fontSize: 12,
      lineHeight: 1.35,
      fontFamily: "'JetBrains Mono', 'SFMono-Regular', Menlo, monospace",
      theme: {
        background: "#0F0F0E",
        foreground: "#ECEBE8",
        cursor: "#ECEBE8",
        selectionBackground: "#22305C",
        black: "#0F0F0E",
        red: "#F08A82",
        green: "#6FCF8E",
        yellow: "#E9B85C",
        blue: "#9DB2F8",
        magenta: "#C5A0E6",
        cyan: "#7FC8D6",
        white: "#ECEBE8",
        brightBlack: "#8F8D88",
        brightRed: "#F08A82",
        brightGreen: "#6FCF8E",
        brightYellow: "#E9B85C",
        brightBlue: "#B4C4FA",
        brightMagenta: "#D3B2EF",
        brightCyan: "#A3D9E3",
        brightWhite: "#ffffff",
      },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminalRef.current = terminal;
    fitRef.current = fit;
    if (containerRef.current) terminal.open(containerRef.current);
    const fitTerminal = () => {
      try {
        fit.fit();
        if (sessionRef.current) void window.luma.resizeTerminal(sessionRef.current, terminal.cols, terminal.rows);
      } catch { /* The terminal can be hidden while its inspector tab is inactive. */ }
    };
    const resizeObserver = new ResizeObserver(fitTerminal);
    if (containerRef.current) resizeObserver.observe(containerRef.current);
    terminal.onData((data) => {
      if (sessionRef.current) void window.luma.writeTerminal(sessionRef.current, data).catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    });
    const unsubscribeData = window.luma.onTerminalData((event) => {
      if (!active) return;
      if (!sessionRef.current) {
        pendingData.push(event);
      } else if (event.id === sessionRef.current) {
        terminal.write(event.data);
      }
    });
    const unsubscribeExit = window.luma.onTerminalExit((event) => {
      if (!sessionRef.current) pendingExit = event;
      else if (event.id === sessionRef.current) terminal.write(`\r\n\x1b[90m[process exited: ${event.code ?? event.signal ?? "unknown"}]\x1b[0m\r\n`);
    });
    fitTerminal();
    void window.luma.startTerminal(terminal.cols, terminal.rows).then(({ id }) => {
      if (!active) {
        void window.luma.closeTerminal(id);
        return;
      }
      sessionRef.current = id;
      for (const event of pendingData) if (event.id === id) terminal.write(event.data);
      pendingData.length = 0;
      if (pendingExit?.id === id) terminal.write(`\r\n\x1b[90m[process exited: ${pendingExit.code ?? pendingExit.signal ?? "unknown"}]\x1b[0m\r\n`);
      pendingExit = null;
      fitTerminal();
      terminal.focus();
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      active = false;
      resizeObserver.disconnect();
      unsubscribeData();
      unsubscribeExit();
      if (sessionRef.current) void window.luma.closeTerminal(sessionRef.current);
      sessionRef.current = "";
      terminal.dispose();
      terminalRef.current = null;
      fitRef.current = null;
    };
  }, []);

  return <div className="luma-embedded-terminal">
    <div className="luma-terminal-toolbar"><span className="luma-terminal-indicator" /> <span className="min-w-0 flex-1 truncate" title={workspacePath}>{workspacePath || "Workspace"}</span><button type="button" onClick={() => terminalRef.current?.clear()}>Clear</button><button type="button" onClick={() => terminalRef.current?.focus()}>Focus</button></div>
    <div ref={containerRef} className="luma-terminal-xterm" aria-label="Embedded terminal" />
    {error && <div className="px-3 pt-2"><ErrorNotice error={error} /></div>}
  </div>;
}

function CodeInspector({ workspacePath, onOpenFile }: {
  workspacePath: string;
  onOpenFile: (path: string) => void;
}) {
  const [tab, setTab] = useState<CodeInspectorTab>("changes");
  const [files, setFiles] = useState<GitChange[]>([]);
  const [branch, setBranch] = useState("");
  const [hasGitRepository, setHasGitRepository] = useState<boolean | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffStaged, setDiffStaged] = useState(false);
  const [tree, setTree] = useState<WorkspaceNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [treeLoading, setTreeLoading] = useState(false);
  const [gitViewOutput, setGitViewOutput] = useState("");
  const [gitViewLoading, setGitViewLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [diffRefreshVersion, setDiffRefreshVersion] = useState(0);
  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tabs = ["changes", "history", "branches", "files", "terminal"] as const;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    setHasGitRepository(null);
    try {
      const result = parseGitChangesOutput(await window.luma.runCommand("git", "status_json"));
      setHasGitRepository(result.isRepository !== false);
      setBranch(result.branch);
      setFiles(result.files);
      setSelected((current) => current && result.files.some((file) => file.path === current)
        ? current : result.files[0]?.path ?? null);
      setDiffRefreshVersion((version) => version + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setFiles([]);
      setSelected(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh, refreshKey]);

  useEffect(() => {
    if (!selected || tab !== "changes") { setDiff(""); setDiffLoading(false); return; }
    let active = true;
    setDiffLoading(true);
    setDiff("");
    window.luma.runCommand("git", `${diffStaged ? "diff-staged" : "diff"}:${selected}`).then((value) => {
      if (active) setDiff(value);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (active) setDiffLoading(false); });
    return () => { active = false; };
  }, [selected, tab, diffRefreshVersion, diffStaged]);

  useEffect(() => {
    if (tab !== "files") return;
    let active = true;
    setTreeLoading(true);
    window.luma.listWorkspaceFiles().then((value) => {
      if (active) setTree(value);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (active) setTreeLoading(false); });
    return () => { active = false; };
  }, [tab, workspacePath, refreshKey]);

  useEffect(() => {
    if (tab !== "history" && tab !== "branches") return;
    let active = true;
    setError("");
    setGitViewLoading(true);
    setGitViewOutput("");
    if (hasGitRepository === null) {
      setGitViewOutput("Checking Git repository…");
      return;
    }
    if (hasGitRepository === false) {
      setGitViewOutput("No Git repository in this workspace.");
      setGitViewLoading(false);
      return;
    }
    window.luma.runCommand("git", tab === "history" ? "log" : "branches").then((value) => {
      if (active) setGitViewOutput(value);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (active) setGitViewLoading(false); });
    return () => { active = false; };
  }, [tab, workspacePath, refreshKey, hasGitRepository]);

  async function stageSelected() {
    if (!selected || busy) return;
    const selectedChange = files.find((file) => file.path === selected);
    if (!selectedChange) return;
    const isStaged = selectedChange.indexStatus !== " " && selectedChange.indexStatus !== "?";
    setBusy(true);
    setError("");
    try {
      await window.luma.runCommand("git", `${isStaged ? "unstage" : "stage"}:${selected}`);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function revertSelected() {
    const file = files.find((item) => item.path === selected);
    if (!file || file.kind === "untracked" || file.kind === "added" || file.kind === "renamed" || busy) return;
    const confirmed = await confirmAction(`Discard changes to ${file.path}? This restores that tracked file from HEAD.`, { confirmLabel: "Discard", danger: true });
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      await window.luma.runCommand("git", `revert:${file.path}`);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const statusLabel = (file: GitChange) => file.kind === "untracked" ? "?" : file.kind === "added" ? "A" : file.kind === "deleted" ? "D" : file.kind === "renamed" ? "R" : "M";
  const selectedChange = files.find((file) => file.path === selected);
  const selectedIsStaged = Boolean(selectedChange && selectedChange.indexStatus !== " " && selectedChange.indexStatus !== "?");

  return (
    <aside className="luma-code-inspector" aria-label="Workspace inspector">
      <InspectorResizeHandle />
      <header className="luma-inspector-header">
        <div className="luma-inspector-tabs" role="tablist" aria-label="Workspace tools">
          {tabs.map((item, index) => <button
            key={item}
            ref={(element) => { tabButtonRefs.current[index] = element; }}
            id={`code-inspector-tab-${item}`}
            type="button"
            role="tab"
            aria-selected={tab === item}
            aria-controls="code-inspector-panel"
            tabIndex={tab === item ? 0 : -1}
            data-active={tab === item}
            onClick={() => setTab(item)}
            onKeyDown={(event) => {
              const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
              const targetIndex = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + direction + tabs.length) % tabs.length;
              if (direction || event.key === "Home" || event.key === "End") {
                event.preventDefault();
                setTab(tabs[targetIndex]);
                tabButtonRefs.current[targetIndex]?.focus();
              }
            }}
          >{item[0].toUpperCase() + item.slice(1)}</button>)}
        </div>
      </header>
      <div id="code-inspector-panel" role="tabpanel" aria-labelledby={`code-inspector-tab-${tab}`} tabIndex={0} className="luma-inspector-panel flex min-h-0 flex-1 flex-col overflow-hidden">
      {error && <div className="px-3 pt-2"><ErrorNotice error={error} /></div>}
      {tab === "changes" ? <>
        <div className="luma-inspector-summary">
          <div className="min-w-0 flex-1"><strong>{files.length} {files.length === 1 ? "file" : "files"} changed</strong><span>{branch || "Workspace Git status"}</span></div>
          <button type="button" onClick={() => void refresh()} disabled={loading || busy} title="Refresh changes">↻</button>
        </div>
        <div className="luma-inspector-actions">
          <button type="button" onClick={() => void revertSelected()} disabled={!selected || !files.some((file) => file.path === selected && file.kind !== "untracked" && file.kind !== "added" && file.kind !== "renamed") || busy} title="Discard changes to the selected tracked file">Revert selected</button>
          <button type="button" onClick={() => void stageSelected()} disabled={!selected || busy} title={selectedIsStaged ? "Unstage the selected file while preserving working-tree changes" : "Stage only the selected file"}>{busy ? "Working…" : selectedIsStaged ? "Unstage selected" : "Stage selected"}</button>
        </div>
        {loading && files.length === 0 ? <p className="luma-inspector-empty" role="status">Checking repository changes…</p> : hasGitRepository === false ? <p className="luma-inspector-empty">No Git repository in this workspace.</p> : error && files.length === 0 ? <p className="luma-inspector-empty">Git status could not be loaded. Check the error above and try refreshing.</p> : files.length === 0 ? <p className="luma-inspector-empty">No changes in this workspace.</p> : <>
          <div className="luma-inspector-change-list">
            {files.map((file) => <button key={file.path} type="button" data-selected={selected === file.path} onClick={() => setSelected(file.path)}>
              <span className="luma-change-status">{statusLabel(file)}</span><span className="min-w-0 flex-1 truncate" title={file.path}>{file.path.split(/[\\/]/).pop() || file.path}</span>
              {file.additions !== undefined && file.additions > 0 && <span className="luma-diff-additions">+{file.additions}</span>}
              {file.deletions !== undefined && file.deletions > 0 && <span className="luma-diff-deletions">−{file.deletions}</span>}
              {file.kind === "untracked" && <span className="luma-change-kind">new</span>}
            </button>)}
          </div>
          <div className="luma-inspector-diff-header"><span className="min-w-0 flex-1 truncate">{selected ?? "Diff preview"}</span>{selected && <button type="button" aria-pressed={diffStaged} onClick={() => setDiffStaged((value) => !value)}>{diffStaged ? "Staged diff" : "Worktree diff"}</button>}{selected && <button type="button" onClick={() => onOpenFile(selected)}>Open</button>}</div>
          <pre className="luma-inspector-diff">{diffLoading ? "Loading diff…" : diff || (selected ? "No textual diff available." : "Select a file to inspect its diff.")}</pre>
        </>}
      </> : tab === "history" || tab === "branches" ? <>
        <div className="luma-inspector-summary"><div className="min-w-0 flex-1"><strong>{tab === "history" ? "Recent commits" : "Branches"}</strong><span>{branch || "Current repository"}</span></div><button type="button" onClick={() => setRefreshKey((value) => value + 1)} title="Refresh Git view">↻</button></div>
        <pre className="luma-inspector-diff">{gitViewLoading ? "Loading Git data…" : error ? "Git data could not be loaded. Check the error above and try refreshing." : gitViewOutput || `No ${tab === "history" ? "commits" : "branches"} found.`}</pre>
      </> : tab === "files" ? <>
        <div className="luma-inspector-summary"><div className="min-w-0 flex-1"><strong>Workspace files</strong><span title={workspacePath}>{workspacePath || "No workspace selected"}</span></div><button type="button" onClick={() => setRefreshKey((value) => value + 1)} title="Refresh files">↻</button></div>
        <div className="luma-inspector-file-tree">{treeLoading ? <p className="luma-inspector-empty" role="status">Loading files…</p> : error && tree.length === 0 ? <p className="luma-inspector-empty">Files could not be loaded. Check the error above and try refreshing.</p> : tree.length ? <WorkspaceTree nodes={tree} selectedFile={null} onFileSelect={onOpenFile} /> : <p className="luma-inspector-empty">No files found.</p>}</div>
      </> : <EmbeddedTerminal workspacePath={workspacePath} />}
      </div>
    </aside>
  );
}

function taskUsageLabel(summary: UsageSummary | null, taskId: string): string {
  const totals = summary?.tasks.find((entry) => entry.task_id === taskId)?.totals;
  if (!totals) return "";
  // Without a price, tokens say more than "cost unknown".
  return totals.cost_usd_micros > 0 || totals.unpriced_calls === 0
    ? ` · ${formatUsageCost(totals)}`
    : ` · ${totals.total_tokens.toLocaleString()} tokens`;
}

function TeammatesPanel({ onSidebarChange, onOpenFile, onHandoffToCode, sendWithEnter, onSendWithEnterChange, autoScrollToLatest, onAutoScrollToLatestChange, showToolActivity, onShowToolActivityChange, onOpenSettings, titlebarStatus, onTitlebarStatusSettled }: { onSidebarChange: (sidebar: React.ReactNode) => void; onOpenFile: (path: string) => void; onHandoffToCode: (prompt: string) => void; sendWithEnter: boolean; onSendWithEnterChange: (value: boolean) => void; autoScrollToLatest: boolean; onAutoScrollToLatestChange: (value: boolean) => void; showToolActivity: boolean; onShowToolActivityChange: (value: boolean) => void; onOpenSettings: () => void; titlebarStatus: TitlebarStatus | null; onTitlebarStatusSettled: () => void }) {
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  // Replies that land after the chat opened arrive bubble by bubble; older ones show at once.
  const historyOpenedAt = useRef(Date.now() / 1000);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [runtimeEvents, setRuntimeEvents] = useState<RuntimeEvent[]>([]);
  const [usageSummary, setUsageSummary] = useState<UsageSummary | null>(null);
  const [runtimeEventsLoadedAgentId, setRuntimeEventsLoadedAgentId] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [eventTriggers, setEventTriggers] = useState<EventTriggerRecord[]>([]);
  const [eventSources, setEventSources] = useState<EventSourceRecord[]>([]);
  const [recoveryTaskId, setRecoveryTaskId] = useState<string | null>(null);
  const [recoveryOrigin, setRecoveryOrigin] = useState<"inbox" | "chat">("inbox");
  const [recoveryActions, setRecoveryActions] = useState<TaskActionRecord[]>([]);
  const [recoveryAcknowledgement, setRecoveryAcknowledgement] = useState("");
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [memoryEntries, setMemoryEntries] = useState<MemoryEntry[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryScope, setMemoryScope] = useState<MemoryScope>("agent");
  const [workspacePath, setWorkspacePath] = useState("");
  const [memoryRevision, setMemoryRevision] = useState(0);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => {
    try { return window.localStorage.getItem("luma.selected-teammate") ?? ""; }
    catch { return ""; }
  });
  const selectedAgentIdRef = useRef(selectedAgentId);
  selectedAgentIdRef.current = selectedAgentId;
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() => {
    try { return window.localStorage.getItem("luma.selected-teammate-conversation"); }
    catch { return null; }
  });
  const [settingsSection, setSettingsSection] = useState<"general" | "model" | "instructions" | "access" | "memory" | "automation" | "advanced">("general");
  const [sendingMessage, setSendingMessage] = useState(false);
  const [submittingTaskId, setSubmittingTaskId] = useState<string | null>(null);
  const [stoppingTaskId, setStoppingTaskId] = useState<string | null>(null);
  const [cancellingTasks, setCancellingTasks] = useState<string[]>([]);
  const [teammateSearchOpen, setTeammateSearchOpen] = useState(false);
  const [teammateSearch, setTeammateSearch] = useState("");
  const teammateSearchRef = useRef<HTMLInputElement>(null);
  const [inspectorVisible, setInspectorVisible] = useState(() => {
    try { return window.localStorage.getItem("luma.teammates-inspector-visible") !== "false"; }
    catch { return true; }
  });
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceNode[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createAdvancedOpen, setCreateAdvancedOpen] = useState(false);
  const [createModelPickerOpen, setCreateModelPickerOpen] = useState(false);
  const [createGlobalModel, setCreateGlobalModel] = useState<SetupConfig["model"] | null>(null);
  const [createModelOverride, setCreateModelOverride] = useState<SetupConfig["model"] | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [agentName, setAgentName] = useState("");
  const [agentDescription, setAgentDescription] = useState("");
  const [agentSpecialization, setAgentSpecialization] = useState("");
  const [agentPersonality, setAgentPersonality] = useState("");
  const [agentInitialMemory, setAgentInitialMemory] = useState("");
  const [agentWorkspace, setAgentWorkspace] = useState("");
  const [agentMaxConcurrentTasks, setAgentMaxConcurrentTasks] = useState(1);
  const [agentMascot, setAgentMascot] = useState("auto");
  const [agentUseGlobalContext, setAgentUseGlobalContext] = useState(true);
  const [agentNetworkAccess, setAgentNetworkAccess] = useState(true);
  const [personalityDraft, setPersonalityDraft] = useState("");
  const [specializationDraft, setSpecializationDraft] = useState("");
  const [skillsDraft, setSkillsDraft] = useState("");
  const [mascotDraft, setMascotDraft] = useState("auto");
  const [agentNameDraft, setAgentNameDraft] = useState("");
  const [agentDescriptionDraft, setAgentDescriptionDraft] = useState("");
  const [configurationDraft, setConfigurationDraft] = useState("");
  const [modelProviderDraft, setModelProviderDraft] = useState("");
  const [modelNameDraft, setModelNameDraft] = useState("");
  const [modelEndpointDraft, setModelEndpointDraft] = useState("");
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [chatPrompt, setChatPrompt] = useState("");
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [teammateNotice, setTeammateNotice] = useState("");
  const [activeMentionIndex, setActiveMentionIndex] = useState(0);
  const [activeSlashIndex, setActiveSlashIndex] = useState(0);
  const chatPromptRef = useRef<HTMLTextAreaElement>(null);
  const teammateHistoryRef = useRef<HTMLDivElement>(null);
  const followLatestMessageRef = useRef(true);
  const [chatAttachments, setChatAttachments] = useState<ChatAttachment[]>([]);
  const [activeTab, setActiveTab] = useState<"chat" | "settings">(() => {
    try { return window.localStorage.getItem("luma.teammates-active-tab") === "settings" ? "settings" : "chat"; }
    catch { return "chat"; }
  });
  const [inspectorTab, setInspectorTab] = useState<"inbox" | "tasks" | "insights" | "notes" | "files" | "browser" | "pages">(() => {
    try {
      const saved = window.localStorage.getItem("luma.teammates-inspector-tab");
      return saved === "inbox" || saved === "insights" || saved === "notes" || saved === "files" || saved === "browser" || saved === "pages" ? saved : "tasks";
    } catch { return "tasks"; }
  });
  const isMoreTab = inspectorTab === "files" || inspectorTab === "browser" || inspectorTab === "insights" || inspectorTab === "pages";
  const [inboxScope, setInboxScope] = useState<"mine" | "all">("mine");
  const [failuresOpen, setFailuresOpen] = useState(false);
  const { dismissed, dismiss, restore } = useDismissedTasks();
  const [memoryContent, setMemoryContent] = useState("");
  const [schedulePrompt, setSchedulePrompt] = useState("");
  const [scheduleTitle, setScheduleTitle] = useState("Recurring task");
  const [scheduleIntervalHours, setScheduleIntervalHours] = useState("24");
  const [triggerTitle, setTriggerTitle] = useState("Review completed work");
  const [triggerPrompt, setTriggerPrompt] = useState("");
  const [triggerEventType, setTriggerEventType] = useState<EventTriggerRecord["event_type"]>("task.completed");
  const [triggerCooldownMinutes, setTriggerCooldownMinutes] = useState("60");
  const [triggerSourceId, setTriggerSourceId] = useState("");
  const [triggerPathFilter, setTriggerPathFilter] = useState("");
  const triggerSourceKind = triggerEventType === "workspace.files_changed" ? "workspace" : triggerEventType === "webhook.received" ? "webhook" : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshing = useRef(false);
  const refreshAgain = useRef(false);
  const latestRefresh = useRef<() => Promise<void>>(async () => undefined);
  const loadEventsRef = useRef<() => void>(() => undefined);
  const createDialogRef = useFocusTrap(createOpen && !createModelPickerOpen);

  const openCreateDialog = useCallback(() => {
    setCreateError(null);
    setCreateAdvancedOpen(false);
    setAgentName("");
    setAgentDescription("");
    setAgentSpecialization("");
    setAgentPersonality("");
    setAgentInitialMemory("");
    setAgentWorkspace("");
    setAgentMaxConcurrentTasks(1);
    setAgentMascot("auto");
    setAgentUseGlobalContext(true);
    setAgentNetworkAccess(true);
    setCreateModelOverride(null);
    setCreateGlobalModel(null);
    setCreateOpen(true);
    void window.luma.getSetupConfig().then((config) => setCreateGlobalModel(config?.model ?? null)).catch(() => setCreateGlobalModel(null));
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("luma.teammates-inspector-visible", String(inspectorVisible));
      window.localStorage.setItem("luma.teammates-inspector-tab", inspectorTab);
      window.localStorage.setItem("luma.teammates-active-tab", activeTab);
      if (selectedAgentId) window.localStorage.setItem("luma.selected-teammate", selectedAgentId);
      else window.localStorage.removeItem("luma.selected-teammate");
      if (selectedTaskId) window.localStorage.setItem("luma.selected-teammate-conversation", selectedTaskId);
      else window.localStorage.removeItem("luma.selected-teammate-conversation");
    } catch { /* Keep the current layout for this session. */ }
  }, [inspectorVisible, inspectorTab, activeTab, selectedAgentId, selectedTaskId]);

  useEffect(() => {
    const openTeammateSection = (event: Event) => {
      const section = (event as CustomEvent<"tasks" | "approvals">).detail;
      if (section === "approvals") {
        setActiveTab("settings");
        setSettingsSection("access");
      } else {
        setActiveTab("chat");
        setInspectorVisible(true);
        setInspectorTab("tasks");
      }
    };
    window.addEventListener("luma:teammates-section", openTeammateSection);
    const openChat = (event: Event) => {
      setSelectedGroupId("");
      setSelectedTaskId(null);
      setSelectedAgentId((event as CustomEvent<string>).detail);
      setActiveTab("chat");
    };
    window.addEventListener("luma:open-teammate-chat", openChat);
    return () => { window.removeEventListener("luma:teammates-section", openTeammateSection); window.removeEventListener("luma:open-teammate-chat", openChat); };
  }, []);

  useEffect(() => {
    const focusTeammateSearch = () => {
      setTeammateSearchOpen(true);
      window.requestAnimationFrame(() => teammateSearchRef.current?.focus());
    };
    window.addEventListener("luma:focus-teammate-search", focusTeammateSearch);
    return () => window.removeEventListener("luma:focus-teammate-search", focusTeammateSearch);
  }, []);

  useEffect(() => {
    const startNewTask = () => {
      if (agents.length === 0) openCreateDialog();
      else {
        setSelectedGroupId("");
        if (!selectedAgentId) setSelectedAgentId(agents[0].id);
        setSelectedTaskId("__new__");
        setActiveTab("chat");
        setSubmittingTaskId(null);
      }
    };
    window.addEventListener("luma:new-teammate-task", startNewTask);
    return () => window.removeEventListener("luma:new-teammate-task", startNewTask);
  }, [agents, openCreateDialog, selectedAgentId]);

  useEffect(() => {
    if (!createOpen || createModelPickerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setCreateOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createOpen, createModelPickerOpen, busy]);

  const refresh = useCallback(async () => {
    if (refreshing.current) { refreshAgain.current = true; return; }
    refreshing.current = true;
    try {
      const [allAgents, nextApprovals, nextSchedules] = await Promise.all([
        window.luma.getAgents(), window.luma.getApprovals(), window.luma.getSchedules(),
      ]);
      // The core keeps a Global record as the store for shared memory and
      // defaults. It is not a teammate you talk to, so the app never lists it.
      const nextAgents = allAgents.filter((agent) => agent.id !== GLOBAL_AGENT_ID);
      // Read the selection through a ref: a caller may have just selected a
      // teammate (one it created, say) that this render's closure hasn't seen.
      const currentAgentId = selectedAgentIdRef.current;
      const nextSelectedAgentId = currentAgentId && nextAgents.some((agent) => agent.id === currentAgentId)
        ? currentAgentId : nextAgents.find((agent) => agent.kind === "teammates")?.id ?? nextAgents[0]?.id ?? "";
      // Keep the complete task set so parent conversations can render durable
      // child-task handoffs even though each child belongs to another Teammate.
      const nextTasks = await window.luma.getTasks();
      const nextEventTriggers = await window.luma.getEventTriggers(nextSelectedAgentId || undefined);
      // Older cores don't have event sources; triggers still work without them.
      const nextEventSources = await window.luma.getEventSources(nextSelectedAgentId || undefined).catch(() => []);
      setAgents(nextAgents);
      setTasks(nextTasks);
      setCancellingTasks((current) => current.filter((id) => nextTasks.some((task) => task.id === id && ["queued", "running", "waiting_for_approval", "waiting_for_input", "paused"].includes(task.status))));
      setApprovals(nextApprovals);
      setSchedules(nextSchedules);
      setEventTriggers(nextEventTriggers);
      setEventSources(nextEventSources);
      setSelectedAgentId(nextSelectedAgentId);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      refreshing.current = false;
      if (refreshAgain.current) { refreshAgain.current = false; window.setTimeout(() => void latestRefresh.current(), 0); }
    }
  }, [selectedAgentId]);
  latestRefresh.current = refresh;

  // Pushed events are the signal to reload. The slow timer covers anything
  // without an event, and subscribing again recovers after a core restart.
  useEffect(() => {
    void refresh();
    const subscribe = () => void window.luma.subscribeRuntime().catch(() => undefined);
    subscribe();
    const timer = window.setInterval(() => { subscribe(); void latestRefresh.current(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    let throttle: number | undefined;
    const unsubscribe = window.luma.onEvent((event) => {
      if (event.type !== "runtime_update") return;
      loadEventsRef.current();
      // Streamed text and tool steps only change the timeline loaded above.
      const changesLists = event.data.events.some((item) => item.event_type !== "task.agent_event"
        || ["ConfirmationRequired", "QuestionRequired", "Finished", "Cancelled"].includes((item.payload as { type?: string }).type ?? ""));
      if (changesLists && throttle === undefined) throttle = window.setTimeout(() => { throttle = undefined; void latestRefresh.current(); }, 200);
    });
    return () => { unsubscribe(); window.clearTimeout(throttle); };
  }, []);

  useEffect(() => {
    if (!selectedAgentId) return;
    let disposed = false;
    void window.luma.getTasks().then((nextTasks) => {
      if (!disposed) setTasks(nextTasks);
    }).catch((reason) => {
      if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { disposed = true; };
  }, [selectedAgentId]);

  useEffect(() => {
    let disposed = false;
    void window.luma.getWorkspace().then((workspace) => {
      if (!disposed) setWorkspacePath(workspace.path);
    }).catch((reason) => {
      if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    const scopeId = memoryScope === "agent" ? selectedAgentId : memoryScope === "user" ? "default" : workspacePath;
    if (!scopeId) { setMemoryEntries([]); setMemoryLoading(false); return; }
    let disposed = false;
    setMemoryLoading(true);
    const loadMemory = () => {
      void window.luma.getMemory(memoryScope, scopeId).then((entries) => {
        if (!disposed) setMemoryEntries(entries);
      }).catch((reason) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
      }).finally(() => { if (!disposed) setMemoryLoading(false); });
    };
    loadMemory();
    const timer = window.setInterval(loadMemory, 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [memoryScope, selectedAgentId, workspacePath, memoryRevision]);

  // The Notes tab always shows this teammate's own memory, independent of the
  // scope picked in Settings → Memory.
  const [notesEntries, setNotesEntries] = useState<MemoryEntry[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  useEffect(() => {
    if (!selectedAgentId || !inspectorVisible || inspectorTab !== "notes") { setNotesEntries([]); setNotesLoading(false); return; }
    let disposed = false;
    setNotesLoading(true);
    const loadNotes = () => {
      void window.luma.getMemory("agent", selectedAgentId).then((entries) => {
        if (!disposed) setNotesEntries(entries);
      }).catch((reason) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
      }).finally(() => { if (!disposed) setNotesLoading(false); });
    };
    loadNotes();
    const timer = window.setInterval(loadNotes, 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [selectedAgentId, inspectorVisible, inspectorTab, memoryRevision]);

  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId) ?? null;

  // The workspace accent follows the teammate you're talking to.
  const accentColor = selectedAgent && !selectedGroupId ? getMascotAppearance(selectedAgent.configuration.mascot || "auto", selectedAgent.name).color : null;
  useEffect(() => {
    const root = document.documentElement.style;
    const accent = accentColor ? teammateAccent(accentColor) : null;
    const names = ["--teammate-accent-dark", "--teammate-on-dark", "--teammate-accent-light", "--teammate-on-light"] as const;
    if (!accent) { names.forEach((name) => root.removeProperty(name)); return; }
    [accent.dark, accent.onDark, accent.light, accent.onLight].forEach((value, index) => root.setProperty(names[index], value));
  }, [accentColor]);
  const agentTasks = useMemo(() => tasks.filter((task) => task.agent_id === selectedAgentId), [tasks, selectedAgentId]);
  const inspectorActiveTasks = agentTasks.filter((task) => ["queued", "running", "waiting_for_approval", "waiting_for_input", "paused"].includes(task.status));
  const inspectorCompletedTasks = agentTasks.filter((task) => ["completed", "failed", "cancelled", "interrupted"].includes(task.status)).sort((left, right) => right.created_at - left.created_at);
  const agentApprovals = approvals.filter((approval) => approval.agent_id === selectedAgentId);
  // `selectedTaskId` holds a conversation: null is the main chat, "__new__" an
  // unsent side thread and "__all__" the full history.
  const ownMainConversation = mainConversationId(selectedAgentId);
  const openConversation = selectedTaskId ?? ownMainConversation;
  const inSideThread = openConversation !== ownMainConversation;
  const visibleAgentTasks = openConversation === "__all__"
    ? agentTasks
    : agentTasks.filter((task) => task.conversation_id === openConversation);
  const { groups, setGroups } = useGroups();
  const selectedGroup = groups.find((group) => group.id === selectedGroupId);
  // A reply counts as seen once its Teammate's chat is the one on screen.
  const { presence, unreadAgents } = useTeammatePresence(activeTab === "chat" && !selectedGroup ? selectedAgentId : "");
  const mentionQuery = chatPrompt.match(/(?:^|\s)@([^\s]*)$/)?.[1];
  const mentionMatches = suggestionsDismissed || mentionQuery === undefined ? [] : agents
    .filter((agent) => agent.id !== selectedAgentId)
    .filter((agent) => `${agent.name} ${agent.description ?? ""}`.toLowerCase().includes(mentionQuery.toLowerCase()));
  const teammateSlashMatches = !suggestionsDismissed && chatPrompt.startsWith("/")
    ? TEAMMATE_SLASH_COMMANDS.filter((item) => item.command.startsWith(chatPrompt.toLowerCase()))
    : [];
  const hasMentionRoute = routeTeammateMentions(chatPrompt, agents).destinations.length > 0;
  const voice = useVoiceConversation(selectedAgent?.name ?? null);
  const endVoice = voice.stop;
  // A voice conversation is with one teammate; end it when another is picked.
  useEffect(() => { void endVoice(); }, [selectedAgentId, endVoice]);
  // The run in progress comes before anything still waiting in the queue.
  const activeComposerTask = visibleAgentTasks.find((task) => ["running", "waiting_for_approval", "waiting_for_input"].includes(task.status))
    ?? visibleAgentTasks.find((task) => ["queued", "paused"].includes(task.status));
  const activeComposerTaskId = activeComposerTask?.id ?? submittingTaskId;
  // A message sent now joins the work in progress instead of waiting behind it.
  const steerableTask = activeComposerTask && !activeComposerTask.parent_task_id && !isBackgroundTask(activeComposerTask) && activeComposerTask.status !== "paused" ? activeComposerTask : undefined;

  // A conversation remembered from the last session may be gone, or may since
  // have become the main chat. Check once, as soon as tasks have loaded.
  const restoredConversationChecked = useRef(false);
  useEffect(() => {
    if (restoredConversationChecked.current || tasks.length === 0) return;
    restoredConversationChecked.current = true;
    if (selectedTaskId && !selectedTaskId.startsWith("__") && !tasks.some((task) => task.conversation_id === selectedTaskId)) setSelectedTaskId(null);
  }, [tasks, selectedTaskId]);

  function chooseMention(agent: AgentRecord) {
    setChatPrompt((value) => value.replace(/(?:^|\s)@[^\s]*$/, (match) => `${match.startsWith(" ") ? " " : ""}@${agent.name} `));
    setActiveMentionIndex(0);
    chatPromptRef.current?.focus();
  }

  async function runTeammateCommand(rawCommand: string) {
    const command = rawCommand.trim().toLowerCase();
    setChatPrompt("");
    setTeammateNotice("");
    if (command === "/help") {
      setTeammateNotice(TEAMMATE_SLASH_COMMANDS.map((item) => `${item.command} — ${item.description}`).join("\n"));
    } else if (command === "/new" || command === "/clear") {
      setSelectedTaskId("__new__"); setChatAttachments([]); setActiveTab("chat");
    } else if (command === "/history") {
      setSelectedTaskId("__all__"); setActiveTab("chat");
    } else if (command === "/settings") {
      setSettingsSection("general"); setActiveTab("settings");
    } else if (command === "/memory") {
      setSettingsSection("memory"); setActiveTab("settings");
    } else if (command === "/schedule") {
      setSettingsSection("automation"); setActiveTab("settings");
    } else if (command === "/status") {
      setTeammateNotice(`${selectedAgent?.name ?? "Teammate"} · ${selectedAgent?.status ?? "unknown"} · ${agentTasks.length} saved tasks · ${inspectorActiveTasks.length} active`);
    } else if (command === "/pause" && selectedAgent) {
      await perform(() => window.luma.setAgentStatus(selectedAgent.id, "paused"));
    } else if (command === "/resume" && selectedAgent) {
      await perform(() => window.luma.setAgentStatus(selectedAgent.id, "idle"));
    } else if (command === "/stop" && activeComposerTaskId) {
      await perform(() => window.luma.cancelTask(activeComposerTaskId));
    } else if (command === "/stop") {
      setTeammateNotice("No task is running right now.");
    } else {
      setTeammateNotice(`Unknown Teammates command: ${rawCommand}. Type /help to see available commands.`);
    }
  }

  useEffect(() => {
    const history = teammateHistoryRef.current;
    if (activeTab !== "chat" || !selectedAgentId || runtimeEventsLoadedAgentId !== selectedAgentId || !history) return;
    let frame = 0;
    const scrollToLatest = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          if (followLatestMessageRef.current) history.scrollTop = history.scrollHeight;
        });
      });
    };
    // Position immediately, then repeat after React commits and layout settles.
    // The conversation can grow after this effect (runtime events, Markdown,
    // code blocks, and late-loading fonts), so observe size changes as well as
    // DOM mutations while the user is following the latest message.
    history.scrollTop = history.scrollHeight;
    const updateFollowState = () => {
      const distanceFromBottom = history.scrollHeight - history.clientHeight - history.scrollTop;
      followLatestMessageRef.current = distanceFromBottom <= 72;
      if (!followLatestMessageRef.current) window.cancelAnimationFrame(frame);
    };
    // A user scrolling upward opts out of following streamed output. Following
    // resumes naturally once they return near the bottom of the conversation.
    history.addEventListener("scroll", updateFollowState, { passive: true });
    // Always start a selected teammate/task at the latest message. Keep following
    // streamed content only while the preference is enabled and the user remains
    // at the latest message.
    followLatestMessageRef.current = true;
    scrollToLatest();
    const observer = new MutationObserver(() => {
      if (autoScrollToLatest && followLatestMessageRef.current) scrollToLatest();
    });
    observer.observe(history, { childList: true, characterData: true, subtree: true });
    const resizeObserver = new ResizeObserver(() => {
      if (autoScrollToLatest && followLatestMessageRef.current) scrollToLatest();
    });
    resizeObserver.observe(history);
    for (const child of history.children) resizeObserver.observe(child);
    const observeNewChildren = new MutationObserver(() => {
      for (const child of history.children) resizeObserver.observe(child);
    });
    observeNewChildren.observe(history, { childList: true });
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      resizeObserver.disconnect();
      observeNewChildren.disconnect();
      history.removeEventListener("scroll", updateFollowState);
    };
  }, [activeTab, selectedAgentId, selectedTaskId, visibleAgentTasks.length, runtimeEventsLoadedAgentId, autoScrollToLatest]);

  useEffect(() => {
    if (inspectorTab !== "files") return;
    let active = true;
    setFilesLoading(true);
    window.luma.listWorkspaceFiles().then((files) => {
      if (active) setWorkspaceFiles(files);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (active) setFilesLoading(false); });
    return () => { active = false; };
  }, [inspectorTab, workspacePath, selectedAgentId]);

  useEffect(() => {
    if (!submittingTaskId) return;
    const task = tasks.find((item) => item.id === submittingTaskId);
    if (task && !["queued", "running", "waiting_for_approval", "waiting_for_input", "paused"].includes(task.status)) {
      setSubmittingTaskId(null);
    }
  }, [submittingTaskId, tasks]);

  useEffect(() => {
    if (selectedTaskId === "__new__") chatPromptRef.current?.focus();
  }, [selectedTaskId, selectedAgentId]);
  const taskTimeline = (taskId: string): TeammateTimelineSegment[] => {
    const segments: TeammateTimelineSegment[] = [];
    const taskEvents = runtimeEvents
      .filter((item) => item.task_id === taskId)
      .sort((left, right) => left.sequence - right.sequence);
    const hasPersistedPlan = taskEvents.some((item) => item.event_type === "task.plan_generated");
    const appliedSteers = new Set(taskEvents.flatMap((item) => {
      const agentEvent = item.payload as { type?: string; data?: { steer_id?: string } };
      return item.event_type === "task.agent_event" && agentEvent.type === "SteerApplied" ? [agentEvent.data?.steer_id] : [];
    }));
    // Requeued messages show up as a message of their own.
    const requeuedSteers = new Set(taskEvents.flatMap((item) => item.event_type === "task.steers_requeued" ? (item.payload as { steer_ids?: string[] }).steer_ids ?? [] : []));
    for (const event of taskEvents) {
      if (event.event_type === "teammate.peer_message") {
        const payload = event.payload as { to_name?: string; message?: string };
        if (typeof payload.message === "string") segments.push({ kind: "handoff", id: event.event_id, to: payload.to_name ?? "a teammate", content: payload.message });
        continue;
      }
      if (event.event_type === "task.steered") {
        const payload = event.payload as { steer_id?: string; message?: string };
        if (typeof payload.message === "string" && !requeuedSteers.has(payload.steer_id ?? "")) segments.push({ kind: "user", id: event.event_id, content: payload.message, delivered: appliedSteers.has(payload.steer_id) });
        continue;
      }
      if (event.event_type === "task.plan_generated" || event.event_type === "task.plan_approved") {
        const payload = event.payload as { plan?: unknown };
        if (typeof payload.plan === "string") {
          segments.push({ kind: "text", id: event.event_id, content: `### ${event.event_type === "task.plan_approved" ? "Approved plan" : "Proposed plan"}\n${payload.plan}` });
        }
        continue;
      }
      if (event.event_type !== "task.agent_event") continue;
      const agentEvent = event.payload as { type?: string; data?: unknown };
      if (agentEvent.type === "TextDelta" && typeof agentEvent.data === "string") {
        const last = segments[segments.length - 1];
        if (last?.kind === "text") last.content += agentEvent.data;
        else segments.push({ kind: "text", id: event.event_id, content: agentEvent.data });
      } else if (agentEvent.type === "PlanGenerated" && typeof agentEvent.data === "string" && !hasPersistedPlan) {
        segments.push({ kind: "text", id: event.event_id, content: `### Plan\n${agentEvent.data}` });
      } else if (agentEvent.type === "ToolStarted" && typeof agentEvent.data === "object" && agentEvent.data !== null && "name" in agentEvent.data) {
        const data = agentEvent.data as { name: string; input?: string };
        const tool = { id: event.event_id, name: data.name, input: data.input ?? "" };
        const last = segments[segments.length - 1];
        if (last?.kind === "tools") last.tools.push(tool);
        else segments.push({ kind: "tools", id: event.event_id, tools: [tool] });
      } else if (agentEvent.type === "ToolFinished" && typeof agentEvent.data === "object" && agentEvent.data !== null && "name" in agentEvent.data) {
        const data = agentEvent.data as { name: string; duration_ms?: number; failed?: boolean; diff?: string | null; output?: string | null; error?: string | null };
        const last = segments[segments.length - 1];
        if (last?.kind === "tools") {
          for (let index = last.tools.length - 1; index >= 0; index -= 1) {
            if (last.tools[index].name === data.name && last.tools[index].durationMs === undefined) {
              last.tools[index] = { ...last.tools[index], durationMs: data.duration_ms, failed: data.failed, diff: data.diff ?? undefined, output: data.output ?? undefined, error: data.error ?? undefined };
              break;
            }
          }
        }
      }
    }
    return segments;
  };
  const taskMascotActivity = (task: TaskRecord): MascotActivity => {
    if (task.status === "queued") return "working";
    if (task.status === "waiting_for_approval" || task.status === "waiting_for_input") return "waiting";
    if (task.status === "paused") return "sleeping";
    if (task.status === "completed") return "done";
    if (task.status !== "running") return "idle";
    const timeline = taskTimeline(task.id);
    const last = timeline[timeline.length - 1];
    if (last?.kind === "tools") {
      const current = [...last.tools].reverse().find((tool) => tool.durationMs === undefined && tool.name !== "set_titlebar_status");
      return current ? activityForTool(current.name) : "thinking";
    }
    if (last?.kind !== "text") return "thinking";
    return /^### (Plan|Proposed plan|Approved plan)\n/.test(last.content) ? "planning" : "talking";
  };

  const hasActiveWork = tasks.some((task) => ["running", "queued", "waiting_for_approval", "waiting_for_input"].includes(task.status));
  const hadActiveWork = useRef(false);
  useEffect(() => {
    if (hadActiveWork.current && !hasActiveWork) onTitlebarStatusSettled();
    hadActiveWork.current = hasActiveWork;
  }, [hasActiveWork, onTitlebarStatusSettled]);

  useEffect(() => {
    const matchingAgents = agents.filter((agent) => `${agent.name} ${agent.description ?? ""}`.toLowerCase().includes(teammateSearch.trim().toLowerCase()));
    onSidebarChange(
      <div className="luma-teammate-sidebar-transition">
        <div className="luma-teammate-sidebar-actions">
          <button type="button" aria-pressed={teammateSearchOpen} onClick={() => setTeammateSearchOpen((value) => !value)}><SearchIcon /> Search</button>
        </div>
        {teammateSearchOpen && <input ref={teammateSearchRef} className="luma-input luma-teammate-search" autoFocus aria-label="Search teammates" value={teammateSearch} onChange={(event) => setTeammateSearch(event.target.value)} placeholder="Search teammates" />}
        <div className="luma-teammate-sidebar-heading"><span>Your team</span></div>
        {agents.length === 0 && <p className="luma-sidebar-empty">No teammates yet. Add one to give it a persistent identity and workspace.</p>}
        {agents.length > 0 && matchingAgents.length === 0 && <p className="px-1 py-3 text-[12px] text-[var(--luma-text-muted)]" role="status">No teammates match “{teammateSearch}”.</p>}
        <div className="mt-3 space-y-1">
          {matchingAgents.map((agent) => (
            <button key={agent.id} type="button" style={{ "--teammate-color": getMascotAppearance(agent.configuration.mascot ?? "auto", agent.name).color } as CSSProperties} aria-current={!selectedGroupId && selectedAgentId === agent.id ? "page" : undefined} onClick={() => { setSelectedGroupId(""); setSelectedTaskId(null); setSelectedAgentId(agent.id); setActiveTab("chat"); setTeammateNotice(""); }} className={`luma-teammate-nav-item w-full rounded-md px-2.5 py-2 text-left transition-colors ${selectedAgentId === agent.id ? "is-selected" : ""}`}>
              <TeammatePresenceRow agent={agent} presence={presence.get(agent.id)} unread={unreadAgents.has(agent.id)} />
            </button>
          ))}
          <button type="button" disabled={busy} onClick={openCreateDialog} className="luma-teammate-add-button"><span><PlusIcon /></span>Add teammate</button>
          <GroupList groups={groups} agents={agents} selectedId={selectedGroupId} onSelect={setSelectedGroupId} onCreated={(next, name) => { setGroups(next); setSelectedGroupId(next.find((group) => group.name === name)?.id ?? ""); }} />
        </div>
      </div>,
    );
    return () => onSidebarChange(null);
  }, [agents, busy, groups, onSidebarChange, openCreateDialog, presence, selectedAgentId, selectedGroupId, setGroups, teammateSearch, teammateSearchOpen, unreadAgents]);

  // Populate the settings drafts as soon as the selected teammate is known,
  // including when the ID was restored from storage before agents had loaded.
  const draftsLoadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedAgent) { draftsLoadedFor.current = null; return; }
    if (draftsLoadedFor.current === selectedAgent.id) return;
    draftsLoadedFor.current = selectedAgent.id;
    setAgentNameDraft(selectedAgent.name);
    setAgentDescriptionDraft(selectedAgent.description ?? "");
    setPersonalityDraft(selectedAgent.configuration.system_prompt);
    setSpecializationDraft(selectedAgent.configuration.specialization ?? "");
    setSkillsDraft(selectedAgent.configuration.skills.join(", "));
    setMascotDraft(selectedAgent.configuration.mascot || "auto");
    setConfigurationDraft(JSON.stringify(selectedAgent.configuration, null, 2));
    setModelProviderDraft(selectedAgent.configuration.provider ?? "");
    setModelNameDraft(selectedAgent.configuration.model ?? "");
    setModelEndpointDraft(selectedAgent.configuration.endpoint ?? "");
  }, [selectedAgent]);

  useEffect(() => {
    if (!selectedAgentId) {
      setRuntimeEvents([]);
      setRuntimeEventsLoadedAgentId(null);
      return;
    }
    let disposed = false;
    setRuntimeEventsLoadedAgentId(null);
    // Fetch incrementally: the core returns at most 1000 events per request,
    // oldest first, so always asking from the start would freeze the view on
    // the first 1000 events of a long-lived teammate.
    let sequence = 0;
    let events: RuntimeEvent[] = [];
    let loadedOnce = false;
    let inFlight = false;
    let again = false;
    const load = async () => {
      if (inFlight) { again = true; return; }
      inFlight = true;
      try {
        let changed = !loadedOnce;
        for (;;) {
          const batch = await window.luma.getRuntimeEvents(selectedAgentId, sequence);
          if (disposed) return;
          if (batch.length > 0) {
            events = events.concat(batch);
            sequence = batch[batch.length - 1].sequence;
            changed = true;
          }
          if (batch.length < 1000) break;
        }
        if (changed) {
          loadedOnce = true;
          setRuntimeEvents(events);
          setRuntimeEventsLoadedAgentId(selectedAgentId);
        }
        // A core without usage tracking rejects this; the panel then omits it.
        const summary = await window.luma.getUsageSummary(selectedAgentId).catch((): null => null);
        if (disposed) return;
        setUsageSummary(summary);
      } catch (reason) {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        inFlight = false;
        if (again && !disposed) { again = false; void load(); }
      }
    };
    setRuntimeEvents([]);
    setUsageSummary(null);
    void load();
    loadEventsRef.current = () => void load();
    const timer = window.setInterval(load, 15_000);
    return () => { disposed = true; loadEventsRef.current = () => undefined; window.clearInterval(timer); };
  }, [selectedAgentId]);

  async function perform(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try { await action(); await refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function saveAgentConfiguration(configuration: AgentConfiguration) {
    if (!selectedAgent) return;
    await window.luma.updateAgent({ id: selectedAgent.id, configuration });
    setConfigurationDraft(JSON.stringify(configuration, null, 2));
  }

  async function answerTaskQuestion(taskId: string, questionId: string, answer: string) {
    await perform(() => window.luma.answerTaskQuestion(taskId, questionId, answer));
  }

  async function runRichResponseAction(task: TaskRecord, prompt: string) {
    const agent = agents.find((item) => item.id === task.agent_id);
    if (!agent || agent.status === "paused" || agent.status === "stopped") {
      setError("This Teammate is paused or stopped. Resume it before using this interactive action.");
      return;
    }
    const request = prompt.trim();
    if (!request || request.length > 8_000 || sendingMessage) return;
    // On a reply the user didn't ask for (routine, teammate, unprompted or
    // delegated results), draft the button's text for them to read first.
    if (isBackgroundTask(task) || task.request === "" || task.title.startsWith("Continue: ")) {
      setChatPrompt(request);
      chatPromptRef.current?.focus();
      return;
    }
    setSendingMessage(true);
    setError(null);
    try {
      const created = await window.luma.createTask({
        agentId: agent.id,
        request,
        workspace: task.workspace || agent.configuration.workspace || workspacePath || undefined,
        conversationId: task.conversation_id,
      });
      setSelectedAgentId(agent.id);
      setSelectedTaskId(created.conversation_id === mainConversationId(agent.id) ? null : created.conversation_id);
      setSubmittingTaskId(created.id);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSendingMessage(false);
    }
  }

  function closeTaskRecovery() {
    setRecoveryTaskId(null);
    setRecoveryActions([]);
    setRecoveryAcknowledgement("");
    setRecoveryError("");
  }

  function toggleTaskRecovery(taskId: string, origin: "inbox" | "chat") {
    if (recoveryTaskId === taskId && recoveryOrigin === origin) closeTaskRecovery();
    else void inspectTaskRecovery(taskId, origin);
  }

  // Resume fails with a reason while a limit still applies. Review is only
  // needed when a tool action's outcome is unknown.
  function renderPausedActions(task: TaskRecord, origin: "inbox" | "chat") {
    return <>
      <div className="text-[12px] text-[var(--luma-text-muted)]">{task.error ?? "Paused."}</div>
      <div className="luma-inbox-actions">
        <button type="button" className="luma-inspector-action is-primary" disabled={busy} onClick={() => void perform(() => window.luma.retryTask(task.id))}>Resume</button>
        <button type="button" className="luma-inspector-action" disabled={recoveryLoading} onClick={() => toggleTaskRecovery(task.id, origin)}>{recoveryTaskId === task.id && recoveryOrigin === origin ? "Hide recovery" : "Review recovery"}</button>
        <button type="button" className="luma-inspector-action is-ghost" disabled={busy} onClick={() => void perform(() => window.luma.cancelTask(task.id))}>Cancel task</button>
      </div>
    </>;
  }

  function renderRecoveryPanel(taskId: string) {
    return <TaskRecoveryPanel
      actions={recoveryActions}
      loading={recoveryLoading}
      error={recoveryError}
      acknowledgement={recoveryAcknowledgement}
      busy={busy}
      onAcknowledgementChange={setRecoveryAcknowledgement}
      onReload={() => void inspectTaskRecovery(taskId, recoveryOrigin)}
      onReconcile={() => void perform(async () => {
        await window.luma.reconcileTaskActions(taskId, recoveryAcknowledgement.trim());
        setRecoveryActions(await window.luma.getTaskActions(taskId));
        setRecoveryAcknowledgement("");
      })}
      onRetry={() => void perform(() => window.luma.retryTask(taskId))}
      onClose={closeTaskRecovery}
    />;
  }

  async function inspectTaskRecovery(taskId: string, origin: "inbox" | "chat" = "inbox") {
    if (origin === "inbox") setInspectorTab("inbox");
    setRecoveryOrigin(origin);
    setRecoveryTaskId(taskId);
    setRecoveryActions([]);
    setRecoveryAcknowledgement("");
    setRecoveryError("");
    setRecoveryLoading(true);
    try {
      setRecoveryActions(await window.luma.getTaskActions(taskId));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setRecoveryError(message);
      setError(message);
    } finally {
      setRecoveryLoading(false);
    }
  }

  async function attachChatFiles() {
    setError(null);
    try {
      const selected = await window.luma.chooseChatAttachments();
      const next = [...chatAttachments, ...selected];
      const totalBytes = next.reduce((total, item) => total + new TextEncoder().encode(item.content).byteLength, 0);
      if (next.length > 8 || totalBytes > 4 * 1024 * 1024) {
        throw new Error("A teammate message can include up to 8 text files and 4 MiB of content.");
      }
      setChatAttachments(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  // Approvals and questions block work, so the Inbox filter never hides them.
  const inScope = (task: TaskRecord) => inboxScope === "all" || task.agent_id === selectedAgentId;
  const newestFirst = (left: TaskRecord, right: TaskRecord) => right.updated_at - left.updated_at;
  const inboxQuestions = tasks.filter((task) => task.status === "waiting_for_input").sort(newestFirst);
  const allFailures = tasks.filter((task) => (task.status === "failed" || task.status === "interrupted") && inScope(task)).sort(newestFirst);
  const inboxFailures = allFailures.filter((task) => !dismissed.has(task.id));
  const dismissedFailures = allFailures.filter((task) => dismissed.has(task.id));
  const inboxPaused = tasks.filter((task) => task.status === "paused" && inScope(task)).sort(newestFirst);
  const inboxCount = approvals.length + inboxQuestions.length + inboxPaused.length + inboxFailures.length;
  const showEachFailure = inboxFailures.length === 1 || failuresOpen || (recoveryOrigin === "inbox" && inboxFailures.some((task) => task.id === recoveryTaskId));
  const agentSchedules = schedules.filter((schedule) => schedule.agent_id === selectedAgentId);
  const inboxTask = (task: TaskRecord) => {
    const owner = agents.find((agent) => agent.id === task.agent_id);
    return <div key={task.id} className="luma-inspector-task is-attention is-stacked">
      <button type="button" className="block w-full text-left" onClick={() => { setSelectedAgentId(task.agent_id); setSelectedTaskId(task.conversation_id); setActiveTab("chat"); }}>
        <div className="luma-inspector-task-title">{task.title || task.request.slice(0, 64)}</div>
        <div className="luma-inspector-task-subtitle">{owner?.name ?? "Teammate"} · {statusLabel(task.status)} · {relativeTime(task.updated_at)}</div>
      </button>
      {task.status === "waiting_for_input" && <TaskQuestionCard task={task} name={agents.find((agent) => agent.id === task.agent_id)?.name ?? "A teammate"} busy={busy} onAnswer={answerTaskQuestion} />}
      {(task.status === "failed" || task.status === "interrupted") && <div className="luma-inbox-actions">
        <button type="button" className="luma-inspector-action" disabled={recoveryLoading} onClick={() => toggleTaskRecovery(task.id, "inbox")}>{recoveryTaskId === task.id && recoveryOrigin === "inbox" ? "Hide recovery" : "Review recovery"}</button>
        {/* An interrupted run may have actions to reconcile, so it can't be cleared away. */}
        {task.status === "failed" && <button type="button" className="luma-inspector-action is-ghost" onClick={() => dismiss([task.id])}>Dismiss</button>}
      </div>}
      {task.status === "paused" && renderPausedActions(task, "inbox")}
      {recoveryTaskId === task.id && recoveryOrigin === "inbox" && renderRecoveryPanel(task.id)}
    </div>;
  };

  return (
    <section className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--luma-bg)]" aria-label="Teammates">
        {error && <ErrorNotice error={error} variant="banner" onDismiss={() => setError(null)} />}

        {selectedGroup && <GroupChat key={selectedGroup.id} group={selectedGroup} agents={agents} sendWithEnter={sendWithEnter} onDeleted={(next) => { setGroups(next); setSelectedGroupId(""); }} />}
        <div className={selectedGroup ? "hidden" : "flex min-h-0 flex-1"}>
          <div className="luma-teammates-content flex min-h-0 flex-1 flex-col">
            {selectedAgent && activeTab === "chat" && <div className="luma-teammate-header flex shrink-0 items-center gap-3 px-6 py-2">
              <MascotAvatar seed={selectedAgent.name} mascot={selectedAgent.configuration.mascot} size={36} resting activity={sendingMessage ? "working" : activeComposerTask ? taskMascotActivity(activeComposerTask) : selectedAgent.status === "paused" || selectedAgent.status === "stopped" ? "sleeping" : "idle"} />
              <div className="min-w-0"><div className="text-[13px] font-semibold">{selectedAgent.name}</div><div className="truncate text-[12px] text-[var(--luma-text-muted)]" title={selectedAgent.description || undefined}>{selectedAgent.description || "Personal teammate"}</div></div>
              <span className="luma-activity-pill" data-status-color={titlebarStatus?.color ?? (selectedAgent.status === "active" ? "blue" : selectedAgent.status === "waiting" ? "amber" : selectedAgent.status === "stopped" ? "red" : "green")}><i />{titlebarStatus?.text ?? agentStatusLabel(selectedAgent.status)}</span>
              <div className="ml-auto flex items-center gap-1">
                {selectedAgent.status === "stopped" && <button type="button" disabled={busy} onClick={() => void perform(() => window.luma.setAgentStatus(selectedAgent.id, "idle"))} className="luma-btn-secondary">Enable</button>}
                {selectedAgent.status === "paused" && <button type="button" disabled={busy} onClick={() => void perform(() => window.luma.setAgentStatus(selectedAgent.id, "idle"))} className="luma-btn-secondary">Resume</button>}
                <button type="button" className="luma-btn-ghost luma-side-thread-button" disabled={busy} onClick={() => { setSelectedTaskId("__new__"); setActiveTab("chat"); setSubmittingTaskId(null); }} title={`Start a side thread (${window.luma.platform === "darwin" ? "⌘N" : "Ctrl+N"})`}><PlusIcon /> Side thread</button>
                <button type="button" className="luma-inspector-icon-button" onClick={() => setActiveTab("settings")} aria-label="Teammate settings" title="Teammate settings"><SettingsIcon /></button>
                <button type="button" className="luma-inspector-icon-button" onClick={() => setInspectorVisible((visible) => !visible)} aria-label={inspectorVisible ? "Hide tasks" : "Show tasks"} title={inspectorVisible ? "Hide tasks" : "Show tasks"}><PanelCloseIcon /></button>
              </div>
            </div>}
          <div data-settings-active={activeTab === "settings"} className={`luma-teammates-stage min-h-0 flex-1 overflow-hidden ${activeTab === "settings" ? "p-0" : "p-4"}`}>
            {!selectedAgent ? <div className="luma-stage-empty"><span className="luma-two-lights" aria-hidden="true"><i /><i /></span><h2>Pick someone to work with</h2><p>Choose a teammate from the left to pick up where you left off, or add a new one with its own identity and workspace.</p></div> : activeTab === "chat" ? (
              <div className="mx-auto flex h-full w-full max-w-[720px] flex-col">
                <div ref={teammateHistoryRef} key={selectedAgent.id} className="luma-teammate-history-transition min-h-0 flex-1 space-y-5 overflow-auto pb-5">
                  {teammateNotice && <div role="status" className="whitespace-pre-wrap rounded-md border border-[var(--luma-border)] px-3 py-2 text-[12px] leading-5 text-[var(--luma-text-secondary)]">{teammateNotice}</div>}
                  {inSideThread && <div className="flex items-center justify-between gap-3 rounded-md border border-[var(--luma-border)] px-3 py-1.5 text-[12px] text-[var(--luma-text-muted)]"><span>{openConversation === "__all__" ? "Full history" : "Side thread"}</span><button type="button" className="luma-btn-ghost" onClick={() => { setSelectedTaskId(null); setSubmittingTaskId(null); }}>Back to main chat</button></div>}
                  {visibleAgentTasks.length === 0 ? <div className="flex h-full flex-col items-center justify-center text-center"><MascotAvatar seed={selectedAgent.name} mascot={selectedAgent.configuration.mascot} size={96} resting /><h3 className="mt-4 text-[16px] font-semibold">{inSideThread ? `Side thread with ${selectedAgent.name}` : `Chat with ${selectedAgent.name}`}</h3><p className="mt-1 max-w-sm text-[12px] leading-6 text-[var(--luma-text-muted)]">{inSideThread ? "Keep a separate topic here. It doesn't carry into the main chat." : `This is your ongoing conversation. ${selectedAgent.name} picks up where you left off.`}</p></div> : visibleAgentTasks.slice().reverse().map((task) => {
                    // A run nobody asked for in words continues the reply above it.
                    const continues = task.request === "" && !isBackgroundTask(task) && !peerSender(task, agents);
                    const timeline = taskTimeline(task.id);
                    const background = isBackgroundTask(task);
                    // A routine that found nothing worth saying stays out of the chat.
                    const reply = timeline.map((segment) => segment.kind === "text" ? segment.content : "").join("").trim().replace(/\.$/, "");
                    // Another Teammate's message stays visible even when it needs no reply.
                    const sender = peerSender(task, agents);
                    const silent = background && reply === SILENT_REPLY;
                    if (silent && !sender) return null;
                    const hasAnswer = timeline.some((segment) => segment.kind === "text");
                    const activity = taskMascotActivity(task);
                    return <article key={task.id} className="space-y-3" data-continues={continues || undefined}>
                      {sender ? <div className="rounded-md border border-[var(--luma-border)] px-3 py-2"><div className="mb-1 text-[11.5px] font-semibold text-[var(--luma-text-muted)]">From {sender}{silent ? " · no reply needed" : ""}</div><p className="whitespace-pre-wrap break-words text-[12px] leading-6">{task.request}</p></div>
                        : background && <div className="text-center text-[11.5px] text-[var(--luma-text-muted)]">Routine · {task.title}</div>}
                      {!background && task.request !== "" && <div className="luma-teammate-user-row flex w-full justify-end"><MessageTime seconds={task.created_at} /><div className="luma-teammate-user-message px-3 py-2" aria-label="You"><p className="whitespace-pre-wrap break-words text-[12px] leading-6">{task.request}</p></div></div>}
                      {!silent && <div className="luma-teammate-assistant-message flex items-start gap-3"><MascotAvatar seed={selectedAgent.name} mascot={selectedAgent.configuration.mascot} size={30} activity={activity} /><div className="min-w-0 flex-1 pt-0.5"><div className="mb-1 flex items-center gap-2 text-[11.5px] font-semibold text-[var(--luma-text-muted)]">{selectedAgent.name}<span className="font-normal normal-case tracking-normal">{task.parent_task_id ? "· delegated" : ""} {task.status === "running" ? "· working" : task.status === "queued" ? "· queued" : task.status === "waiting_for_approval" ? "· needs approval" : task.status === "waiting_for_input" ? "· needs your answer" : ""}</span><MessageTime seconds={task.updated_at} /></div><div className="luma-teammate-assistant-bubble space-y-2">
                        {timeline.map((segment) => segment.kind === "tools" ? (
                          <details key={segment.id} className="luma-tool-group luma-task-tool-group">
                            <summary className="luma-tool-group-trigger">
                              <svg className="luma-tool-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
                              <span>{summarizeActivity(segment.tools, task.status === "running" && segment === timeline[timeline.length - 1])}</span>
                              <span className="luma-tool-group-count">{segment.tools.length} {segment.tools.length === 1 ? "step" : "steps"}</span>
                            </summary>
                            <div className="space-y-2"><EditedFilesList tools={segment.tools} /><ToolCallList tools={segment.tools} /></div>
                          </details>
                        ) : segment.kind === "handoff" ? <div key={segment.id} className="rounded-md border border-[var(--luma-border)] px-2.5 py-2 text-[12px]"><div className="mb-1 text-[11.5px] font-semibold text-[var(--luma-text-muted)]">To {segment.to}</div><p className="whitespace-pre-wrap break-words leading-5">{segment.content}</p></div> : segment.kind === "user" ? <div key={segment.id} className="luma-teammate-user-row flex w-full justify-end"><div className="luma-teammate-user-message px-3 py-2" aria-label="You">{!segment.delivered && <div className="mb-1 text-[11.5px] font-semibold text-[var(--luma-text-muted)]">{["queued", "running", "waiting_for_approval"].includes(task.status) ? "Sending" : "Not delivered"}</div>}<p className="whitespace-pre-wrap break-words text-[12px] leading-6">{segment.content}</p></div></div> : <ReplyBubbles key={segment.id} id={`${task.id}:${segment.id}`} content={segment.content} animate={task.updated_at > historyOpenedAt.current} render={(chunk) => <RichResponse content={chunk} onAction={(prompt) => void runRichResponseAction(task, prompt)} />} />)}
                        {task.status === "running" && timeline.length > 0 && timeline[timeline.length - 1].kind !== "text" && <TypingBubble />}
                        <TaskQuestionCard task={task} name={selectedAgent.name} busy={busy} onAnswer={answerTaskQuestion} />
                        {approvals.filter((approval) => approval.task_id === task.id || tasks.some((child) => child.id === approval.task_id && child.parent_task_id === task.id)).map((approval) => <ApprovalCard key={approval.id} approval={approval} teammate={agents.find((agent) => agent.id === approval.agent_id)?.name ?? "A teammate"} busy={busy} onResolve={(allowed) => void perform(() => window.luma.resolveApproval(approval.id, allowed))} />)}
                        {!hasAnswer && timeline.length === 0 && task.status === "failed" && <TeammateFailure error={task.error} onChangeModel={() => setModelPickerOpen(true)} />}
                        {!hasAnswer && timeline.length === 0 && (task.status === "running" || task.status === "queued") && !task.error && <TypingBubble label={task.status === "queued" ? "Queued" : "Typing"} />}
                        {!hasAnswer && timeline.length === 0 && task.status !== "waiting_for_input" && task.status !== "failed" && task.status !== "paused" && !((task.status === "running" || task.status === "queued") && !task.error) && <div className="text-[12px] text-[var(--luma-text-muted)]">{task.status === "completed" ? "No text response was recorded for this task." : task.error ?? (task.status === "cancelled" ? "Cancelled." : "Thinking…")}</div>}
                        {task.status === "failed" || task.status === "interrupted" ? <button type="button" disabled={recoveryLoading} onClick={() => toggleTaskRecovery(task.id, "chat")} className="luma-btn-ghost mt-2">{recoveryTaskId === task.id && recoveryOrigin === "chat" ? "Hide recovery" : "Review recovery"}</button> : null}
                        {task.status === "paused" && renderPausedActions(task, "chat")}
                        {recoveryTaskId === task.id && recoveryOrigin === "chat" && renderRecoveryPanel(task.id)}
                      </div></div></div>}
                      {tasks.filter((child) => child.parent_task_id === task.id).length > 0 && <div className="ml-12 space-y-1.5 border-l border-[var(--luma-border)] pl-3">
                        <div className="text-[11.5px] font-semibold text-[var(--luma-text-muted)]">Delegated work</div>
                        {tasks.filter((child) => child.parent_task_id === task.id).map((child) => {
                          const target = agents.find((agent) => agent.id === child.agent_id);
                          return <button key={child.id} type="button" onClick={() => {
                            setSelectedAgentId(child.agent_id);
                            setSelectedTaskId(child.conversation_id);
                            setActiveTab("chat");
                          }} className="flex w-full items-center gap-2 rounded-md border border-[var(--luma-border)] px-2.5 py-2 text-left hover:bg-[var(--luma-surface-hover)]">
                            <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--luma-text-secondary)]">{target?.name ?? "Teammate"} · {child.title}</span>
                            <span className="shrink-0 text-[11.5px] text-[var(--luma-text-muted)]">{statusLabel(child.status)}</span>
                          </button>;
                        })}
                      </div>}
                      {timeline.some((segment) => segment.kind === "tools" && editedToolFiles(segment.tools).length > 0) && <div className="flex justify-end"><button type="button" onClick={() => {
                        const response = timeline.filter((segment): segment is Extract<TeammateTimelineSegment, { kind: "text" }> => segment.kind === "text").map((segment) => segment.content).join("\n\n");
                        onHandoffToCode(`Continue this work in Code mode.\n\nOriginal task:\n${task.request}${response ? `\n\nTeammate response so far:\n${response}` : ""}\n\nReview the workspace and decide the next steps before making changes.`);
                      }} className="luma-handoff-to-code">Open in Code <span aria-hidden="true">↗</span></button></div>}
                    </article>;
                  })}
                </div>
                <VoiceStrip voice={voice} onOpenVoiceSettings={() => window.dispatchEvent(new Event("luma:open-voice-settings"))} />
                <form className="luma-teammate-composer relative shrink-0" onSubmit={(event) => {
                  event.preventDefault();
                  const text = chatPrompt.trim() || (chatAttachments.length ? "Please inspect the attached files." : "");
                  if (!text || busy) return;
                  // A single "/word" is always a command (unknown ones get a hint) and is never sent as a task.
                  if (chatAttachments.length === 0 && /^\/[a-z][a-z-]*$/i.test(text)) { void runTeammateCommand(text); return; }
                  const routing = routeTeammateMentions(text, agents);
                  const mentionedAgents = routing.destinations;
                  const destinations = mentionedAgents.length ? mentionedAgents : [selectedAgent];
                  if (destinations.some((agent) => agent.status === "stopped" || agent.status === "paused")) {
                    setError("A referenced teammate is paused or stopped. Resume it before routing this task.");
                    return;
                  }
                  if (!mentionedAgents.length && (selectedAgent.status === "stopped" || selectedAgent.status === "paused")) return;
                  setSendingMessage(true);
                  if (!mentionedAgents.length && steerableTask) {
                    const message = formatChatPrompt(text, chatAttachments);
                    const questionId = (steerableTask.checkpoint as { question_id?: unknown } | null)?.question_id;
                    void perform(async () => {
                      if (steerableTask.status === "waiting_for_input" && typeof questionId === "string") await window.luma.answerTaskQuestion(steerableTask.id, questionId, message);
                      else await window.luma.steerTask(steerableTask.id, message);
                      setChatPrompt("");
                      setChatAttachments([]);
                      setTeammateNotice("");
                    }).finally(() => setSendingMessage(false));
                    return;
                  }
                  void perform(async () => {
                    const routedText = routing.prompt;
                    if (!routedText) throw new Error("Add a task description after the teammate mention.");
                    const createdTasks: TaskRecord[] = [];
                    // Another Teammate's main chat (reachable through delegated work) can't be replied into.
                    const sideThread = inSideThread && openConversation !== "__all__" && (openConversation === "__new__" || !openConversation.startsWith("conversation_main_"));
                    for (const agent of destinations) {
                      const replyingHere = sideThread && destinations.length === 1 && agent.id === selectedAgent.id;
                      const conversationId = !replyingHere ? mainConversationId(agent.id) : openConversation === "__new__" ? undefined : openConversation;
                      createdTasks.push(await window.luma.createTask({ agentId: agent.id, request: formatChatPrompt(routedText, chatAttachments), workspace: agent.configuration.workspace || workspacePath || undefined, conversationId }));
                    }
                    const created = createdTasks[0];
                    if (mentionedAgents.length) setSelectedAgentId(destinations[0].id);
                    setSelectedTaskId(created.conversation_id === mainConversationId(created.agent_id) ? null : created.conversation_id);
                    setSubmittingTaskId(created.id);
                    setChatPrompt("");
                    setChatAttachments([]);
                    setTeammateNotice("");
                  }).finally(() => setSendingMessage(false));
                }}>
                  {chatAttachments.length > 0 && <div className="mb-2 flex flex-wrap gap-1.5">{chatAttachments.map((attachment, index) => <span key={`${attachment.name}-${index}`} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-[var(--luma-border)] px-2 py-1 text-[11.5px] text-[var(--luma-text-secondary)]"><span className="max-w-56 truncate">{attachment.name}</span><button type="button" aria-label={`Remove ${attachment.name}`} onClick={() => setChatAttachments((items) => items.filter((_, itemIndex) => itemIndex !== index))} className="text-[var(--luma-text-muted)] hover:text-[var(--luma-text)]">×</button></span>)}</div>}
                  <SuggestionMenu items={teammateSlashMatches.map((item) => ({ id: item.command, label: item.command, detail: item.description }))} activeIndex={activeSlashIndex} onActiveChange={setActiveSlashIndex} onPick={(item) => setChatPrompt(`${item.label} `)} ariaLabel="Teammates commands" typed={chatPrompt} idPrefix="teammate-command" />
                  <SuggestionMenu heading="Assign this task to a teammate" items={mentionMatches.map((agent) => ({ id: agent.id, label: `@${agent.name}`, detail: agent.description || "Teammate", leading: <MascotAvatar seed={agent.name} mascot={agent.configuration.mascot} size={22} /> }))} activeIndex={activeMentionIndex} onActiveChange={setActiveMentionIndex} onPick={(item) => { const agent = mentionMatches.find((candidate) => candidate.id === item.id); if (agent) chooseMention(agent); }} ariaLabel="Assign task to teammate" typed={`@${mentionQuery ?? ""}`} idPrefix="teammate-mention" />
                  <div className="luma-teammate-composer-row flex items-center gap-2">
                    <button type="button" aria-label="Attach files" title="Attach text files" disabled={busy || (!hasMentionRoute && (selectedAgent.status === "stopped" || selectedAgent.status === "paused"))} onClick={() => void attachChatFiles()} className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--luma-text-secondary)] hover:bg-[var(--luma-surface-hover)] hover:text-[var(--luma-text)] disabled:opacity-40"><PlusIcon /></button>
                    <button type="button" aria-label="Route to a teammate" title="Route this task to another teammate" disabled={busy} onClick={() => { setChatPrompt((value) => `${value}${value && !value.endsWith(" ") ? " " : ""}@`); chatPromptRef.current?.focus(); }} className="luma-mention-button">@</button>
                    <PromptInput inputRef={chatPromptRef} mentions={agents.map((agent) => agent.name)} ariaLabel={`Message ${selectedAgent.name}`} value={chatPrompt} onChange={(value) => { setChatPrompt(value); setSuggestionsDismissed(false); setActiveMentionIndex(0); setActiveSlashIndex(0); }} onKeyDown={(event) => {
                      const move = (count: number, current: number, setter: (value: number) => void) => {
                        if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(event.key) || count === 0) return false;
                        event.preventDefault(); const direction = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1;
                        setter((current + direction + count) % count); return true;
                      };
                      if (teammateSlashMatches.length && move(teammateSlashMatches.length, activeSlashIndex, setActiveSlashIndex)) return;
                      if (mentionMatches.length && move(mentionMatches.length, activeMentionIndex, setActiveMentionIndex)) return;
                      if (event.key === "Escape" && (teammateSlashMatches.length || mentionMatches.length)) {
                        event.preventDefault();
                        setSuggestionsDismissed(true);
                        return;
                      }
                      if (isSendKey(event, sendWithEnter)) {
                        event.preventDefault();
                        const exactCommand = TEAMMATE_SLASH_COMMANDS.find((item) => item.command === chatPrompt.trim().toLowerCase());
                        if (exactCommand) { void runTeammateCommand(exactCommand.command); return; }
                        if (mentionMatches.length && mentionQuery !== undefined) { chooseMention(mentionMatches[activeMentionIndex] ?? mentionMatches[0]); return; }
                        if (teammateSlashMatches.length && chatPrompt.trim() !== teammateSlashMatches[activeSlashIndex]?.command) { setChatPrompt(`${teammateSlashMatches[activeSlashIndex]?.command ?? teammateSlashMatches[0].command} `); return; }
                        event.currentTarget.form?.requestSubmit();
                      }
                    }} placeholder={steerableTask?.status === "waiting_for_input" ? `Answer ${selectedAgent.name} in your own words…` : steerableTask ? `Add something while ${selectedAgent.name} works…` : `Message ${selectedAgent.name}…`} maxHeight={88} />
                    <TeammateModelDropdown key={`${selectedAgent.id}:${selectedAgent.configuration.provider}:${selectedAgent.configuration.endpoint}`} agent={selectedAgent} onChanged={() => void refresh()} onOpenAdvanced={() => setModelPickerOpen(true)} />
                    <ComposerQuickSettings sendWithEnter={sendWithEnter} onSendWithEnterChange={onSendWithEnterChange} autoScrollToLatest={autoScrollToLatest} onAutoScrollToLatestChange={onAutoScrollToLatestChange} showToolActivity={showToolActivity} onShowToolActivityChange={onShowToolActivityChange} onOpenSettings={onOpenSettings} showCodeOptions={false} />
                    <button
                      type="button"
                      className="luma-teammate-auto-mode"
                      aria-label="Auto mode"
                      aria-pressed={selectedAgent.configuration.auto_mode === true}
                      title={selectedAgent.configuration.auto_mode ? `Auto mode is on: ${selectedAgent.name} runs shell commands judged safe without asking. Click to turn off.` : `Auto mode: let ${selectedAgent.name} run shell commands judged safe without asking. Everything else still asks.`}
                      disabled={busy}
                      onClick={() => void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, auto_mode: !selectedAgent.configuration.auto_mode }))}
                    ><FastForwardIcon /></button>
                    <span className="luma-teammate-composer-shortcut">{sendHint(sendWithEnter)}</span>
                    {activeComposerTaskId && !hasMentionRoute && <button type="button" aria-label="Stop current task" title="Stop current task" disabled={busy || stoppingTaskId === activeComposerTaskId || cancellingTasks.includes(activeComposerTaskId)} onClick={() => {
                      const taskId = activeComposerTaskId;
                      setStoppingTaskId(taskId);
                      void perform(async () => {
                        await window.luma.cancelTask(taskId);
                        setCancellingTasks((current) => current.includes(taskId) ? current : [...current, taskId]);
                        await refresh();
                      }).finally(() => setStoppingTaskId(null));
                    }} className="luma-teammate-stop h-7 w-7 shrink-0" ><StopIcon /></button>}
                    {chatPrompt.trim() || chatAttachments.length > 0 ? (
                    <button type="submit" aria-label="Send message" title={hasMentionRoute ? "Route task to mentioned teammate(s)" : "Send message"} disabled={busy || sendingMessage || (!chatPrompt.trim() && chatAttachments.length === 0) || (!hasMentionRoute && (selectedAgent.status === "stopped" || selectedAgent.status === "paused"))} className="luma-teammate-send h-7 w-7 shrink-0"><SendIcon /></button>
                    ) : voice.active ? (
                      <button type="button" aria-label="End voice mode" title="End voice mode" onClick={() => void voice.stop()} className="luma-teammate-send h-7 w-7 shrink-0"><StopIcon /></button>
                    ) : (
                      <button type="button" aria-label="Voice mode" title={`Talk with ${selectedAgent.name}`} disabled={busy || voice.starting || selectedAgent.status === "stopped" || selectedAgent.status === "paused"} onClick={() => void voice.start()} className="luma-teammate-send h-7 w-7 shrink-0"><VoiceIcon size={15} /></button>
                    )}
                  </div>
                </form>
              </div>
            ) : (
              <div className="luma-teammate-settings" data-settings-tab={settingsSection}>
                <header className="luma-teammate-settings-header">
                  <div className="luma-teammate-settings-person">
                    <MascotAvatar seed={selectedAgent.name} mascot={selectedAgent.configuration.mascot} size={44} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-[15px] font-semibold">{selectedAgent.name}</h3><span className="luma-settings-status" data-status={selectedAgent.status}>{agentStatusLabel(selectedAgent.status)}</span></div>
                      <p>Updated {new Date(selectedAgent.updated_at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</p>
                    </div>
                  </div>
                  <div className="luma-teammate-settings-actions">
                    {selectedAgent.status === "paused" || selectedAgent.status === "stopped" ? <button type="button" disabled={busy} onClick={() => void perform(() => window.luma.setAgentStatus(selectedAgent.id, "idle"))} className="luma-btn-ghost">{selectedAgent.status === "stopped" ? "Enable" : "Resume"}</button> : <button type="button" disabled={busy || selectedAgent.status === "active" || selectedAgent.status === "waiting"} onClick={() => void perform(() => window.luma.setAgentStatus(selectedAgent.id, "paused"))} className="luma-btn-ghost">Pause</button>}
                    <button type="button" disabled={busy || selectedAgent.status === "stopped" || selectedAgent.status === "active" || selectedAgent.status === "waiting"} onClick={() => { const agent = selectedAgent; void confirmAction(`Stop ${agent.name}?`, { confirmLabel: "Stop", danger: true }).then((confirmed) => { if (confirmed) void perform(() => window.luma.setAgentStatus(agent.id, "stopped")); }); }} className="luma-btn-ghost danger">Stop</button>
                    {selectedAgent.id !== "agent_global" && <button type="button" disabled={busy} onClick={() => { const agent = selectedAgent; void confirmAction(`Delete ${agent.name}? Completed task history, schedules, approvals and agent-scoped memory will be deleted. Cancel active tasks first.`, { confirmLabel: "Delete", danger: true }).then((confirmed) => { if (confirmed) void perform(async () => { await window.luma.deleteAgent(agent.id); }); }); }} className="luma-btn-ghost danger">Delete teammate</button>}
                  </div>
                </header>

                <div className="luma-teammate-settings-layout">
                  <nav className="luma-teammate-settings-nav" aria-label="Teammate settings sections">
                    {([
                      ["general", "General", "Identity and appearance"],
                      ["model", "Model", "Provider and inference"],
                      ["instructions", "Instructions", "Role and behavior"],
                      ["access", "Tools & access", "Skills and permissions"],
                      ["memory", "Memory", "Saved context"],
                      ["automation", "Automation", "Schedules and triggers"],
                      ["advanced", "Advanced", "Raw configuration"],
                    ] as const).map(([section, label, hint]) => <button key={section} type="button" aria-current={settingsSection === section ? "page" : undefined} aria-pressed={settingsSection === section} data-active={settingsSection === section} onClick={() => setSettingsSection(section)} title={hint}><span>{label}</span></button>)}
                  </nav>

                  <div className="luma-teammate-settings-content" key={`${selectedAgent.id}-${settingsSection}`}>
                    <section data-settings-section="general" className="luma-settings-section">
                      <div className="luma-settings-section-heading"><div><h2>General</h2><p>The name and presence people see when working with this teammate.</p></div></div>
                      <div className="luma-settings-form-grid">
                        <label>Name<input value={agentNameDraft} onChange={(event) => setAgentNameDraft(event.target.value)} maxLength={120} className="luma-input" /></label>
                        <label>Description<input value={agentDescriptionDraft} onChange={(event) => setAgentDescriptionDraft(event.target.value)} maxLength={500} className="luma-input" placeholder="What is this teammate responsible for?" /></label>
                      </div>
                      <div className="luma-settings-save-row"><button type="button" disabled={busy || !agentNameDraft.trim() || (agentNameDraft.trim() === selectedAgent.name && agentDescriptionDraft.trim() === (selectedAgent.description ?? ""))} onClick={() => void perform(async () => { await window.luma.updateAgent({ id: selectedAgent.id, name: agentNameDraft.trim(), description: agentDescriptionDraft.trim() || null }); })} className="luma-btn-primary">Save changes</button></div>
                      <div className="luma-settings-divider" />
                      <div className="luma-settings-subheading"><h3>Appearance</h3></div>
                      <div className="luma-settings-appearance"><MascotAvatar seed={selectedAgent.name} mascot={mascotDraft} size={64} label={`${selectedAgent.name} mascot preview`} resting /><MascotCustomizer compact value={mascotDraft} seed={selectedAgent.name} onChange={setMascotDraft} /></div>
                      <div className="luma-settings-save-row"><button type="button" disabled={busy || mascotDraft === selectedAgent.configuration.mascot} onClick={() => void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, mascot: mascotDraft }))} className="luma-btn-secondary">Save appearance</button></div>
                    </section>

                    <section data-settings-section="model" className="luma-settings-section">
                      <div className="luma-settings-section-heading"><div><h2>Model</h2><p>Choose a model override for this teammate. Empty values inherit the global model.</p></div></div>
                      <div className="luma-settings-model-choice"><div><strong>{modelNameDraft || "Default model"}</strong><p>{modelProviderDraft || "Inherited provider"}{modelEndpointDraft ? ` · ${modelEndpointDraft}` : " · Using global endpoint"}</p></div><button type="button" onClick={() => setModelPickerOpen(true)} className="luma-btn-secondary">Choose model…</button></div>
                      <div className="luma-settings-inherit-note"><span className="luma-settings-inherit-mark">↳</span><div><strong>{modelProviderDraft || modelNameDraft || modelEndpointDraft ? "Custom model configuration" : "Using your default model"}</strong><p>{modelProviderDraft || modelNameDraft || modelEndpointDraft ? "One or more values override the global model configuration." : "This teammate uses the provider and model set in Settings."}</p></div><button type="button" className="luma-inspector-action is-ghost" disabled={busy || (!modelProviderDraft && !modelNameDraft && !modelEndpointDraft)} onClick={() => { setModelProviderDraft(""); setModelNameDraft(""); setModelEndpointDraft(""); void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, provider: null, model: null, endpoint: null })); }}>Reset overrides</button></div>
                      <div className="luma-settings-form-grid">
                        <label>Provider ID<input value={modelProviderDraft} onChange={(event) => setModelProviderDraft(event.target.value)} className="luma-input" placeholder="Inherit global provider" /></label>
                        <label>Model ID<input value={modelNameDraft} onChange={(event) => setModelNameDraft(event.target.value)} className="luma-input" placeholder="Inherit global model" /></label>
                        <label className="luma-settings-full-field">API endpoint<input value={modelEndpointDraft} onChange={(event) => setModelEndpointDraft(event.target.value)} className="luma-input" placeholder="Inherit global endpoint" /></label>
                      </div>
                      <div className="luma-settings-save-row"><span>Provider and model IDs must be supported by your configured runtime.</span><button type="button" disabled={busy || (modelProviderDraft === (selectedAgent.configuration.provider ?? "") && modelNameDraft === (selectedAgent.configuration.model ?? "") && modelEndpointDraft === (selectedAgent.configuration.endpoint ?? ""))} onClick={() => void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, provider: modelProviderDraft.trim() || null, model: modelNameDraft.trim() || null, endpoint: modelEndpointDraft.trim() || null }))} className="luma-btn-primary">Save model settings</button></div>
                      <BudgetSettings key={selectedAgent.id} configuration={selectedAgent.configuration} busy={busy} onSave={(configuration) => void perform(() => saveAgentConfiguration(configuration))} />
                    </section>

                    <section data-settings-section="instructions" className="luma-settings-section">
                      <div className="luma-settings-section-heading"><div><h2>Instructions</h2><p>Give this teammate a clear area of responsibility and guidance for how it should work.</p></div></div>
                      <label className="luma-settings-field">Specialization<input list="luma-specialization-presets" value={specializationDraft} onChange={(event) => setSpecializationDraft(event.target.value)} className="luma-input" placeholder="e.g. Graphics engineer, security reviewer" /></label>
                      <label className="luma-settings-field">System instructions<textarea value={personalityDraft} onChange={(event) => setPersonalityDraft(event.target.value)} rows={12} className="luma-input luma-settings-instructions" placeholder="Describe the teammate's role, working style, constraints, and communication preferences…" /></label>
                      <div className="luma-settings-save-row"><span>These instructions are included when the teammate works on a task.</span><button type="button" disabled={busy || (specializationDraft.trim() === (selectedAgent.configuration.specialization ?? "") && personalityDraft === selectedAgent.configuration.system_prompt)} onClick={() => void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, specialization: specializationDraft.trim() || null, system_prompt: personalityDraft }))} className="luma-btn-primary">Save instructions</button></div>
                    </section>

                    <section data-settings-section="access" className="luma-settings-section">
                      <div className="luma-settings-section-heading"><div><h2>Tools & access</h2><p>Control what this teammate can use and where it is allowed to work.</p></div></div>
                      <div className="luma-settings-toggle-row"><div><strong>Use shared skills, memory and connectors</strong><p>Share what you've set up for Luma with this teammate.</p></div><input type="checkbox" checked={selectedAgent.configuration.use_global_context} onChange={(event) => void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, use_global_context: event.target.checked, ...(event.target.checked ? { skills: [] } : {}) }))} aria-label="Use shared skills, memory and connectors" /></div>
                      {selectedAgent.configuration.use_global_context && <div className="luma-settings-inherit-note"><span className="luma-settings-inherit-mark">↳</span><div><strong>Shared with every teammate</strong><p>Skills, memory, and connectors are shared. Turn inheritance off to assign skills independently.</p></div></div>}
                      <div className="luma-settings-toggle-row"><div><strong>Internet access</strong><p>Allow web search and fetching public webpages. External changes still require approval.</p></div><input type="checkbox" checked={selectedAgent.configuration.network_access ?? true} onChange={(event) => { const enabled = event.target.checked; void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, network_access: enabled, permissions: { ...selectedAgent.configuration.permissions, allow_network: enabled } })); }} aria-label="Internet access" /></div>
                      {!selectedAgent.configuration.use_global_context && <label className="luma-settings-field">Assigned skills <input value={skillsDraft} onChange={(event) => setSkillsDraft(event.target.value)} className="luma-input" placeholder="research, writing, planning" /><small>Separate skill names with commas. Installed skills are discovered by the runtime.</small></label>}
                      <div className="luma-settings-save-row"><span>Tool allowlists, workspace grants, and execution limits are available in Advanced.</span><button type="button" disabled={busy || (selectedAgent.configuration.use_global_context ? selectedAgent.configuration.skills.length === 0 : skillsDraft === selectedAgent.configuration.skills.join(", "))} onClick={() => void perform(() => saveAgentConfiguration({ ...selectedAgent.configuration, skills: selectedAgent.configuration.use_global_context ? [] : [...new Set(skillsDraft.split(",").map((skill) => skill.trim()).filter(Boolean))] }))} className="luma-btn-secondary">Save skills</button></div>
                      {approvals.filter((approval) => approval.agent_id === selectedAgent.id).length > 0 && <div className="luma-settings-approvals"><div className="luma-settings-subheading"><h3>Pending approvals</h3><p>Actions waiting for your decision.</p></div>{approvals.filter((approval) => approval.agent_id === selectedAgent.id).map((approval) => <div key={approval.id} className="luma-settings-approval"><div><strong>{approvalSentence(selectedAgent.name, approval.tool, approval.arguments)}</strong><details className="luma-approval-args"><summary>Details</summary><pre>{approval.arguments}</pre></details></div><div><button type="button" className="luma-inspector-action" disabled={busy} onClick={() => void perform(() => window.luma.resolveApproval(approval.id, false))}>Deny</button><button type="button" className="luma-inspector-action is-primary" disabled={busy} onClick={() => void perform(() => window.luma.resolveApproval(approval.id, true))}>Approve</button></div></div>)}</div>}
                    </section>

                    <section data-settings-section="memory" className="luma-settings-section">
                      <div className="luma-settings-section-heading"><div><h2>Memory</h2><p>Facts and preferences available to this teammate in future work.</p></div></div>
                      <div className="luma-settings-memory-composer"><label>Save memory to<select value={memoryScope} onChange={(event) => setMemoryScope(event.target.value as MemoryScope)} className="luma-input"><option value="agent">This teammate</option><option value="user">Shared user memory</option><option value="project">Current workspace</option></select></label><label>Memory<textarea value={memoryContent} onChange={(event) => setMemoryContent(event.target.value)} rows={3} placeholder="A preference, project decision, or useful fact…" className="luma-input" /></label><div className="luma-settings-save-row"><span>{memoryEntries.length} saved {memoryEntries.length === 1 ? "entry" : "entries"}</span><button type="button" disabled={busy || !memoryContent.trim() || (memoryScope === "project" && !workspacePath)} onClick={() => void perform(async () => { const scopeId = memoryScope === "agent" ? selectedAgent.id : memoryScope === "user" ? "default" : workspacePath; await window.luma.addMemory(memoryScope, scopeId, memoryContent.trim()); setMemoryContent(""); setMemoryRevision((revision) => revision + 1); })} className="luma-btn-primary">Save memory</button></div></div>
                      <div className="luma-settings-memory-list">{memoryEntries.map((entry) => <div key={entry.id}><p>{entry.content}</p><small>{MEMORY_SCOPE_LABELS[entry.scope] ?? entry.scope} · {new Date(entry.updated_at * 1000).toLocaleDateString()}</small><button type="button" className="luma-inspector-action is-ghost is-danger" disabled={busy} onClick={() => void perform(async () => { await window.luma.deleteMemory(entry.id); setMemoryRevision((revision) => revision + 1); })}>Delete</button></div>)}{memoryLoading && <p className="luma-settings-empty">Loading memory…</p>}{!memoryLoading && memoryEntries.length === 0 && <p className="luma-settings-empty">No memory saved here yet.</p>}</div>
                    </section>

                    <section data-settings-section="automation" className="luma-settings-section">
                      <div className="luma-settings-section-heading"><div><h2>Automation</h2><p>Let this teammate run recurring work or respond to events.</p></div></div>
                      <NotificationSettings agentId={selectedAgent.id} name={selectedAgent.name} />
                      <div className="luma-settings-subheading"><h3>Check-ins</h3><p>One lead Teammate looks in on weekdays at 09:00 and 14:00, and only writes when there’s something you’d want to know. Each check-in uses your model.</p></div>
                      <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" disabled={busy} checked={schedules.some((schedule) => schedule.id === LEAD_CHECK_IN_SCHEDULE_ID && schedule.agent_id === selectedAgent.id && schedule.enabled)} onChange={(event) => void perform(() => window.luma.setLeadCheckIn(event.target.checked ? selectedAgent.id : null))} /> Make {selectedAgent.name} your lead and check in with me</label>
                      <div className="luma-settings-subheading"><h3>Recurring schedule</h3><p>Run a task at a regular interval.</p></div>
                      <div className="luma-settings-form-grid"><label>Schedule name<input value={scheduleTitle} onChange={(event) => setScheduleTitle(event.target.value)} maxLength={120} className="luma-input" /></label><label>Repeat every (hours)<input type="number" min={1} max={8760} step={1} value={scheduleIntervalHours} onChange={(event) => setScheduleIntervalHours(event.target.value)} className="luma-input" /></label><label className="luma-settings-full-field">Task prompt<textarea value={schedulePrompt} onChange={(event) => setSchedulePrompt(event.target.value)} rows={3} className="luma-input" placeholder="What should this teammate repeat?" /></label></div>
                      <div className="luma-settings-save-row"><span>Choose an interval between 1 hour and 1 year.</span><button type="button" disabled={busy || !schedulePrompt.trim() || !scheduleTitle.trim() || !Number.isInteger(Number(scheduleIntervalHours)) || Number(scheduleIntervalHours) < 1 || Number(scheduleIntervalHours) > 8760} onClick={() => void perform(async () => { await window.luma.createSchedule({ agentId: selectedAgent.id, title: scheduleTitle.trim(), prompt: schedulePrompt.trim(), everySeconds: Number(scheduleIntervalHours) * 3600 }); setSchedulePrompt(""); })} className="luma-btn-primary">Create schedule</button></div>
                      <div className="luma-settings-record-list">{schedules.filter((schedule) => schedule.agent_id === selectedAgent.id).map((schedule) => <div key={schedule.id}><span><strong>{schedule.title}</strong><small>{describeSchedule(schedule)} · {schedule.enabled ? `Next ${new Date(schedule.next_run_at * 1000).toLocaleString()}` : "Paused"}</small></span><button type="button" className="luma-inspector-action is-ghost" disabled={busy} onClick={() => void perform(() => window.luma.setScheduleEnabled(schedule.id, !schedule.enabled))}>{schedule.enabled ? "Pause" : "Resume"}</button><button type="button" className="luma-inspector-action is-ghost is-danger" disabled={busy} onClick={() => void perform(async () => { await window.luma.deleteSchedule(schedule.id); })}>Remove</button></div>)}{schedules.filter((schedule) => schedule.agent_id === selectedAgent.id).length === 0 && <p className="luma-settings-empty">No recurring schedules configured.</p>}</div>
                      <div className="luma-settings-divider" />
                      <EventSources agentId={selectedAgent.id} defaultFolder={selectedAgent.configuration.workspace ?? null} sources={eventSources} busy={busy} perform={perform} />
                      <div className="luma-settings-subheading"><h3>Event triggers</h3><p>Start work when a supported runtime event occurs. Triggers are deduplicated and cooldown-limited.</p></div>
                      <div className="luma-settings-form-grid"><label>Trigger name<input value={triggerTitle} onChange={(event) => setTriggerTitle(event.target.value)} maxLength={120} className="luma-input" /></label><label>When<select value={triggerEventType} onChange={(event) => { setTriggerEventType(event.target.value as EventTriggerRecord["event_type"]); setTriggerSourceId(""); }} className="luma-input"><option value="task.completed">A task completes</option><option value="task.failed">A task fails</option><option value="approval.requested">An approval is requested</option><option value="memory.created">Memory is saved</option><option value="workspace.files_changed">Files change in a watched folder</option><option value="webhook.received">A webhook arrives</option></select></label>{triggerSourceKind && <label>From<select value={triggerSourceId} onChange={(event) => setTriggerSourceId(event.target.value)} className="luma-input"><option value="">Choose a source…</option>{eventSources.filter((source) => source.agent_id === selectedAgent.id && source.kind === triggerSourceKind).map((source) => <option key={source.id} value={source.id}>{source.title}</option>)}</select></label>}{triggerSourceKind === "workspace" && <label>Only paths matching<input value={triggerPathFilter} onChange={(event) => setTriggerPathFilter(event.target.value)} className="luma-input" placeholder="*.rs, src/** (optional)" /></label>}<label className="luma-settings-full-field">Action prompt<textarea value={triggerPrompt} onChange={(event) => setTriggerPrompt(event.target.value)} rows={3} maxLength={8000} className="luma-input" placeholder="What should the teammate do when this happens?" /></label><label>Cooldown (minutes)<input type="number" min={1} max={1440} step={1} value={triggerCooldownMinutes} onChange={(event) => setTriggerCooldownMinutes(event.target.value)} className="luma-input" /></label></div>
                      <div className="luma-settings-save-row"><span>Minimum 1 minute · maximum 24 hours.</span><button type="button" disabled={busy || !triggerTitle.trim() || !triggerPrompt.trim() || (triggerSourceKind !== null && !triggerSourceId) || !Number.isInteger(Number(triggerCooldownMinutes)) || Number(triggerCooldownMinutes) < 1 || Number(triggerCooldownMinutes) > 1440} onClick={() => void perform(async () => { await window.luma.createEventTrigger({ agentId: selectedAgent.id, title: triggerTitle.trim(), prompt: triggerPrompt.trim(), eventType: triggerEventType, cooldownSeconds: Number(triggerCooldownMinutes) * 60, sourceId: triggerSourceKind ? triggerSourceId : null, pathFilter: triggerSourceKind === "workspace" ? triggerPathFilter.split(",").map((glob) => glob.trim()).filter(Boolean) : [] }); setTriggerPrompt(""); setTriggerPathFilter(""); })} className="luma-btn-primary">Create trigger</button></div>
                      <div className="luma-settings-record-list">{eventTriggers.filter((trigger) => trigger.agent_id === selectedAgent.id).map((trigger) => <div key={trigger.id}><span><strong>{trigger.title}</strong><small>{TRIGGER_EVENT_LABELS[trigger.event_type] ?? trigger.event_type}{trigger.source_id ? ` in ${eventSources.find((source) => source.id === trigger.source_id)?.title ?? "a removed source"}` : ""}{trigger.path_filter?.length ? ` (${trigger.path_filter.join(", ")})` : ""} · cooldown {Math.round(trigger.cooldown_seconds / 60)}m{trigger.enabled ? "" : " · paused"}</small></span><button type="button" className="luma-inspector-action is-ghost" disabled={busy} onClick={() => void perform(() => window.luma.setEventTriggerEnabled(trigger.id, !trigger.enabled))}>{trigger.enabled ? "Pause" : "Resume"}</button><button type="button" className="luma-inspector-action is-ghost is-danger" disabled={busy} onClick={() => void perform(async () => { await window.luma.deleteEventTrigger(trigger.id); })}>Remove</button></div>)}{eventTriggers.filter((trigger) => trigger.agent_id === selectedAgent.id).length === 0 && <p className="luma-settings-empty">No event triggers configured.</p>}</div>
                    </section>

                    <section data-settings-section="advanced" className="luma-settings-section">
                      <div className="luma-settings-section-heading"><div><h2>Advanced</h2><p>Fine-grained runtime controls for experienced users. Invalid configuration is rejected.</p></div></div>
                      <div className="luma-settings-warning"><strong>Full configuration</strong><p>This edits the complete AgentConfiguration object, including provider overrides, workspace grants, enabled tools, permissions, concurrency, and recovery behavior. Keep required fields intact.</p></div>
                      <textarea spellCheck={false} value={configurationDraft} onChange={(event) => setConfigurationDraft(event.target.value)} rows={22} className="luma-input luma-settings-json" />
                      <div className="luma-settings-save-row"><span>JSON · configuration revision {selectedAgent.configuration_revision}</span><button type="button" disabled={busy || !configurationDraft.trim() || configurationDraft === JSON.stringify(selectedAgent.configuration, null, 2)} onClick={() => void perform(async () => { let configuration: AgentConfiguration; try { configuration = JSON.parse(configurationDraft) as AgentConfiguration; } catch (reason) { throw new Error(`Invalid JSON: ${reason instanceof Error ? reason.message : String(reason)}`); } if (!configuration || typeof configuration !== "object" || !configuration.permissions || !Array.isArray(configuration.skills) || !Array.isArray(configuration.allowed_workspaces) || !Array.isArray(configuration.enabled_tools)) throw new Error("Configuration must include permissions, skills, allowed_workspaces, and enabled_tools."); await window.luma.updateAgent({ id: selectedAgent.id, configuration }); setConfigurationDraft(JSON.stringify(configuration, null, 2)); })} className="luma-btn-primary">Save configuration</button></div>
                    </section>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        {inspectorVisible && <aside className="luma-teammate-inspector" aria-label="Teammate inbox, work, memory and more">
          <InspectorResizeHandle />
          <div className="luma-teammate-inspector-tabs" role="tablist" aria-label="Teammate inspector">
            {([ ["inbox", "Inbox", inboxCount], ["tasks", "Work", inspectorActiveTasks.length || null], ["notes", "Memory", null] ] as const).map(([id, label, count]) => <button key={id} id={`teammate-inspector-tab-${id}`} type="button" role="tab" aria-controls="teammate-inspector-panel" aria-selected={inspectorTab === id} tabIndex={inspectorTab === id || (id === "inbox" && isMoreTab) ? 0 : -1} data-active={inspectorTab === id} onClick={() => setInspectorTab(id)} onKeyDown={(event) => {
              const tabs = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
              const tabIds = ["inbox", "tasks", "notes"] as const;
              const current = tabs.indexOf(event.currentTarget);
              const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
              const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + direction + tabs.length) % tabs.length;
              if (direction || event.key === "Home" || event.key === "End") {
                event.preventDefault();
                tabs[target]?.focus();
                setInspectorTab(tabIds[target]);
              }
            }}>{label}{count !== null && count > 0 && <span>{count}</span>}</button>)}
            <select id={isMoreTab ? `teammate-inspector-tab-${inspectorTab}` : undefined} className="luma-inspector-more" aria-label="More panels" data-active={isMoreTab} value={isMoreTab ? inspectorTab : ""} onChange={(event) => setInspectorTab(event.target.value as "files" | "browser" | "insights" | "pages")}>
              <option value="" disabled hidden>More</option>
              <option value="files">Files</option>
              <option value="browser">Browser</option>
              <option value="insights">Insights</option>
              <option value="pages">Pages</option>
            </select>
          </div>
          {inspectorTab === "pages" ? <div id="teammate-inspector-panel" role="tabpanel" aria-labelledby={`teammate-inspector-tab-${inspectorTab}`} tabIndex={0} className="luma-teammate-inspector-body luma-teammate-pages-panel"><PagesView compact /></div>
          : inspectorTab === "browser" ? <div id="teammate-inspector-panel" role="tabpanel" aria-labelledby={`teammate-inspector-tab-${inspectorTab}`} tabIndex={0} className="luma-teammate-inspector-body">
            {selectedAgent ? <BrowserPanel key={selectedAgent.id} agentId={selectedAgent.id} name={selectedAgent.name} /> : null}
          </div> : inspectorTab === "inbox" ? <div id="teammate-inspector-panel" role="tabpanel" aria-labelledby={`teammate-inspector-tab-${inspectorTab}`} tabIndex={0} className="luma-teammate-inspector-body">
            <section>
              <div className="luma-inbox-heading">
                <h3 className="is-attention">Needs your attention</h3>
                <div className="luma-inbox-scope" role="group" aria-label="Show failed and finished work from">
                  <button type="button" aria-pressed={inboxScope === "mine"} onClick={() => setInboxScope("mine")}>This teammate</button>
                  <button type="button" aria-pressed={inboxScope === "all"} onClick={() => setInboxScope("all")}>All</button>
                </div>
              </div>
              {inboxCount === 0 ? <p className="luma-inspector-empty">{inboxScope === "all" ? "All caught up. Your teammates don't need anything right now." : "All caught up with this teammate."}</p> : null}
              {approvals.map((approval) => {
                const owner = agents.find((agent) => agent.id === approval.agent_id);
                return <div key={approval.id} className="luma-inspector-task is-attention is-stacked">
                  <div className="luma-inspector-task-title">{approvalSentence(owner?.name ?? "A teammate", approval.tool, approval.arguments)}</div>
                  <div className="luma-inspector-task-subtitle">Waiting for your permission</div>
                  <details className="luma-approval-args"><summary>Arguments <span>{approval.arguments.length.toLocaleString()} characters</span></summary><pre className="luma-tool-detail">{approval.arguments}</pre></details>
                  <div className="mt-2 flex gap-2"><button type="button" className="luma-inspector-action" disabled={busy} onClick={() => void perform(() => window.luma.resolveApproval(approval.id, false))}>Deny</button><button type="button" className="luma-inspector-action is-primary" disabled={busy} onClick={() => void perform(() => window.luma.resolveApproval(approval.id, true))}>Approve</button></div>
                </div>;
              })}
              {inboxQuestions.map(inboxTask)}
              {inboxPaused.map(inboxTask)}
              {inboxFailures.length > 1 && <div className="luma-inbox-group">
                <button type="button" aria-expanded={showEachFailure} onClick={() => { if (showEachFailure) closeTaskRecovery(); setFailuresOpen(!showEachFailure); }}><strong>{inboxFailures.length} tasks didn't finish</strong><span>{showEachFailure ? "Hide" : "Review"}</span></button>
                {inboxFailures.some((task) => task.status === "failed") && <button type="button" className="luma-inspector-action is-ghost" onClick={() => dismiss(inboxFailures.filter((task) => task.status === "failed").map((task) => task.id))}>Dismiss failed</button>}
              </div>}
              {showEachFailure && inboxFailures.map(inboxTask)}
              {dismissedFailures.length > 0 && <button type="button" className="luma-inspector-action is-ghost" onClick={() => restore(dismissedFailures.map((task) => task.id))}>Restore {dismissedFailures.length} dismissed</button>}
            </section>
            <section><h3>Recent completions</h3>{tasks.filter((task) => task.status === "completed" && inScope(task)).sort((left, right) => right.updated_at - left.updated_at).slice(0, 8).map((task) => <button key={task.id} type="button" className="luma-inspector-task" onClick={() => { setSelectedAgentId(task.agent_id); setSelectedTaskId(task.conversation_id); setActiveTab("chat"); }}><span className="luma-inspector-task-title">{task.title || task.request.slice(0, 64)}</span><span className="luma-inspector-task-subtitle">{agents.find((agent) => agent.id === task.agent_id)?.name ?? "Teammate"} · {relativeTime(task.updated_at)}</span></button>)}</section>
          </div> : inspectorTab === "tasks" ? <div id="teammate-inspector-panel" role="tabpanel" aria-labelledby={`teammate-inspector-tab-${inspectorTab}`} tabIndex={0} className="luma-teammate-inspector-body">
            {agentApprovals.length > 0 && <section>
              <h3 className="is-attention">Needs you</h3>
              {agentApprovals.map((approval) => <div key={approval.id} className="luma-inspector-task is-attention is-stacked">
                <div className="luma-inspector-task-title">{approval.tool}</div>
                <div className="luma-inspector-task-subtitle">{selectedAgent?.name} is waiting for approval</div>
                <div className="mt-2 flex gap-2"><button type="button" className="luma-inspector-action" disabled={busy} onClick={() => void perform(() => window.luma.resolveApproval(approval.id, false))}>Deny</button><button type="button" className="luma-inspector-action is-primary" disabled={busy} onClick={() => void perform(() => window.luma.resolveApproval(approval.id, true))}>Approve</button></div>
              </div>)}
            </section>}
            <section>
              <h3>In progress</h3>
              {usageSummary?.blocked && <p className="mb-2 text-[11.5px] leading-5 text-[var(--luma-text-muted)]">{usageSummary.blocked} New work waits until tomorrow or until you raise the limit.</p>}
              {inspectorActiveTasks.length === 0 ? <p className="luma-inspector-empty">Nothing running right now.</p> : inspectorActiveTasks.map((task) => <button key={task.id} type="button" className={`luma-inspector-task ${selectedTaskId === task.conversation_id ? "is-selected" : ""}`} onClick={() => { setSelectedTaskId(task.conversation_id); setActiveTab("chat"); }}>
                <span className="luma-inspector-task-avatar"><MascotAvatar seed={selectedAgent?.name ?? "Teammate"} mascot={selectedAgent?.configuration.mascot} size={28} activity={taskMascotActivity(task)} /></span>
                <span className="min-w-0 flex-1"><span className="luma-inspector-task-title">{task.title || task.request}</span><span className="luma-inspector-task-subtitle"><i className="luma-task-mark" data-status={task.status} aria-hidden="true" />{statusLabel(task.status)}</span></span>
              </button>)}
            </section>
            {agentSchedules.length > 0 && <section>
              <h3>Scheduled</h3>
              {agentSchedules.map((schedule) => <button key={schedule.id} type="button" className="luma-inspector-task" onClick={() => { setSettingsSection("automation"); setActiveTab("settings"); }}>
                <span className="min-w-0 flex-1"><span className="luma-inspector-task-title">{schedule.title}</span><span className="luma-inspector-task-subtitle">{schedule.enabled ? `Next run ${relativeTime(schedule.next_run_at)}` : "Off"}</span></span>
              </button>)}
            </section>}
            <section>
              <h3>Done</h3>
              {inspectorCompletedTasks.length === 0 ? <p className="luma-inspector-empty">Completed work will appear here.</p> : inspectorCompletedTasks.map((task) => <button key={task.id} type="button" className={`luma-inspector-task ${selectedTaskId === task.conversation_id ? "is-selected" : ""}`} onClick={() => { setSelectedTaskId(task.conversation_id); setActiveTab("chat"); }}>
                <span className="luma-inspector-task-avatar"><MascotAvatar seed={selectedAgent?.name ?? "Teammate"} mascot={selectedAgent?.configuration.mascot} size={25} /></span>
                <span className="min-w-0 flex-1"><span className="luma-inspector-task-title">{task.title || task.request}</span><span className="luma-inspector-task-subtitle"><i className="luma-task-mark" data-status={task.status} aria-hidden="true" />{statusLabel(task.status)} · {relativeTime(task.updated_at)}{taskUsageLabel(usageSummary, task.id)}</span></span>
              </button>)}
            </section>
          </div> : inspectorTab === "insights" ? <div id="teammate-inspector-panel" role="tabpanel" aria-labelledby={`teammate-inspector-tab-${inspectorTab}`} tabIndex={0} className="luma-teammate-inspector-body">
            {(() => {
              const terminal = agentTasks.filter((task) => ["completed", "failed", "cancelled", "interrupted"].includes(task.status));
              const completed = terminal.filter((task) => task.status === "completed").length;
              const failed = terminal.filter((task) => task.status === "failed").length;
              const interrupted = terminal.filter((task) => task.status === "interrupted").length;
              const toolEvents = runtimeEvents.filter((event) => event.event_type === "task.agent_event").map((event) => event.payload as { type?: string; data?: { failed?: boolean; duration_ms?: number } });
              const toolFinished = toolEvents.filter((event) => event.type === "ToolFinished");
              const toolFailures = toolFinished.filter((event) => event.data?.failed).length;
              const completionRate = terminal.length ? Math.round((completed / terminal.length) * 100) : null;
              const toolSuccessRate = toolFinished.length ? Math.round(((toolFinished.length - toolFailures) / toolFinished.length) * 100) : null;
              return <section><h3>Agent evaluation</h3><p className="mb-1 text-[11.5px] leading-5 text-[var(--luma-text-muted)]">A scorecard from persisted task outcomes and tool events. It measures operational reliability, not the quality of generated answers.</p><p className="mb-3 text-[11.5px] text-[var(--luma-text-muted)]">Model · {selectedAgent?.configuration.provider ?? "Default provider"} / {selectedAgent?.configuration.model ?? "Default model"}</p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="luma-inspector-task is-stacked"><span className="luma-inspector-task-subtitle">Task completion</span><strong className="text-lg">{completionRate === null ? "—" : `${completionRate}%`}</strong><span className="luma-inspector-task-subtitle">{completed} of {terminal.length} finished</span></div>
                  <div className="luma-inspector-task is-stacked"><span className="luma-inspector-task-subtitle">Tool success</span><strong className="text-lg">{toolSuccessRate === null ? "—" : `${toolSuccessRate}%`}</strong><span className="luma-inspector-task-subtitle">{toolFinished.length - toolFailures} of {toolFinished.length} calls</span></div>
                  <div className="luma-inspector-task is-stacked"><span className="luma-inspector-task-subtitle">Failed tasks</span><strong className="text-lg">{failed}</strong></div>
                  <div className="luma-inspector-task is-stacked"><span className="luma-inspector-task-subtitle">Interrupted tasks</span><strong className="text-lg">{interrupted}</strong></div>
                  {usageSummary && ([["Used today", usageSummary.today], ["Used in total", usageSummary.all_time]] as const).map(([label, totals]) => <div key={label} className="luma-inspector-task is-stacked"><span className="luma-inspector-task-subtitle">{label}</span><strong className="text-lg">{formatUsageCost(totals)}</strong><span className="luma-inspector-task-subtitle">{totals.total_tokens.toLocaleString()} tokens · {totals.calls.toLocaleString()} calls</span></div>)}
                </div>
                {usageSummary && usageSummary.all_time.unpriced_calls > 0 && <p className="mt-3 text-[11.5px] leading-5 text-[var(--luma-text-muted)]">{usageSummary.all_time.unpriced_calls.toLocaleString()} calls have no known cost. Add [[pricing]] entries to config.toml to price new calls.</p>}
                {usageSummary && usageSummary.all_time.unreported_calls > 0 && <p className="mt-3 text-[11.5px] leading-5 text-[var(--luma-text-muted)]">The provider sent no token counts for {usageSummary.all_time.unreported_calls.toLocaleString()} calls, so these totals are too low.</p>}
                <p className="mt-3 text-[11.5px] leading-5 text-[var(--luma-text-muted)]">Based on {agentTasks.length} saved tasks and {runtimeEvents.length} retained runtime events. Old events may fall outside the retention window.</p>
              </section>;
            })()}
          </div> : inspectorTab === "notes" ? <div id="teammate-inspector-panel" role="tabpanel" aria-labelledby={`teammate-inspector-tab-${inspectorTab}`} tabIndex={0} className="luma-teammate-inspector-body luma-notes-panel">
            <section><div className="luma-notes-heading"><div><h3>Memory</h3><p>Things {selectedAgent?.name ?? "this teammate"} can remember across tasks.</p></div><span>{notesEntries.length}</span></div>
              <label className="luma-note-composer"><span>Add a memory</span><textarea value={memoryContent} onChange={(event) => setMemoryContent(event.target.value)} rows={4} placeholder="Add context, preferences, or useful facts this teammate should remember…" className="luma-input w-full resize-y text-[12px]" /></label>
              <div className="luma-note-composer-footer"><span>{memoryContent.trim().length} characters</span><button type="button" disabled={busy || !memoryContent.trim() || !selectedAgent} onClick={() => {
                const agent = selectedAgent;
                if (!agent) return;
                void perform(async () => { await window.luma.addMemory("agent", agent.id, memoryContent.trim()); setMemoryContent(""); setMemoryRevision((revision) => revision + 1); });
              }} className="luma-note-save">{busy ? "Saving…" : "Save memory"}</button></div>
              <div className="luma-notes-list-heading"><strong>Saved memories</strong><span>{notesLoading ? "Updating…" : `${notesEntries.length} total`}</span></div>
              {notesLoading && notesEntries.length === 0 ? <p className="luma-inspector-empty" role="status">Loading saved memories…</p> : !notesLoading && notesEntries.length === 0 ? <p className="luma-inspector-empty">No memories saved yet. Add one above to give this teammate useful context.</p> : notesEntries.map((entry) => <article key={entry.id} className="luma-inspector-memory"><div className="luma-inspector-memory-content"><p>{entry.content}</p><small>{entry.scope} memory · Updated {new Date(entry.updated_at * 1000).toLocaleDateString()}</small></div><button type="button" disabled={busy} aria-label="Delete memory" title="Delete memory" onClick={() => void perform(async () => { await window.luma.deleteMemory(entry.id); setMemoryRevision((revision) => revision + 1); })}>×</button></article>)}
            </section>
          </div> : <div id="teammate-inspector-panel" role="tabpanel" aria-labelledby={`teammate-inspector-tab-${inspectorTab}`} tabIndex={0} className="luma-teammate-inspector-body">
            <section><h3>Workspace files</h3><p className="mb-3 truncate text-[11.5px] text-[var(--luma-text-muted)]" title={workspacePath}>{workspacePath || "No workspace selected"}</p>{filesLoading ? <p className="luma-inspector-empty">Loading files…</p> : workspaceFiles.length ? <WorkspaceTree nodes={workspaceFiles} selectedFile={null} onFileSelect={onOpenFile} /> : <p className="luma-inspector-empty">No files found in this workspace.</p>}</section>
          </div>}
        </aside>}
        </div>
        {createOpen && <div className="luma-create-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setCreateOpen(false); }}>
          <form ref={createDialogRef as React.RefObject<HTMLFormElement>} className="luma-newmate" role="dialog" aria-modal="true" aria-labelledby="create-teammate-title" aria-describedby="create-teammate-description" onSubmit={(event) => {
            event.preventDefault();
            if (!agentName.trim()) { setCreateError("Give your teammate a name to continue."); return; }
            setBusy(true);
            setCreateError(null);
            setError(null);
            void (async () => {
              try {
                const workspace = agentWorkspace.trim() || workspacePath || null;
                const configuration: AgentConfiguration = {
                  system_prompt: agentPersonality.trim(), specialization: agentSpecialization.trim() || null, mascot: agentMascot, use_global_context: agentUseGlobalContext, skills: [],
                  provider: createModelOverride?.provider ?? null, model: createModelOverride?.name ?? null, endpoint: createModelOverride?.endpoint ?? null, workspace,
                  allowed_workspaces: workspace ? [workspace] : [], enabled_tools: [],
                  network_access: agentNetworkAccess,
                  permissions: { allowed_tools: ["read_file", "list_directory", "search_files", "git_status", "git_diff", "find_symbols", "find_references", "git_log", "git_show", "git_blame", "git_branches", "file_metadata", "find_todos", "count_lines", "inspect_project", "list_skills", "load_skill", "cache_list", "cache_read", "cache_write", "cache_delete", "cache_create_directory", "list_pages", "read_page", "save_page", "delete_page", ...(agentNetworkAccess ? ["web_search", "fetch_url"] : [])], denied_tools: [], auto_approve_read_only: true, require_approval_for_mutations: true, allow_network: agentNetworkAccess },
                  max_concurrent_tasks: agentMaxConcurrentTasks, recover_interrupted_tasks: false,
                };
                const created = await window.luma.createAgent({ name: agentName.trim(), description: agentDescription.trim() || null, kind: "teammates", configuration, welcome: true });
                selectedAgentIdRef.current = created.id;
                setSelectedAgentId(created.id);
                setSelectedGroupId("");
                setSelectedTaskId(null);
                setActiveTab("chat");
                if (agentInitialMemory.trim()) {
                  try { await window.luma.addMemory("agent", created.id, agentInitialMemory.trim()); }
                  catch (reason) { setError(reason instanceof Error ? `Teammate created, but initial memory could not be saved: ${reason.message}` : "Teammate created, but initial memory could not be saved."); }
                }
                setCreateOpen(false);
                setAgentName(""); setAgentDescription(""); setAgentSpecialization(""); setAgentPersonality(""); setAgentInitialMemory(""); setAgentWorkspace(""); setAgentMaxConcurrentTasks(1); setAgentMascot("auto"); setAgentUseGlobalContext(true); setAgentNetworkAccess(true); setCreateModelOverride(null); setCreateAdvancedOpen(false);
                await refresh();
              } catch (reason) {
                setCreateError(reason instanceof Error ? reason.message : String(reason));
              } finally { setBusy(false); }
            })();
          }}>
            <header className="luma-newmate-header">
              <h2 id="create-teammate-title">New teammate</h2>
              <button type="button" aria-label="Close" onClick={() => setCreateOpen(false)} className="luma-newmate-close" disabled={busy}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m2.5 2.5 7 7m0-7-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg></button>
            </header>
            <p id="create-teammate-description" className="sr-only">Give your teammate a name and a face. They’ll ask about their job in chat.</p>
            <div className="luma-newmate-body">
              <div className="luma-newmate-identity">
                <MascotAvatar seed={agentName || "luma"} mascot={agentMascot} size={64} label={`${agentName.trim() || "New teammate"} mascot preview`} resting />
                <label className="luma-newmate-field"><span>Name</span><input autoFocus required maxLength={120} value={agentName} onChange={(event) => { setAgentName(event.target.value); setCreateError(null); }} placeholder="Release engineer" className="luma-input" /></label>
              </div>
              <fieldset className="luma-newmate-group"><legend>Appearance</legend><MascotCustomizer compact value={agentMascot} seed={agentName || "luma"} onChange={setAgentMascot} /></fieldset>

              <div className="luma-newmate-more">
                <button type="button" className="luma-newmate-more-toggle" aria-expanded={createAdvancedOpen} onClick={() => setCreateAdvancedOpen((value) => !value)}><svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="m3 1.5 3.5 3.5L3 8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>Advanced<small>Role, model, instructions, memory, workspace</small></button>
                {createAdvancedOpen && <div className="luma-newmate-more-fields">
                  <div className="luma-newmate-pair is-even">
                    <label className="luma-newmate-field"><span>Role <em>optional</em></span><input value={agentDescription} onChange={(event) => setAgentDescription(event.target.value)} placeholder="Reviews pull requests" className="luma-input" /></label>
                    <label className="luma-newmate-field"><span>Focus <em>optional</em></span><input list="luma-specialization-presets" value={agentSpecialization} onChange={(event) => setAgentSpecialization(event.target.value)} placeholder="Rust performance" className="luma-input" /></label>
                  </div>
                  <div className="luma-newmate-group">
                    <div className="luma-newmate-model">
                      <div><span className="luma-newmate-label">Model</span><strong>{createModelOverride ? createModelOverride.name : createGlobalModel?.name || "Your default model"}</strong><small>{createModelOverride ? `${createModelOverride.provider}, set for this teammate` : createGlobalModel ? `${createGlobalModel.provider}, from your defaults` : "Uses your default provider and model"}</small></div>
                      <div className="luma-newmate-model-actions"><button type="button" className="luma-inspector-action" onClick={() => setCreateModelPickerOpen(true)}>{createModelOverride ? "Change" : "Choose"}</button>{createModelOverride && <button type="button" className="luma-inspector-action is-ghost" onClick={() => setCreateModelOverride(null)}>Use default</button>}</div>
                    </div>
                    <label className="luma-newmate-check"><input type="checkbox" checked={agentUseGlobalContext} onChange={(event) => setAgentUseGlobalContext(event.target.checked)} /><span><strong>Use shared skills, memory and connectors</strong><small>{agentUseGlobalContext ? "Starts with everything you've set up for Luma." : "Starts empty. Add skills and memory later."}</small></span></label>
                  </div>
                  <label className="luma-newmate-field"><span>Instructions <em>optional</em></span><textarea id="teammate-personality" value={agentPersonality} onChange={(event) => setAgentPersonality(event.target.value)} rows={3} placeholder="How they should reason and communicate. Leave blank for Luma's defaults." className="luma-input" /></label>
                  <label className="luma-newmate-field"><span>First memory <em>optional</em></span><textarea value={agentInitialMemory} onChange={(event) => setAgentInitialMemory(event.target.value)} rows={2} placeholder="A fact or preference to remember from day one" className="luma-input" /></label>
                  <div className="luma-newmate-pair">
                    <label className="luma-newmate-field"><span>Workspace <em>optional</em></span><input value={agentWorkspace} onChange={(event) => setAgentWorkspace(event.target.value)} placeholder={workspacePath || "Current workspace"} className="luma-input" /></label>
                    <label className="luma-newmate-field"><span>Parallel tasks</span><input type="number" min={1} max={8} value={agentMaxConcurrentTasks} onChange={(event) => setAgentMaxConcurrentTasks(Math.max(1, Math.min(8, Number(event.target.value) || 1)))} className="luma-input" /></label>
                  </div>
                  <label className="luma-newmate-check"><input type="checkbox" checked={agentNetworkAccess} onChange={(event) => setAgentNetworkAccess(event.target.checked)} /><span><strong>Allow internet access</strong><small>Web search and fetching public pages.</small></span></label>
                  <p className="luma-newmate-note">Reading is automatic. Changes to files and outside services ask you first.</p>
                </div>}
              </div>
              {createError && <ErrorNotice error={createError} fallbackTitle="Couldn't create this teammate" />}
            </div>
            <footer className="luma-newmate-footer">
              <span>{agentName.trim() ? `${agentName.trim()} will ask about the job in chat.` : "Add a name to continue."}</span>
              <div><button type="button" disabled={busy} onClick={() => setCreateOpen(false)} className="luma-btn-ghost">Cancel</button><button type="submit" disabled={busy || !agentName.trim()} className="luma-btn-primary">{busy ? "Creating…" : "Create teammate"}</button></div>
            </footer>
          </form>
        </div>}
        <datalist id="luma-specialization-presets">{SPECIALIZATION_PRESETS.map((preset) => <option key={preset} value={preset} />)}</datalist>
        {createModelPickerOpen && <ModelPickerDialog scope="agent" draftAgent onClose={() => setCreateModelPickerOpen(false)} onChanged={(config) => setCreateModelOverride(config.model)} />}
        {modelPickerOpen && selectedAgent && <ModelPickerDialog scope="agent" agent={selectedAgent} onClose={() => setModelPickerOpen(false)} onChanged={(config) => { setModelProviderDraft(config.model.provider); setModelNameDraft(config.model.name); setModelEndpointDraft(config.model.endpoint); setConfigurationDraft(JSON.stringify({ ...selectedAgent.configuration, provider: config.model.provider, model: config.model.name, endpoint: config.model.endpoint }, null, 2)); void refresh(); }} />}
    </section>
  );
}

function DesktopTour({ onFinish }: { onFinish: () => void }) {
  const [step, setStep] = useState(0);
  const dialogRef = useFocusTrap(true);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onFinish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onFinish]);
  const steps = [
    { title: "Welcome to Luma", body: "Luma brings coding work and persistent teammates into one focused desktop workspace. This quick tour shows you where everything lives." },
    { title: "Your projects and history", body: "Create Projects and give each one its own folder. Your recent conversations stay in the sidebar, ready to pick up where you left off." },
    { title: "Code, files, and changes", body: "Use Code to talk through a task, Files to inspect your workspace, and Changes to review what has been modified." },
    { title: "Meet your teammates", body: "Switch to Teammates to chat with persistent agents, tune their instructions, manage memory and skills, and review their ongoing work." },
    { title: "Make Luma yours", body: "Open Settings to adjust appearance and your model. You can replay this tour any time from Settings → General." },
  ];
  const current = steps[step];
  return (
    <div className="luma-tour-backdrop fixed inset-0 z-[180] flex items-center justify-center p-5" role="presentation">
      <section ref={dialogRef as React.RefObject<HTMLElement>} className="luma-tour-panel w-full max-w-[440px] rounded-xl border border-[var(--luma-border-strong)] bg-[var(--luma-surface)] p-6 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="luma-tour-title" aria-describedby="luma-tour-description">
        <div className="mb-5 flex items-center justify-between"><span className="luma-kicker">A quick tour</span><span className="text-[12px] text-[var(--luma-text-muted)]">{step + 1} of {steps.length}</span></div>
        <div className="mb-5 flex gap-1.5" aria-hidden="true">{steps.map((item, index) => <span key={item.title} className={`h-1 flex-1 rounded-full ${index <= step ? "bg-[var(--luma-accent)]" : "bg-[var(--luma-border-strong)]"}`} />)}</div>
        <h2 id="luma-tour-title" className="text-[20px] font-semibold tracking-tight">{current.title}</h2>
        <p id="luma-tour-description" className="mt-3 min-h-[76px] text-[13px] leading-6 text-[var(--luma-text-secondary)]">{current.body}</p>
        <footer className="mt-6 flex items-center justify-between"><button type="button" onClick={onFinish} className="text-[12px] text-[var(--luma-text-muted)] hover:text-[var(--luma-text)]">Skip tour</button><div className="flex items-center gap-2">{step > 0 && <button type="button" onClick={() => setStep((value) => value - 1)} className="luma-btn-secondary h-8 px-3 text-[12px]">Back</button>}<button autoFocus type="button" onClick={() => step === steps.length - 1 ? onFinish() : setStep((value) => value + 1)} className="luma-btn-primary h-8 px-3 text-[12px]">{step === steps.length - 1 ? "Finish" : "Next"}</button></div></footer>
      </section>
    </div>
  );
}

function CoreConnectionScreen({ state, error, onRetry, onSwitchCore }: {
  state: "connecting" | "failed";
  error: string;
  onRetry: () => void;
  onSwitchCore: (settings: { mode: "bundled" | "path" | "custom"; customPath: string | null }) => Promise<void>;
}) {
  const [showCoreOptions, setShowCoreOptions] = useState(false);
  const [coreMode, setCoreMode] = useState<"bundled" | "path" | "custom">("bundled");
  const [corePath, setCorePath] = useState("");
  const [coreBinary, setCoreBinary] = useState("");
  const [coreInstalled, setCoreInstalled] = useState(false);
  const [environmentOverride, setEnvironmentOverride] = useState(false);
  const [coreOptionsLoading, setCoreOptionsLoading] = useState(false);
  const [coreSwitching, setCoreSwitching] = useState(false);
  const [coreOptionsError, setCoreOptionsError] = useState("");

  useEffect(() => {
    if (state !== "failed") return;
    let active = true;
    setCoreOptionsLoading(true);
    void window.luma.getCoreBinary().then((settings) => {
      if (!active) return;
      setCoreMode(settings.mode);
      setCorePath(settings.customPath ?? "");
      setCoreBinary(settings.binary);
      setCoreInstalled(settings.installed);
      setEnvironmentOverride(settings.environmentOverride);
    }).catch((reason: unknown) => {
      if (active) setCoreOptionsError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (active) setCoreOptionsLoading(false);
    });
    return () => { active = false; };
  }, [state]);

  async function browseCoreBinary() {
    try {
      const selected = await window.luma.chooseCoreBinary();
      if (selected) {
        setCorePath(selected);
        setCoreMode("custom");
        setCoreOptionsError("");
      }
    } catch (reason) {
      setCoreOptionsError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function switchCoreBinary() {
    setCoreSwitching(true);
    setCoreOptionsError("");
    try {
      await onSwitchCore({ mode: coreMode, customPath: coreMode === "custom" ? corePath : null });
    } catch (reason) {
      setCoreOptionsError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setCoreSwitching(false);
    }
  }

  return <div className="luma-connection-screen" role={state === "failed" ? "alert" : "status"} aria-live="polite">
    <div className="luma-connection-mark">L</div>
    {state === "connecting" ? <>
      <span className="luma-connection-spinner" aria-hidden="true" />
      <p className="luma-connection-title">Connecting...</p>
      <p className="luma-connection-detail">Starting Luma Core</p>
    </> : <>
      <p className="luma-connection-title">Couldn't connect to Luma Core</p>
      <p className="luma-connection-detail">{error || "The core process failed to start."}</p>
      <button type="button" onClick={onRetry} className="luma-btn-primary mt-3 h-8 px-4 text-[12px]">Try again</button>
      <div className="mt-5 w-full max-w-[360px] border-t border-[var(--luma-border)] pt-4 text-left">
        <button type="button" aria-expanded={showCoreOptions} onClick={() => setShowCoreOptions((open) => !open)} className="flex w-full items-center justify-between text-[12px] font-medium text-[var(--luma-text-secondary)] hover:text-[var(--luma-text)]">
          <span>Change Luma Core source</span><span aria-hidden="true">{showCoreOptions ? "−" : "+"}</span>
        </button>
        {showCoreOptions && <div className="mt-3">
          <p className="mb-2 text-[12px] leading-5 text-[var(--luma-text-muted)]">Choose another core installation. Luma will save the selection and restart the connection.</p>
          <label htmlFor="luma-failure-core-source" className="mb-1.5 block text-[12px] font-medium text-[var(--luma-text-secondary)]">Core source</label>
          <select id="luma-failure-core-source" value={coreMode} disabled={coreOptionsLoading || coreSwitching || environmentOverride} onChange={(event) => setCoreMode(event.target.value as "bundled" | "path" | "custom")} className="luma-input h-9 w-full text-[12px]">
            <option value="bundled">{coreInstalled ? "Installed Luma Core" : "Bundled with Luma"}</option>
            <option value="path">Global executable on PATH</option>
            <option value="custom">Custom executable…</option>
          </select>
          {coreMode === "custom" && <div className="mt-2 flex gap-2">
            <input aria-label="Custom Luma core executable path" readOnly value={corePath} placeholder="Choose an executable file…" className="luma-input h-9 min-w-0 flex-1 text-[11.5px]" />
            <button type="button" disabled={coreSwitching || environmentOverride} onClick={() => void browseCoreBinary()} className="luma-inspector-action">Browse…</button>
          </div>}
          {coreBinary && <p className="mt-2 break-all font-mono text-[11.5px] leading-4 text-[var(--luma-text-muted)]">Current: {coreBinary}</p>}
          {environmentOverride && <p className="mt-2 text-[11.5px] leading-4 text-[var(--luma-warning)]">LUMA_BINARY overrides this setting. Change or unset that environment variable before switching sources.</p>}
          {coreOptionsError && <div className="mt-2"><ErrorNotice error={coreOptionsError} variant="inline" /></div>}
          <div className="mt-3 flex justify-end"><button type="button" disabled={coreOptionsLoading || coreSwitching || environmentOverride || (coreMode === "custom" && !corePath.trim())} onClick={() => void switchCoreBinary()} className="luma-btn-primary h-8 px-3 text-[12px] disabled:cursor-not-allowed disabled:opacity-40">{coreSwitching ? "Switching core…" : "Switch and restart"}</button></div>
        </div>}
      </div>
    </>}
  </div>;
}

export default function App() {
  const [mode, setMode] = useState<AppMode>(() => {
    try {
      const saved = window.localStorage.getItem("luma.workspace-mode");
      return saved === "teammates" || saved === "ide" ? saved : "agent";
    } catch { return "agent"; }
  });
  useEffect(() => window.luma.onOpenTeammate((agentId) => {
    // Remembered for a Teammates view that isn't mounted yet; announced for one that is.
    try {
      window.localStorage.setItem("luma.selected-teammate", agentId);
      window.localStorage.removeItem("luma.selected-teammate-conversation");
      window.localStorage.setItem("luma.teammates-active-tab", "chat");
    } catch { /* the event below still selects it */ }
    setMode("teammates");
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("luma:open-teammate-chat", { detail: agentId })), 0);
  }), []);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  useEffect(() => {
    document.documentElement.dataset.workspaceMode = mode === "teammates" ? "teammates" : "code";
  }, [mode]);
  const [ideVisited, setIdeVisited] = useState(mode === "ide");
  useEffect(() => { if (mode === "ide") setIdeVisited(true); }, [mode]);
  const [sidebarVisible, setSidebarVisible] = useState(() => {
    try { return window.localStorage.getItem("luma.sidebar-visible") !== "false"; }
    catch { return true; }
  });
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try { const saved = Number(window.localStorage.getItem("luma.sidebar-width")); return Number.isFinite(saved) && saved >= 200 && saved <= 420 ? saved : 264; }
    catch { return 264; }
  });
  const [codeInspectorVisible, setCodeInspectorVisible] = useState(() => {
    try { return window.localStorage.getItem("luma.code-inspector-visible") !== "false"; }
    catch { return true; }
  });
  const [teammatesSidebar, setTeammatesSidebar] = useState<React.ReactNode>(null);
  const [sidebarBlur, setSidebarBlur] = useState(() => {
    try {
      return window.localStorage.getItem("luma.sidebar-blur") !== "false";
    } catch {
      return true;
    }
  });
  const [compactHistory, setCompactHistory] = useState(() => {
    try { return window.localStorage.getItem("luma.compact-history") !== "false"; }
    catch { return true; }
  });
  const [reducedMotion, setReducedMotion] = useState(() => {
    try { return window.localStorage.getItem("luma.reduce-motion") === "true"; }
    catch { return false; }
  });
  const [sendWithEnter, setSendWithEnter] = useState(() => {
    try { return window.localStorage.getItem("luma.send-with-enter") !== "false"; }
    catch { return true; }
  });
  const [autoScrollToLatest, setAutoScrollToLatest] = useState(() => {
    try { return window.localStorage.getItem("luma.auto-scroll-latest") !== "false"; }
    catch { return true; }
  });
  const [showToolActivity, setShowToolActivity] = useState(() => {
    try { return window.localStorage.getItem("luma.show-tool-activity") !== "false"; }
    catch { return true; }
  });
  const [selectedFile, setSelectedFile] = useState<string | null>(() => {
    try { return window.localStorage.getItem("luma.editor-selected-file"); }
    catch { return null; }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem("luma.workspace-mode", mode);
      window.localStorage.setItem("luma.sidebar-visible", String(sidebarVisible));
      window.localStorage.setItem("luma.code-inspector-visible", String(codeInspectorVisible));
      if (selectedFile) window.localStorage.setItem("luma.editor-selected-file", selectedFile);
      else window.localStorage.removeItem("luma.editor-selected-file");
    } catch { /* Keep the current workspace layout for this session. */ }
  }, [mode, sidebarVisible, codeInspectorVisible, selectedFile]);

  useEffect(() => {
    try {
      window.localStorage.setItem("luma.sidebar-blur", String(sidebarBlur));
    } catch {
      // Keep the preference in component state when storage is unavailable.
    }
  }, [sidebarBlur]);

  useEffect(() => {
    try { window.localStorage.setItem("luma.sidebar-width", String(sidebarWidth)); } catch { /* Keep the width for this session. */ }
  }, [sidebarWidth]);

  useEffect(() => {
    document.documentElement.dataset.compactHistory = String(compactHistory);
    document.documentElement.dataset.reducedMotion = String(reducedMotion);
    try {
      window.localStorage.setItem("luma.compact-history", String(compactHistory));
      window.localStorage.setItem("luma.reduce-motion", String(reducedMotion));
      window.localStorage.setItem("luma.send-with-enter", String(sendWithEnter));
      window.localStorage.setItem("luma.auto-scroll-latest", String(autoScrollToLatest));
      window.localStorage.setItem("luma.show-tool-activity", String(showToolActivity));
    } catch {
      // Keep the current preferences for this session if storage is unavailable.
    }
  }, [compactHistory, reducedMotion, sendWithEnter, autoScrollToLatest, showToolActivity]);

  const [workspacePath, setWorkspacePath] = useState("");
  const [workspaceSwitching, setWorkspaceSwitching] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("appearance");
  const navigationBack = useRef<NavigationSnapshot[]>([]);
  const navigationForward = useRef<NavigationSnapshot[]>([]);
  const currentNavigation = useRef<NavigationSnapshot | null>(null);
  const navigationJump = useRef(false);
  const [, setNavigationVersion] = useState(0);
  const [codeHandoffPrompt, setCodeHandoffPrompt] = useState("");
  const [modelPickerScope, setModelPickerScope] = useState<"global" | "session" | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commands, setCommands] = useState<CommandDescriptor[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandOutput, setCommandOutput] = useState<{ title: string; content: string } | null>(null);
  const [commandQuery, setCommandQuery] = useState<CommandDescriptor | null>(null);
  const [runtimeNotices, setRuntimeNotices] = useState<RuntimeEvent[]>([]);

  const [connected, setConnected] = useState(false);
  const [titlebarStatus, setTitlebarStatus] = useState<TitlebarStatus | null>(null);
  const clearTitlebarStatus = useCallback(() => setTitlebarStatus(null), []);
  const [connectionState, setConnectionState] = useState<"connecting" | "connected" | "failed">("connecting");
  const [connectionError, setConnectionError] = useState("");

  const [setupComplete, setSetupComplete] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const tourChecked = useRef(false);

  const [setupConfig, setSetupConfig] = useState<SetupConfig | null>(null);
  useEffect(() => {
    const updateSetupConfig = (event: Event) => {
      const config = (event as CustomEvent<SetupConfig>).detail;
      if (config) setSetupConfig(config);
    };
    window.addEventListener("luma:setup-config-changed", updateSetupConfig);
    return () => window.removeEventListener("luma:setup-config-changed", updateSetupConfig);
  }, []);
  const activeProjectId = useWorkspaceStore((state) => state.activeProjectId);
  const activeChatId = useWorkspaceStore((state) => state.activeChatId);
  const setProjectWorkspace = useWorkspaceStore((state) => state.setProjectWorkspace);
  const selectProject = useWorkspaceStore((state) => state.selectProject);

  useEffect(() => {
    const savedChatId = activeChatId && useWorkspaceStore.getState().chats.some((chat) => chat.id === activeChatId)
      ? activeChatId
      : null;
    const next: NavigationSnapshot = { mode, chatId: savedChatId, settingsOpen, settingsSection };
    const previous = currentNavigation.current;
    if (!previous) {
      currentNavigation.current = next;
      return;
    }
    if (navigationJump.current) {
      navigationJump.current = false;
      currentNavigation.current = next;
      setNavigationVersion((version) => version + 1);
      return;
    }
    if (previous.mode === next.mode && previous.chatId === next.chatId && previous.settingsOpen === next.settingsOpen && previous.settingsSection === next.settingsSection) return;
    navigationBack.current.push(previous);
    if (navigationBack.current.length > 50) navigationBack.current.shift();
    navigationForward.current = [];
    currentNavigation.current = next;
    setNavigationVersion((version) => version + 1);
  }, [activeChatId, mode, settingsOpen, settingsSection]);

  const applyNavigationSnapshot = useCallback((snapshot: NavigationSnapshot) => {
    navigationJump.current = true;
    currentNavigation.current = snapshot;
    setMode(snapshot.mode);
    setSettingsOpen(snapshot.settingsOpen);
    setSettingsSection(snapshot.settingsSection);
    if (snapshot.chatId) {
      const store = useWorkspaceStore.getState();
      if (store.chats.some((chat) => chat.id === snapshot.chatId)) store.selectChat(snapshot.chatId);
    } else {
      const store = useWorkspaceStore.getState();
      if (store.activeChatId && store.chats.some((chat) => chat.id === store.activeChatId)) store.startNewChat();
    }
    setNavigationVersion((version) => version + 1);
  }, []);

  const navigateBack = useCallback(() => {
    const previous = navigationBack.current.pop();
    if (!previous) return;
    if (currentNavigation.current) navigationForward.current.push(currentNavigation.current);
    applyNavigationSnapshot(previous);
  }, [applyNavigationSnapshot]);

  const navigateForward = useCallback(() => {
    const next = navigationForward.current.pop();
    if (!next) return;
    if (currentNavigation.current) navigationBack.current.push(currentNavigation.current);
    applyNavigationSnapshot(next);
  }, [applyNavigationSnapshot]);

  useEffect(() => {
    if (!setupComplete || tourChecked.current) return;
    tourChecked.current = true;
    try {
      if (window.localStorage.getItem("luma.desktop-tour") !== "completed") setTourOpen(true);
    } catch {
      setTourOpen(true);
    }
  }, [setupComplete]);

  const finishTour = useCallback(() => {
    try { window.localStorage.setItem("luma.desktop-tour", "completed"); } catch { /* Tour can still be dismissed for this session. */ }
    setTourOpen(false);
  }, []);

  const chooseWorkspaceForCurrentScope = useCallback(async (): Promise<boolean> => {
    setWorkspaceSwitching(true);
    try {
      const state = useWorkspaceStore.getState();
      const activeProject = state.projects.find((project) => project.id === state.activeProjectId);
      if (activeProject) {
        const selected = await window.luma.chooseProjectWorkspace();
        if (selected.canceled || !selected.path) return false;
        state.setProjectWorkspace(activeProject.id, selected.path);
        const switched = await window.luma.setWorkspace(selected.path);
        setWorkspacePath(switched.path);
        return true;
      }
      const result = await window.luma.chooseWorkspace();
      if (result.canceled) return false;
      setWorkspacePath(result.path);
      return true;
    } finally {
      setWorkspaceSwitching(false);
    }
  }, []);

  const openCommandPalette = useCallback(() => {
    setCommandPaletteOpen(true);
    setCommandsLoading(true);
    void window.luma.getCommands().then(setCommands).catch((error) => {
      console.error("Unable to load Core commands", error);
      setCommands([]);
    }).finally(() => setCommandsLoading(false));
  }, []);

  const refreshCommandOutput = useCallback(async () => {
    if (commandOutput?.title !== "/monitor") return;
    try {
      const content = await window.luma.runCommand("monitor");
      setCommandOutput({ title: "/monitor", content });
    } catch (error) {
      setCommandOutput({ title: "/monitor", content: error instanceof Error ? error.message : String(error) });
    }
  }, [commandOutput?.title]);

  const runPaletteCommand = useCallback(async (descriptor: CommandDescriptor) => {
    const command = descriptor.command.trim().toLowerCase();
    setCommandPaletteOpen(false);
    if (command === "/model" || command === "/model session") {
      setModelPickerScope(command === "/model session" ? "session" : "global");
    } else if (command === "/new" || command === "/clear") {
      if (modeRef.current === "teammates") window.dispatchEvent(new Event("luma:new-teammate-task"));
      else { useWorkspaceStore.getState().startNewChat(); setMode("agent"); }
    } else if (command === "/workspace") {
      try {
        const content = await window.luma.runCommand(descriptor.id);
        setCommandOutput({ title: descriptor.command, content });
      } catch (error) {
        setCommandOutput({ title: descriptor.command, content: error instanceof Error ? error.message : String(error) });
      }
    } else if (command === "/teammates" || command === "/agents") {
      setMode("teammates");
    } else if (command === "/tasks" || command === "/approvals") {
      setMode("teammates");
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("luma:teammates-section", { detail: command === "/tasks" ? "tasks" : "approvals" })), 0);
    } else if (command === "/files") {
      setMode("ide");
    } else if (command === "/git") {
      setMode("agent");
      setCodeInspectorVisible(true);
    } else if (["/find", "/search", "/history", "/history show", "/history delete", "/restore", "/plan", "/rename", "/summary:add"].includes(command)) {
      setCommandQuery(descriptor);
    } else if (["/status", "/version", "/doctor", "/monitor", "/tools", "/skills", "/plugins", "/mcp", "/schedules", "/memory", "/history list"].includes(command)) {
      try {
        const content = await window.luma.runCommand(descriptor.id);
        setCommandOutput({ title: descriptor.command, content });
      } catch (error) {
        setCommandOutput({ title: descriptor.command, content: error instanceof Error ? error.message : String(error) });
      }
    } else if (command === "/history prune") {
      if (await confirmAction("Permanently delete every saved Luma conversation? This cannot be undone.", { confirmLabel: "Delete all", danger: true })) {
        try {
          await window.luma.prompt("/history prune");
          const remaining = await window.luma.getHistory();
          if (remaining.length === 0) {
            useWorkspaceStore.getState().clearHistory();
            await window.luma.getSession();
            setCommandOutput({ title: descriptor.command, content: "Saved conversations were pruned and a fresh conversation was started." });
          } else {
            useWorkspaceStore.getState().syncHistory(remaining);
            setCommandOutput({ title: descriptor.command, content: "The active request prevented pruning. Cancel it, then try again." });
          }
        } catch (error) {
          setCommandOutput({ title: descriptor.command, content: error instanceof Error ? error.message : String(error) });
        }
      }
    } else if (command === "/compact" || command === "/auto") {
      await window.luma.prompt(command);
    } else if (command === "/copy") {
      window.dispatchEvent(new Event("luma:copy-last-response"));
    } else if (command === "/cancel") {
      await window.luma.cancel();
    } else if (command === "/fullscreen") {
      await window.luma.toggleFullscreen();
    } else if (command === "/help" || command === "/commands") {
      openCommandPalette();
    } else if (command === "/quit" || command === "/exit") {
      await window.luma.quit();
    } else {
      // The descriptor came from Core's registry, so Core owns this command.
      await window.luma.prompt(descriptor.command);
    }
  }, [chooseWorkspaceForCurrentScope, openCommandPalette]);

  const handleProjectFolderChange = useCallback(async (projectId: string, path: string) => {
    setProjectWorkspace(projectId, path);
    if (useWorkspaceStore.getState().activeProjectId !== projectId) return;
    setWorkspaceSwitching(true);
    try {
      const switched = await window.luma.setWorkspace(path);
      setWorkspacePath(switched.path);
    } finally {
      setWorkspaceSwitching(false);
    }
  }, [setProjectWorkspace]);

  useEffect(() => {
    document.documentElement.dataset.platform = window.luma.platform;
  }, []);

  useEffect(() => {
    window.luma.getWorkspace().then((workspaceInfo) => {
      setWorkspacePath(workspaceInfo.path);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!setupComplete) return;
    let cancelled = false;
    const activateWorkspace = async () => {
      setWorkspaceSwitching(true);
      try {
        if (activeProjectId) {
          const project = useWorkspaceStore.getState().projects.find((item) => item.id === activeProjectId);
          if (!project) return;
          let projectPath = project.workspacePath;
          if (!projectPath) {
            const selected = await window.luma.chooseProjectWorkspace();
            if (cancelled) return;
            if (selected.canceled || !selected.path) {
              selectProject(null);
              return;
            }
            projectPath = selected.path;
            setProjectWorkspace(project.id, projectPath);
          }
          const result = await window.luma.setWorkspace(projectPath);
          if (!cancelled) setWorkspacePath(result.path);
          return;
        }
        const result = await window.luma.getDefaultWorkspace();
        if (cancelled) return;
        const active = await window.luma.getWorkspace();
        if (active.path !== result.path) {
          const switched = await window.luma.setWorkspace(result.path);
          if (!cancelled) setWorkspacePath(switched.path);
        } else {
          setWorkspacePath(active.path);
        }
      } catch (error) {
        if (!cancelled) void alertUser(error instanceof Error ? error.message : String(error));
      } finally {
        if (!cancelled) setWorkspaceSwitching(false);
      }
    };
    void activateWorkspace();
    return () => { cancelled = true; };
  }, [activeProjectId, selectProject, setProjectWorkspace, setupComplete]);

  useEffect(() => {
    let mounted = true;
    let loadingSetup = false;

    const handleReady = async () => {
      if (!mounted || loadingSetup) return;
      loadingSetup = true;
      setConnected(true);
      setConnectionError("");
      try {
        const config = await window.luma.getSetupConfig();
        if (!mounted) return;
        void window.luma.getCommands().then((items) => { if (mounted) setCommands(items); }).catch((reason) => {
          console.warn("Unable to load Core command registry", reason);
        });
        if (config) {
          setSetupConfig(config);
          setSetupComplete(true);
        }
        setConnectionState("connected");
      } catch (reason) {
        if (!mounted) return;
        setConnectionError(reason instanceof Error ? reason.message : String(reason));
        setConnectionState("failed");
      } finally {
        loadingSetup = false;
      }
    };

    const unsubscribe = window.luma.onEvent((event: unknown) => {
      if (typeof event !== "object" || event === null) return;
      const message = event as { type?: string; data?: { message?: string; category?: string; event?: RuntimeEvent } };
      if (message.type === "ready") void handleReady();
      if (message.type === "runtime_notice" && message.data?.event) {
        const notice = message.data.event;
        setRuntimeNotices((current) => current.some((item) => item.event_id === notice.event_id)
          ? current
          : [notice, ...current].slice(0, 25));
      }
      if (message.type === "error" && message.data?.category === "initialization_failed") {
        setConnected(false);
        setConnectionError(message.data.message ?? "Luma Core failed to start.");
        setConnectionState("failed");
      }
      if (message.type === "process_exited") {
        setConnected(false);
        setConnectionError("Luma Core stopped unexpectedly.");
        setConnectionState("failed");
      }
    });

    window.luma
      .getStatus()
      .then((status: { connected: boolean }) => {
        if (mounted && status.connected) void handleReady();
      })
      .catch((reason: unknown) => {
        if (!mounted) return;
        setConnectionError(reason instanceof Error ? reason.message : String(reason));
        setConnectionState("failed");
      });

    const openVoiceSettings = () => { setSettingsSection("voice"); setSettingsOpen(true); };
    window.addEventListener("luma:open-voice-settings", openVoiceSettings);
    const unsubscribeSettings = window.luma.onOpenSettings(() => {
      setSettingsOpen(true);
    });
    const unsubscribeNewChat = window.luma.onNewChat(() => {
      if (modeRef.current === "teammates") {
        window.dispatchEvent(new Event("luma:new-teammate-task"));
      } else {
        useWorkspaceStore.getState().startNewChat();
        setMode("agent");
      }
    });
    const unsubscribeOpenWorkspace = window.luma.onOpenWorkspace(() => {
      void chooseWorkspaceForCurrentScope().catch((error) => {
        void alertUser(error instanceof Error ? error.message : String(error));
      });
    });
    const unsubscribeToggleSidebar = window.luma.onToggleSidebar(() => {
      setSidebarVisible((visible) => !visible);
    });
    const unsubscribeWorkspace = window.luma.onWorkspaceChanged((path) => {
      setWorkspacePath(path);
      setSelectedFile(null);
    });
    const unsubscribeTitlebarStatus = window.luma.onTitlebarStatus((status) => {
      setTitlebarStatus(status ? { text: status.text, color: status.color as TitlebarStatus["color"] } : null);
    });

    const onKeyDown = (event: KeyboardEvent) => {
      // Never steal keys from text editing or the embedded terminal: Option+Arrow
      // moves by word, and Ctrl+B/K/N/... are shell and editor commands.
      const inTerminal = isTerminalTarget(event);
      const inTextField = event.target instanceof Element
        && event.target.closest("input, textarea, select, [contenteditable='true'], .monaco-editor") !== null;
      if (inTerminal || (event.altKey && inTextField)) return;
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        navigateBack();
        return;
      }
      if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        navigateForward();
        return;
      }
      if (isPrimaryModifier(event) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        if (modeRef.current === "teammates") {
          window.dispatchEvent(new Event("luma:new-teammate-task"));
        } else {
          useWorkspaceStore.getState().startNewChat();
          setMode("agent");
        }
        return;
      }
      if (isPrimaryModifier(event) && event.key.toLowerCase() === "g") {
        const activeElement = document.activeElement;
        const isEditing = activeElement instanceof HTMLElement && (
          activeElement.isContentEditable
          || activeElement.matches("textarea, select, [role='textbox'], input:not([type='button']):not([type='checkbox']):not([type='radio']):not([type='submit']):not([type='reset'])")
        );
        if (isEditing || event.isComposing) return;
        event.preventDefault();
        setSettingsOpen(false);
        setModelPickerScope("global");
        return;
      }
      if (isPrimaryModifier(event) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (commandPaletteOpen) setCommandPaletteOpen(false);
        else openCommandPalette();
        return;
      }
      if (isPrimaryModifier(event) && event.key === ",") {
        event.preventDefault();
        setSettingsOpen(true);
        return;
      }
      if (isPrimaryModifier(event) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setSidebarVisible((visible) => !visible);
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeSettings();
      window.removeEventListener("luma:open-voice-settings", openVoiceSettings);
      unsubscribeNewChat();
      unsubscribeOpenWorkspace();
      unsubscribeToggleSidebar();
      unsubscribeWorkspace();
      unsubscribeTitlebarStatus();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [chooseWorkspaceForCurrentScope, commandPaletteOpen, navigateBack, navigateForward, openCommandPalette]);

  if (connectionState !== "connected") {
    return <CoreConnectionScreen
      state={connectionState}
      error={connectionError}
      onRetry={() => {
        setConnectionError("");
        setConnectionState("connecting");
        void window.luma.retryConnection().then(async () => {
          const config = await window.luma.getSetupConfig();
          setConnected(true);
          if (config) {
            setSetupConfig(config);
            setSetupComplete(true);
          }
          setConnectionState("connected");
        }).catch((reason: unknown) => {
          setConnectionError(reason instanceof Error ? reason.message : String(reason));
          setConnectionState("failed");
        });
      }}
      onSwitchCore={async (settings) => {
        setConnectionError("");
        setConnectionState("connecting");
        try {
          await window.luma.setCoreBinary(settings);
          const config = await window.luma.getSetupConfig();
          setConnected(true);
          if (config) {
            setSetupConfig(config);
            setSetupComplete(true);
          }
          setConnectionState("connected");
        } catch (reason) {
          setConnectionError(reason instanceof Error ? reason.message : String(reason));
          setConnectionState("failed");
          throw reason;
        }
      }}
    />;
  }

  if (!setupComplete) {
    return (
      <div className="luma-app-enter"><SetupWizard
          onComplete={() => {
            void window.luma.getSetupConfig().then((config) => {
              setSetupConfig(config);
              setSetupComplete(true);
            }).catch((reason: unknown) => {
              setConnectionError(reason instanceof Error ? reason.message : String(reason));
            });
          }}
        /></div>
    );
  }

  return (
    <div
      className="
        luma-app-shell luma-app-enter flex h-screen w-screen
        flex-row overflow-hidden
        bg-[var(--luma-bg)]
        text-[var(--luma-text)]
      "
      data-workspace={mode === "teammates" ? "teammates" : "code"}
      data-sidebar-open={sidebarVisible}
    >
      {/* Live region for screen reader announcements */}
      <div id="luma-announcer" aria-live="polite" className="sr-only" />
      {commandPaletteOpen && <CommandPalette commands={commands} loading={commandsLoading} onClose={() => setCommandPaletteOpen(false)} onSelect={(command) => void runPaletteCommand(command)} />}
      <RuntimeNoticeCenter
        notices={runtimeNotices}
        onDismiss={(eventId) => setRuntimeNotices((current) => current.filter((notice) => notice.event_id !== eventId))}
        onDismissAll={() => setRuntimeNotices([])}
      />
      {commandOutput && <CommandOutputDialog title={commandOutput.title} content={commandOutput.content} onClose={() => setCommandOutput(null)} onOpenFile={(path) => { setSelectedFile(path); setMode("ide"); setCommandOutput(null); }} onRefresh={commandOutput.title === "/monitor" ? refreshCommandOutput : undefined} />}
      {commandQuery && <CommandQueryDialog
        title={({
          "/search": "Search workspace",
          "/history": "Search conversations",
          "/history show": "Inspect saved conversation",
          "/history delete": "Delete saved conversation",
          "/restore": "Restore saved conversation",
          "/plan": "Plan a task",
          "/rename": "Rename conversation",
          "/summary:add": "Save conversation summary",
        } as Record<string, string>)[commandQuery.command] ?? "Run command"}
        placeholder={({
          "/search": "Search text or filename…",
          "/history": "Search text; optional workspace:, model:, tool: filters…",
          "/history show": "Conversation ID…",
          "/history delete": "Conversation ID…",
          "/restore": "Conversation ID…",
          "/plan": "Describe the task to plan…",
          "/rename": "New conversation title…",
          "/summary:add": "Write a concise summary…",
        } as Record<string, string>)[commandQuery.command] ?? "Enter a value…"}
        onClose={() => setCommandQuery(null)}
        onRun={(query) => {
          const selected = commandQuery;
          setCommandQuery(null);
          const run = async () => {
            if (selected.command === "/restore") {
              await window.luma.restoreChat(query);
              setCommandOutput({ title: selected.command, content: `Restoring conversation ${query}.` });
              return;
            }
            if (selected.command === "/plan") {
              await window.luma.prompt(`/plan ${query}`);
              return;
            }
            if (selected.command === "/rename") {
              const content = await window.luma.runCommand("rename", query);
              setCommandOutput({ title: selected.command, content });
              return;
            }
            if (selected.command === "/summary:add") {
              await window.luma.prompt(`/summary:add ${query}`);
              setCommandOutput({ title: selected.command, content: "Summary saved to the active conversation." });
              return;
            }
            if (selected.command === "/history delete") {
              const before = await window.luma.getHistory();
              await window.luma.prompt(`/history delete ${query}`);
              const history = await window.luma.getHistory();
              useWorkspaceStore.getState().syncHistory(history);
              const existed = before.some((chat) => chat.id === query);
              const remains = history.some((chat) => chat.id === query);
              const content = !existed ? `Saved conversation ${query} was not found.` : remains ? "The active conversation cannot be deleted. Start a new conversation first." : `Deleted saved conversation ${query}.`;
              setCommandOutput({ title: selected.command, content });
              return;
            }
            const content = await window.luma.runCommand(selected.id, query);
            setCommandOutput({ title: selected.command, content });
          };
          void run().catch((error) => setCommandOutput({ title: selected.command, content: error instanceof Error ? error.message : String(error) }));
        }}
      />}
      {tourOpen && <DesktopTour onFinish={finishTour} />}

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        initialSection={settingsSection}
        connected={connected}
        setupConfig={setupConfig}
        workspacePath={workspacePath}
        sidebarBlur={sidebarBlur}
        onSidebarBlurChange={setSidebarBlur}
        compactHistory={compactHistory}
        onCompactHistoryChange={setCompactHistory}
        reducedMotion={reducedMotion}
        onReducedMotionChange={setReducedMotion}
        sendWithEnter={sendWithEnter}
        onSendWithEnterChange={setSendWithEnter}
        autoScrollToLatest={autoScrollToLatest}
        onAutoScrollToLatestChange={setAutoScrollToLatest}
        showToolActivity={showToolActivity}
        onShowToolActivityChange={setShowToolActivity}
        onChangeModel={() => { setSettingsOpen(false); setModelPickerScope("global"); }}
        onOpenTour={() => { setSettingsOpen(false); setTourOpen(true); }}
        onRerunSetup={() => {
          setSettingsOpen(false);
          useSetupStore.getState().reset();
          setSetupComplete(false);
        }}
      />
      {modelPickerScope && <ModelPickerDialog scope={modelPickerScope} onClose={() => setModelPickerScope(null)} onChanged={(config) => { if (modelPickerScope === "global") setSetupConfig(config); }} />}

      <div className="flex min-h-0 min-w-0 flex-1">
        <div
          className="luma-sidebar-slot"
          style={{ width: sidebarVisible ? sidebarWidth : 0, flexBasis: sidebarVisible ? sidebarWidth : 0 }}
          data-open={sidebarVisible}
          aria-hidden={!sidebarVisible}
          inert={!sidebarVisible || workspaceSwitching}
        >
          <Sidebar mode={mode} onOpenChat={() => setMode("agent")} onOpenTeammates={() => setMode("teammates")} onProjectFolderChange={handleProjectFolderChange} teammatesSidebar={teammatesSidebar} sidebarBlur={sidebarBlur} sidebarVisible={sidebarVisible} onToggleSidebar={() => setSidebarVisible((visible) => !visible)} onSettings={(section) => { setSettingsSection(section); setSettingsOpen(true); }} />
        </div>
        {sidebarVisible && <div className="luma-sidebar-resize" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" aria-valuemin={200} aria-valuemax={420} aria-valuenow={sidebarWidth} tabIndex={0}
          onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.dataset.dragging = "true"; }}
          onPointerMove={(event) => { if (event.currentTarget.dataset.dragging !== "true") return; const slot = event.currentTarget.previousElementSibling as HTMLElement | null; if (slot) setSidebarWidth(Math.max(200, Math.min(420, event.clientX - slot.getBoundingClientRect().left))); }}
          onPointerUp={(event) => { event.currentTarget.dataset.dragging = "false"; }}
          onKeyDown={(event) => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); setSidebarWidth((width) => Math.max(200, Math.min(420, width + (event.key === "ArrowRight" ? 12 : -12)))); } }} />}

        <main className="luma-main-surface relative min-w-0 flex-1 overflow-hidden bg-[var(--luma-bg)]" aria-busy={workspaceSwitching} inert={workspaceSwitching}>
          {!sidebarVisible && <button type="button" className="luma-sidebar-reopen" onClick={() => setSidebarVisible(true)} aria-label="Open sidebar" title={`Open sidebar (${window.luma.platform === "darwin" ? "⌘" : "Ctrl"}+B)`}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></svg>
          </button>}
          <div key={`${mode}:${workspacePath}`} className="luma-view-transition h-full min-w-0">
          {mode === "teammates" && <TeammatesPanel onSidebarChange={setTeammatesSidebar} onOpenFile={(path) => { setSelectedFile(path); setMode("ide"); }} onHandoffToCode={(prompt) => { setCodeHandoffPrompt(prompt); setMode("agent"); }} sendWithEnter={sendWithEnter} onSendWithEnterChange={setSendWithEnter} autoScrollToLatest={autoScrollToLatest} onAutoScrollToLatestChange={setAutoScrollToLatest} showToolActivity={showToolActivity} onShowToolActivityChange={setShowToolActivity} onOpenSettings={() => { setSettingsSection("behavior"); setSettingsOpen(true); }} titlebarStatus={titlebarStatus} onTitlebarStatusSettled={clearTitlebarStatus} />}
          {mode === "agent" && <div className="luma-code-workspace flex h-full min-w-0">
            <div className="min-w-0 flex-1"><AgentView onChangeModel={setModelPickerScope} sendWithEnter={sendWithEnter} onSendWithEnterChange={setSendWithEnter} autoScrollToLatest={autoScrollToLatest} onAutoScrollToLatestChange={setAutoScrollToLatest} showToolActivity={showToolActivity} onShowToolActivityChange={setShowToolActivity} onOpenSettings={() => { setSettingsSection("behavior"); setSettingsOpen(true); }} workspacePath={workspacePath} onToggleInspector={() => setCodeInspectorVisible((visible) => !visible)} inspectorVisible={codeInspectorVisible} onOpenEditor={() => setMode("ide")} handoffPrompt={codeHandoffPrompt} onHandoffConsumed={() => setCodeHandoffPrompt("")} titlebarStatus={titlebarStatus} onTitlebarStatusSettled={clearTitlebarStatus} commands={commands} /></div>
            {codeInspectorVisible && <CodeInspector workspacePath={workspacePath} onOpenFile={(path) => { setSelectedFile(path); setMode("ide"); }} />}
          </div>}
          </div>
          {/* Keep the editor mounted after its first visit so unsaved edits survive switching modes. */}
          {ideVisited && <div className="absolute inset-0 min-w-0 bg-[var(--luma-bg)]" hidden={mode !== "ide"}>
            <IDEView
              key={workspacePath}
              visible={mode === "ide"}
              selectedFile={selectedFile}
              onFileSelect={setSelectedFile}
              onWorkspaceChange={setWorkspacePath}
              onChooseWorkspace={chooseWorkspaceForCurrentScope}
            />
          </div>}
          {workspaceSwitching && <div className="luma-workspace-switch-overlay"><span className="luma-progress-indicator" />Opening Project workspace…</div>}
        </main>
      </div>
    </div>
  );
}
