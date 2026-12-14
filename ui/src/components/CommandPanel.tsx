import { Box, Text, useInput } from "ink";
import type { DOMElement } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";

import { theme } from "../theme";
import { useTerminalMouse } from "../hooks/useTerminalMouse";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { APPROVAL_DELAY_MS } from "../approval";
import { ActionRow } from "./ui/ActionRow";
import type { Action } from "./ui/ActionRow";
import { ChoiceList } from "./ui/ChoiceList";
import { clampIndex, moveIndex } from "./ui/choices";
import { parseDiff } from "./ui/diff";
import { KeyHints } from "./ui/KeyHints";
import { safeText } from "./ui/layout";
import { GIT_VIEWS, panelKind, recordActions, rowActivation } from "./panels/keys";
import type { PanelId, PanelRecord } from "./panels/keys";
import { InfoPanel } from "./panels/InfoPanel";
import { GitViews, PAGE, PagedOutput, previewLength } from "./panels/PreviewPanel";
import { RecordDetail } from "./panels/RecordsPanel";
import { fileMatches, parseRecords, recordChoice, recordKey } from "./panels/records";

/** What the typed line is for, in the panels that take one. */
const prompts: Partial<Record<PanelId, string>> = {
  search: "Type a pattern, then press Enter",
  files: "Workspace root. Type a folder path, then press Enter",
  find_files: "Type part of a path, then press Enter",
  history: "Type to search; workspace:, model: and tool: filter. Press Enter",
  memory: "Type to filter, then press Enter",
  history_show: "Conversation ID: type a saved conversation's ID",
  history_delete: "ID to permanently delete: type the exact conversation ID",
  history_prune: "Type confirm to permanently delete all saved conversations",
};

/** The word for what Enter does with a typed line. */
const submitWord: Partial<Record<PanelId, string>> = {
  search: "search",
  files: "open",
  find_files: "find",
  history: "search",
  memory: "filter",
  history_show: "show",
  history_delete: "delete",
  history_prune: "delete all",
};

const empty: Partial<Record<PanelId, string>> = {
  tasks: "No tasks yet. Give a Teammate something to do with /teammates.",
  approvals: "No pending approvals. Press Esc to return.",
  schedules: "Nothing is scheduled. Ask Luma to schedule a task.",
  memory: "No saved memory matches. Ask Luma to remember something.",
  history: "No saved conversation matches. Try other words.",
  search: "Nothing matched. Try another pattern.",
  find_files: "No file matched. Try part of its name.",
  files: "This folder is empty. Type another path.",
  git: "No changed files.",
  mcp: "No MCP servers are configured. Add one with luma mcp.",
  plugins: "No plugins are installed. Add one with luma plugins.",
  notifications: "No notifications. New activity from Teammates will appear here.",
  proposals: "No open suggestions from Teammates.",
  sources: "No event sources. Add a watched folder or webhook from /sources.",
  triggers: "No event triggers. Add one from /triggers.",
  groups: "No Teammate groups have been created.",
};

const isDiffView = (view: string) => view.startsWith("diff");

export function CommandPanel({
  id,
  output,
  loading,
  error,
  onRun,
  onAttach,
  onAction,
  onOpenTask,
  onDismissNotice,
  onClose,
}: {
  id: PanelId;
  output: string | null;
  loading: boolean;
  error: string | null;
  onRun: (id: string, query: string | null) => void;
  onAttach: (path: string) => void;
  onAction: (
    action: "task_cancel" | "task_retry" | "task_approve" | "approval_resolve" | "mcp_set_enabled" | "mcp_remove" | "plugin_set_enabled" | "plugin_uninstall" | "schedule_set_enabled" | "schedule_delete" | "memory_delete" | "history_restore" | "notification_read" | "proposal_resolve" | "source_set_enabled" | "source_delete" | "trigger_set_enabled" | "trigger_delete",
    id: string,
    allowed?: boolean,
  ) => void;
  onOpenTask?: (taskId: string) => void;
  onDismissNotice: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [gitView, setGitView] = useState("status");
  const [outputOffset, setOutputOffset] = useState(0);
  const [filter, setFilter] = useState("");
  const [filtering, setFiltering] = useState(false);
  const rootElement = useRef<DOMElement>(null);
  const filterElement = useRef<DOMElement>(null);
  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;
  const kind = panelKind(id);

  // A refresh empties `output` while it loads, and reading a file replaces it
  // with the file's text. The last list and the last preview are kept apart.
  const reading = useRef(false);
  const [shown, setShown] = useState<{ list: string | null; preview: string | null }>({
    list: output,
    preview: null,
  });
  useEffect(() => {
    if (output === null) return;
    setShown((current) =>
      reading.current ? { ...current, preview: output } : { list: output, preview: null },
    );
  }, [output]);
  const list = shown.list;

  const allRecords = useMemo(() => (list ? parseRecords(id, list) : []), [id, list]);
  const needle = filter.toLocaleLowerCase();
  const records = useMemo(
    () =>
      id === "tasks" && needle
        ? allRecords.filter((record) => JSON.stringify(record).toLocaleLowerCase().includes(needle))
        : allRecords,
    [id, allRecords, needle],
  );

  // The choice is remembered by record, not by position, because a refresh can
  // reorder or remove rows.
  const keys = records.map(recordKey);
  const chosen = useRef<{ key: string; index: number } | null>(null);
  const settledAt = useRef(0);
  const [, redraw] = useState(0);
  const found = chosen.current ? keys.indexOf(chosen.current.key) : -1;
  const selected =
    found >= 0 ? found : clampIndex(chosen.current?.index ?? 0, records.length);
  if (records.length > 0) {
    // Another record slid under the highlight without the user choosing it.
    if (chosen.current && found < 0) settledAt.current = Date.now();
    chosen.current = { key: keys[selected]!, index: selected };
  }
  const active: PanelRecord | undefined = records[selected];
  const select = (index: number) => {
    const key = keys[index];
    if (key === undefined) return;
    chosen.current = { key, index };
    settledAt.current = 0;
    redraw((value) => value + 1);
  };

  const preview = shown.preview;
  const diffing = id === "git" && isDiffView(gitView);
  const matches = id === "search" && list !== null ? fileMatches(list) : null;
  const textShown = preview ?? matches ?? (records.length === 0 ? list : null);
  const filtered = useMemo(
    () =>
      textShown === null || !needle || id === "tasks"
        ? textShown
        : textShown.split("\n").filter((line) => line.toLocaleLowerCase().includes(needle)).join("\n"),
    [textShown, needle, id],
  );
  const total = filtered === null ? 0 : previewLength(filtered, diffing);
  const lastOffset = Math.max(0, total - PAGE);

  useEffect(() => setOutputOffset(0), [records.length, shown.preview]);
  useEffect(() => {
    if (id !== "tasks" && id !== "approvals" && id !== "monitor" && id !== "mcp") return;
    const interval = setInterval(
      () => onRunRef.current(id, null),
      id === "monitor" || id === "mcp" ? 5_000 : 3_000,
    );
    return () => clearInterval(interval);
  }, [id]);

  const run = (target: string, argument: string | null) => {
    reading.current = target === "read_file";
    onRun(target, argument);
  };

  const showGit = (view: string) => {
    if (view === "stage" || view === "unstage") {
      setGitView(view);
      setQuery("");
      return;
    }
    if (view === "diff_selected") {
      if (typeof active?.path !== "string") return;
      view = `diff:${active.path}`;
    }
    setGitView(view);
    setOutputOffset(0);
    run("git", view);
  };

  /** Opens a file or folder row. */
  const open = (record: PanelRecord, byClick: boolean) => {
    if (typeof record.path !== "string") return;
    if (record.directory === true) run("files", record.path);
    // In the workspace list a click attaches; Enter reads.
    else if (byClick && id === "files") onAttach(record.path);
    else run("read_file", record.path);
  };

  const act = (action: string, record: PanelRecord | undefined) => {
    if (!record || !recordActions(id, record).some((offered) => offered.id === action)) return;
    if (Date.now() - settledAt.current < APPROVAL_DELAY_MS) return;
    const recordId = String(record.id);
    if (action === "approve") onAction("approval_resolve", recordId, true);
    else if (action === "deny") onAction("approval_resolve", recordId, false);
    else if (action === "toggle") onAction("mcp_set_enabled", recordId, record.enabled !== true);
    else if (action === "remove") onAction("mcp_remove", recordId);
    else if (action === "plugin_toggle") onAction("plugin_set_enabled", recordId, record.enabled !== true);
    else if (action === "plugin_remove") onAction("plugin_uninstall", recordId);
    else if (action === "schedule_toggle") onAction("schedule_set_enabled", recordId, record.enabled !== true);
    else if (action === "schedule_remove") onAction("schedule_delete", recordId);
    else if (action === "memory_remove") onAction("memory_delete", recordId);
    else if (action === "notification_read") onAction("notification_read", recordId);
    else if (action === "proposal_accept") onAction("proposal_resolve", recordId, true);
    else if (action === "proposal_dismiss") onAction("proposal_resolve", recordId, false);
    else if (action === "source_toggle") onAction("source_set_enabled", recordId, record.enabled !== true);
    else if (action === "source_remove") onAction("source_delete", recordId);
    else if (action === "trigger_toggle") onAction("trigger_set_enabled", recordId, record.enabled !== true);
    else if (action === "trigger_remove") onAction("trigger_delete", recordId);
    else if (action === "history_restore") onAction("history_restore", recordId);
    else if (action === "approve_task") onAction("task_approve", recordId);
    else if (action === "cancel") onAction("task_cancel", recordId);
    else if (action === "retry") onAction("task_retry", recordId);
    else if (action === "attach") onAttach(String(record.path));
    else if (action === "read" || action === "browse") open(record, false);
    else if (action === "diff") showGit(`diff:${String(record.path)}`);
  };

  /** What Enter does where it does not simply open or select a row. */
  const submit = () => {
    const typed = query.trim();
    if (id === "git" && (gitView === "stage" || gitView === "unstage")) {
      if (typed) run("git", `${gitView}:${typed}`);
    } else if (id === "git") run("git", gitView);
    else if (id === "files" && typed) run("files", typed);
    else if ((id === "files" || id === "find_files") && active) open(active, false);
    else if (id === "find_files") {
      if (typed) run("find_files", typed);
    } else if (id === "history_show" || id === "history_delete" || id === "history_prune") {
      if (typed) run(id, typed);
    } else run(id, typed || null);
  };

  const jumpToChange = (direction: 1 | -1) => {
    if (filtered === null) return;
    const rows = parseDiff(filtered).rows;
    const isChange = (index: number) => rows[index]?.kind === "add" || rows[index]?.kind === "del";
    const current = rows.findIndex((_, index) => index >= outputOffset && isChange(index));
    const anchor = current < 0 ? outputOffset : current;
    for (let index = anchor + direction; index >= 0 && index < rows.length; index += direction)
      if (isChange(index)) {
        setOutputOffset(Math.min(index, lastOffset));
        return;
      }
  };

  /** Changing the filter is the user's own doing, so the choice starts over. */
  const changeFilter = (next: (value: string) => string) => {
    chosen.current = null;
    setFilter(next);
    setOutputOffset(0);
  };
  const startFilter = () => {
    setFiltering(true);
    changeFilter(() => "");
  };

  useTerminalMouse(rootElement, (event, contains) => {
    if (event.action === "wheel") {
      // Lists handle the wheel over their own rows.
      if (records.length === 0 || preview !== null)
        if (contains(rootElement.current))
          setOutputOffset((value) =>
            Math.max(0, Math.min(lastOffset, value + (event.wheelDirection === "down" ? 3 : -3))),
          );
      return;
    }
    if (event.action === "press" && event.button === 0 && contains(filterElement.current))
      startFilter();
  });

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      onClose();
      return;
    }
    if (key.ctrl && input.toLowerCase() === "d") {
      onDismissNotice();
      return;
    }
    if (key.upArrow || key.downArrow) {
      select(moveIndex(selected, key.downArrow ? 1 : -1, records.length));
      return;
    }
    if (key.pageUp) {
      setOutputOffset((value) => Math.max(0, value - 10));
      return;
    }
    if (key.pageDown) {
      setOutputOffset((value) => Math.min(lastOffset, value + 10));
      return;
    }
    if (key.ctrl && input.toLowerCase() === "f" && !filtering) {
      startFilter();
      return;
    }
    if (filtering) {
      if (key.return) {
        setFiltering(false);
        return;
      }
      if (key.backspace || key.delete) {
        changeFilter((value) => value.slice(0, -1));
        return;
      }
      if (!key.ctrl && !key.meta && input.length === 1) {
        changeFilter((value) => value + input);
        return;
      }
    }
    const letter = input.toLowerCase();
    if (id === "approvals" && (letter === "a" || letter === "d")) {
      act(letter === "a" ? "approve" : "deny", active);
      return;
    }
    if (id === "tasks" && letter === "a" && active?.status === "waiting_for_approval") {
      act("approve_task", active);
      return;
    }
    if (id === "mcp" && (letter === "e" || letter === "x")) {
      act(letter === "e" ? "toggle" : "remove", active);
      return;
    }
    if (id === "plugins" && (letter === "e" || letter === "x")) {
      act(letter === "e" ? "plugin_toggle" : "plugin_remove", active);
      return;
    }
    if (id === "schedules" && (letter === "e" || letter === "x")) {
      act(letter === "e" ? "schedule_toggle" : "schedule_remove", active);
      return;
    }
    if (id === "memory" && letter === "x") {
      act("memory_remove", active);
      return;
    }
    if (id === "notifications" && letter === "r") {
      act("notification_read", active);
      return;
    }
    if (id === "proposals" && (letter === "a" || letter === "d")) {
      act(letter === "a" ? "proposal_accept" : "proposal_dismiss", active);
      return;
    }
    if ((id === "sources" || id === "triggers") && (letter === "e" || letter === "x")) {
      act(letter === "e" ? (id === "sources" ? "source_toggle" : "trigger_toggle") : (id === "sources" ? "source_remove" : "trigger_remove"), active);
      return;
    }
    if (id === "history" && letter === "r") {
      act("history_restore", active);
      return;
    }
    if (id === "tasks" && (letter === "c" || letter === "r")) {
      act(letter === "c" ? "cancel" : "retry", active);
      return;
    }
    if (id === "git") {
      // Digits choose a view until a path is being typed.
      const view = GIT_VIEWS.find((item) => item.keyName === input && item.id !== "diff_selected");
      if (view && !query) {
        showGit(view.id);
        return;
      }
      if (letter === "d" && typeof active?.path === "string") {
        showGit(`diff:${active.path}`);
        return;
      }
      if (diffing && (letter === "n" || letter === "p")) {
        jumpToChange(letter === "n" ? 1 : -1);
        return;
      }
    }
    if (key.return) {
      if (id === "tasks" && typeof active?.id === "string") {
        onOpenTask?.(active.id);
        return;
      }
      // Enter never acts on an approval.
      submit();
      return;
    }
    if (key.backspace || key.delete) {
      setQuery((value) => value.slice(0, -1));
      return;
    }
    if ((id === "files" || id === "find_files") && letter === "a" && active && active.directory !== true && typeof active.path === "string") {
      onAttach(active.path);
      return;
    }
    if (!key.ctrl && !key.meta && input && input.length === 1)
      setQuery((value) => value + input);
  });

  const staging = id === "git" && (gitView === "stage" || gitView === "unstage");
  const prompt = staging ? "Workspace-relative path: type it, then press Enter" : prompts[id];
  const submitLabel = staging ? gitView : submitWord[id];
  const listShown = kind !== "info" || id === "context";
  const rows = listShown ? records.map((record, index) => recordChoice(id, record, index)) : [];
  const offered: Action[] = active && listShown ? recordActions(id, active) : [];
  const typedAction: Action[] =
    query.trim() && submitLabel ? [{ id: "submit", label: submitLabel, keyName: "enter" }] : [];
  const actions = [...offered.filter(() => !typedAction.length), ...typedAction];
  const nothing =
    !loading && !error && list !== null && records.length === 0 &&
    (list.trim() === "" || list.trim() === "[]" || /^\{\s*("[a-z_]+": \[\],?\s*)+\}$/.test(list.trim()) || (id === "git" && gitView === "status_json"));
  const filterShown = filtering || filter !== "";

  return (
    <Box ref={rootElement} flexDirection="column">
      {id === "git" ? <GitViews view={gitView} onChoose={showGit} /> : null}
      {prompt ? (
        <Text color={query ? theme.hi : theme.faint}>
          {query ? safeText(query) : ""}
          <Text color={theme.acc}>█</Text>
          {query ? "" : ` ${prompt}`}
        </Text>
      ) : null}
      {id === "tasks" || filterShown ? (
        <Box ref={filterElement}>
          <Text color={filterShown ? theme.hi : theme.faint}>
            {filtering
              ? `Filter: ${filter}█`
              : filter
                ? `Filter: ${filter}`
                : "ctrl+f to filter tasks"}
          </Text>
        </Box>
      ) : null}
      {id === "context" ? (
        <Text color={theme.dim}>
          Source inventory, not a raw dump of hidden provider/system instructions.
          Select an instruction file to inspect it.
        </Text>
      ) : null}
      {loading && list === null ? <Text color={theme.dim}>Loading…</Text> : null}
      {loading && reading.current ? <Text color={theme.dim}>Loading…</Text> : null}
      {error ? (
        <Text color={theme.rem}>{safeText(error).replace(/\s+/g, " ")} Press Esc to close.</Text>
      ) : null}
      {nothing ? <Text color={theme.dim}>{empty[id] ?? "Nothing to show. Press Esc to close."}</Text> : null}
      {rows.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <ChoiceList
            items={rows}
            index={selected}
            onIndexChange={select}
            onActivate={(rowId) => {
              const record = records[rows.findIndex((row) => row.id === rowId)];
              if (record && id === "tasks" && typeof record.id === "string") onOpenTask?.(record.id);
              else if (record && rowActivation(id) === "open") open(record, true);
            }}
            active
            keys={false}
            hover={!records.some((record) => recordActions(id, record).length > 0)}
          />
        </Box>
      ) : null}
      {active && (kind === "records" || id === "context") ? (
        <RecordDetail id={id} record={active} />
      ) : null}
      {active && id === "search" && typeof active.snippet === "string" ? (
        <Box marginTop={1} marginLeft={2}>
          <Text color={theme.dim}>{safeText(active.snippet)}</Text>
        </Box>
      ) : null}
      {actions.length > 0 ? (
        <Box marginTop={1}>
          <ActionRow
            actions={actions}
            onAction={(action) => (action === "submit" ? submit() : act(action, active))}
            active
          />
        </Box>
      ) : null}
      {kind === "info" && id !== "context" && list !== null && !nothing ? (
        <Box marginTop={1}>
          <InfoPanel id={id} output={filtered ?? list} records={records} offset={outputOffset} />
        </Box>
      ) : null}
      {kind !== "info" && !nothing && filtered !== null ? (
        <Box marginTop={1}>
          <PagedOutput text={filtered} offset={outputOffset} isDiff={diffing} />
        </Box>
      ) : null}
      <Box marginTop={1}>
        <KeyHints
          hints={[
            ...(rows.length ? ["↑↓ select"] : []),
            ...(id === "tasks" && rows.length ? ["enter details"] : []),
            ...(diffing ? ["n/p next/previous change"] : []),
            ...(total > PAGE ? ["pgup/pgdn scroll"] : []),
            ...(id !== "tasks" && !rows.length && list !== null ? ["ctrl+f filter"] : []),
            ...(id === "mcp" && rows.length ? ["e enable/disable", "x remove"] : []),
            ...(id === "plugins" && rows.length ? ["e enable/disable", "x uninstall"] : []),
            ...(id === "schedules" && rows.length ? ["e pause/resume", "x delete"] : []),
            ...(id === "memory" && rows.length ? ["x forget"] : []),
            ...(id === "notifications" && rows.length ? ["r mark read"] : []),
            ...(id === "proposals" && rows.length ? ["a accept", "d dismiss"] : []),
            ...((id === "sources" || id === "triggers") && rows.length ? ["e enable/pause", "x remove"] : []),
            ...(id === "history" && rows.length ? ["r restore"] : []),
          ]}
          close={{ label: "esc close", onClose }}
        />
      </Box>
    </Box>
  );
}
