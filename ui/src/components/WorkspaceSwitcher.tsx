import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";
import type { ChatSummary } from "../protocol";
import { theme } from "../theme";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { ChoiceList } from "./ui/ChoiceList";
import { clampIndex } from "./ui/choices";
import { KeyHints } from "./ui/KeyHints";
import { SearchLine } from "./ui/SearchLine";
import { safeText } from "./ui/layout";
import { relativeTime } from "./relativeTime";

type WorkspaceEntry = {
  path: string;
  chats: ChatSummary[];
  latest: ChatSummary;
};

export function WorkspaceSwitcher({
  mode,
  chats,
  activeChatId,
  activeWorkspace,
  gitBranch,
  changedFiles,
  dashboardOutput,
  onRestore,
  onSwitchWorkspace,
  onClose,
}: {
  mode: "sessions" | "workspaces";
  chats: ChatSummary[];
  activeChatId: string | null;
  activeWorkspace: string;
  gitBranch?: string;
  changedFiles?: number;
  dashboardOutput?: string | null;
  onRestore: (id: string) => void;
  onSwitchWorkspace: (path: string, chatId?: string) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(0);
  const [query, setQuery] = useState("");
  const workspaces = useMemo(() => {
    const grouped = new Map<string, ChatSummary[]>();
    for (const chat of chats)
      grouped.set(chat.workspace, [
        ...(grouped.get(chat.workspace) ?? []),
        chat,
      ]);
    if (!grouped.has(activeWorkspace)) grouped.set(activeWorkspace, []);
    return [...grouped.entries()]
      .map(([path, items]) => ({
        path,
        chats: items,
        latest: items[0] ?? {
          id: "",
          created_at: 0,
          updated_at: 0,
          workspace: path,
          title: "New workspace session",
          messages: 0,
          summary: null,
        },
      }))
      .sort(
        (a, b) =>
          Number(b.path === activeWorkspace) -
            Number(a.path === activeWorkspace) ||
          b.latest.updated_at - a.latest.updated_at,
      );
  }, [chats, activeWorkspace]);
  const items = mode === "sessions" ? chats : workspaces;
  const filtered = items.filter((item) => {
    const label =
      mode === "sessions"
        ? (item as ChatSummary).title
        : (item as WorkspaceEntry).path;
    const workspace =
      mode === "sessions" ? (item as ChatSummary).workspace : "";
    return `${label} ${workspace}`.toLowerCase().includes(query.toLowerCase());
  });
  const current = filtered[clampIndex(selected, filtered.length)];
  // A typed absolute path is opened as written, whatever the list shows.
  const pathTyped = mode === "workspaces" && query.trim().startsWith("/");

  const activate = (item: ChatSummary | WorkspaceEntry) => {
    if (mode === "sessions") onRestore((item as ChatSummary).id);
    else {
      const workspace = item as WorkspaceEntry;
      onSwitchWorkspace(workspace.path, workspace.latest.id || undefined);
    }
    onClose();
  };
  const idOf = (item: ChatSummary | WorkspaceEntry) =>
    mode === "sessions" ? (item as ChatSummary).id : (item as WorkspaceEntry).path;

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      onClose();
      return;
    }
    if (key.return) {
      if (pathTyped) {
        onSwitchWorkspace(query.trim());
        onClose();
      }
      return;
    }
    if (key.upArrow || key.downArrow || key.tab) return;
    if (key.backspace || key.delete) {
      setQuery((value) => value.slice(0, -1));
      setSelected(0);
      return;
    }
    if (!key.ctrl && !key.meta && input) {
      setQuery((value) => value + input);
      setSelected(0);
    }
  });

  let dashboard: Record<string, unknown> | null = null;
  if (dashboardOutput) {
    try {
      dashboard = JSON.parse(dashboardOutput) as Record<string, unknown>;
    } catch {
      /* dashboard may still be loading */
    }
  }
  const tasks = Array.isArray(dashboard?.recent_tasks)
    ? dashboard.recent_tasks
    : [];
  const agents = Array.isArray(dashboard?.active_teammates)
    ? dashboard.active_teammates
    : [];
  const git =
    dashboard?.git && typeof dashboard.git === "object"
      ? (dashboard.git as Record<string, unknown>)
      : null;

  const rows = filtered.map((item) => {
    if (mode === "sessions") {
      const chat = item as ChatSummary;
      return {
        id: chat.id,
        label: safeText(chat.title),
        right: chat.id === activeChatId ? "current" : relativeTime(chat.updated_at),
      };
    }
    const workspace = item as WorkspaceEntry;
    const saved = workspace.chats.length;
    return {
      id: workspace.path,
      label: workspace.path.split("/").filter(Boolean).at(-1) || workspace.path,
      right:
        workspace.path === activeWorkspace
          ? "current"
          : `${saved} saved ${saved === 1 ? "session" : "sessions"}`,
    };
  });
  const detail =
    current === undefined
      ? []
      : mode === "sessions"
        ? [(current as ChatSummary).workspace, (current as ChatSummary).summary ?? ""]
        : [(current as WorkspaceEntry).path];

  return (
    <Box flexDirection="column">
      <SearchLine
        value={query}
        placeholder={
          mode === "sessions" ? "Search sessions" : "Search workspaces or type a path"
        }
      />
      <Box flexDirection="column" marginTop={1}>
        {rows.length === 0 ? (
          <Text color={theme.dim}>
            {pathTyped
              ? "Press Enter to open this path."
              : !query
                ? "No saved sessions yet. Describe a task to start one."
                : mode === "sessions"
                  ? "No session matches. Delete some text to see more."
                  : "No workspace matches. Type an absolute path to open one."}
          </Text>
        ) : (
          <ChoiceList
            items={rows}
            index={selected}
            onIndexChange={setSelected}
            onActivate={(id) => {
              const item = filtered.find((entry) => idOf(entry) === id);
              if (item) activate(item);
            }}
            active
            keys={!pathTyped}
          />
        )}
      </Box>
      {detail.filter(Boolean).length > 0 ? (
        <Box flexDirection="column" marginTop={1} marginLeft={2}>
          {detail.filter(Boolean).map((line, index) => (
            <Text key={index} wrap="truncate-middle" color={theme.dim}>
              {safeText(line).replace(/\s+/g, " ")}
            </Text>
          ))}
        </Box>
      ) : null}
      {mode === "workspaces" ? (
        <Box flexDirection="column" marginTop={1}>
          <Text wrap="truncate-middle" color={theme.dim}>{activeWorkspace}</Text>
          <Text color={theme.faint}>
            Git: {gitBranch ?? "loading"}, {changedFiles ?? "…"} changed
          </Text>
          <Text color={theme.faint}>
            Recent tasks: {tasks.length}, active Teammates: {agents.length}
          </Text>
          {git && typeof git.branch === "string" ? (
            <Text color={theme.faint}>Branch: {git.branch}</Text>
          ) : null}
          {tasks.slice(0, 4).map((task, index) => {
            const value = task as Record<string, unknown>;
            return (
              <Text key={String(value.id ?? index)} wrap="truncate" color={theme.dim}>
                {safeText(String(value.title ?? value.request ?? "Task"))}  {String(value.status ?? "unknown")}
              </Text>
            );
          })}
          {agents.slice(0, 4).map((agent, index) => {
            const value = agent as Record<string, unknown>;
            return (
              <Text key={String(value.id ?? index)} wrap="truncate" color={theme.dim}>
                {safeText(String(value.name ?? "Teammate"))}  {String(value.status ?? "active")}
              </Text>
            );
          })}
          {!dashboard ? (
            <Text color={theme.faint}>Loading project activity…</Text>
          ) : null}
        </Box>
      ) : null}
      <Box marginTop={1}>
        <KeyHints
          hints={["↑↓ move", mode === "sessions" ? "enter reopen" : "enter switch", "or click"]}
          close={{ label: "esc close", onClose }}
        />
      </Box>
    </Box>
  );
}
