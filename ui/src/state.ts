export type Role =
  "user" | "assistant" | "tool" | "plan" | "preview" | "system" | "error";

export type ToolStatus = "running" | "success" | "failed";

export type ToolEvent = {
  id: string;
  name: string;
  status: ToolStatus;
  output?: string;
  timestamp: number;
};

export type PlanItem = {
  id: string;
  text: string;
  status: "pending" | "active" | "done";
};

import type {
  ChatSummary,
  CommandDescriptor,
  RuntimeEvent,
  SessionInfo,
} from "./protocol";
export type { SessionInfo } from "./protocol";

export type UiSessionInfo = SessionInfo & {
  contextSize?: number;
  branch?: string;
  dirty?: boolean;
};

/** What is known about one tool call, beyond its transcript text. */
export type ToolInfo = {
  name: string;
  /** Unknown for finished calls in a reopened chat. */
  input: string | null;
  running: boolean;
  failed: boolean;
  durationMs: number | null;
  startedAt: number | null;
  diff: string | null;
};

export interface Message {
  id: string;
  role: Role;
  content: string;
  timestamp: number;
  tool?: ToolInfo;
}

export type Status =
  | "idle"
  | "thinking"
  | "working"
  | "streaming"
  | "waiting"
  | "cancelling"
  | "done"
  | "error";

export interface UiState {
  connection: "connecting" | "connected" | "failed";
  connectionError: string | null;
  messages: Message[];
  session: UiSessionInfo;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cost_usd_micros: number;
    unpriced_calls?: number;
  };
  lastPromptTokens: number | null;
  status: Status;
  /** A cancel was sent and the core has not yet said it stopped. */
  cancelPending: boolean;
  activeTool: string | null;
  confirmation: { name: string; input: string } | null;
  question: { question_id: string; prompt: string; choices: string[] } | null;
  autoMode: boolean;
  executionMode: "normal" | "auto" | "plan" | "yolo";
  modeNotice: { mode: "normal" | "auto" | "plan" | "yolo"; text: string } | null;
  commands: CommandDescriptor[];
  commandOutput: { id: string; content: string } | null;
  gitStatus: {
    branch: string;
    files: Array<{ path: string; kind?: string }>;
  } | null;
  archivedChats: ChatSummary[];
  sessionTabs: ChatSummary[];
  activeChatId: string | null;
  commandLoading: boolean;
  commandError: string | null;
  runtimeNotices: RuntimeEvent[];
  planText: string | null;
  modelPicker: {
    scope: "global" | "session";
    stage: "providers" | "models";
    providers: import("./protocol").SupportedProvider[];
    models: import("./protocol").SupportedModel[];
    selectedProvider: import("./protocol").SupportedProvider | null;
    selectedApiKey: string | null;
    config: import("./protocol").AppConfig | null;
    loading: boolean;
    /** Saved models are shown while the provider is asked for new ones. */
    refreshing: boolean;
    error: string | null;
  } | null;
}

export const initialState: UiState = {
  connection: "connecting",
  connectionError: null,
  messages: [],

  session: {
    workspace: process.cwd(),
    provider: "unknown",
    model: "unknown",
    tools: [],
  },

  usage: {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    cost_usd_micros: 0,
  },
  lastPromptTokens: null,

  status: "idle",
  cancelPending: false,
  activeTool: null,
  confirmation: null,
  question: null,
  autoMode: true,
  executionMode: "auto",
  modeNotice: null,
  commands: [],
  commandOutput: null,
  gitStatus: null,
  archivedChats: [],
  sessionTabs: [],
  activeChatId: null,
  commandLoading: false,
  commandError: null,
  runtimeNotices: [],
  planText: null,
  modelPicker: null,
};
