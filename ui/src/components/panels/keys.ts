/** Which layout a panel uses and what can be done with its rows. */

import type { Action } from "../ui/ActionRow";

export type PanelId =
  | "git" | "files" | "find_files" | "search" | "doctor" | "monitor" | "teammates"
  | "tasks" | "approvals" | "schedules" | "memory" | "history" | "history_show"
  | "history_delete" | "history_prune" | "workspace" | "status" | "version" | "tools"
  | "skills" | "plugins" | "mcp" | "context" | "notifications" | "proposals"
  | "sources" | "triggers" | "groups" | "presence" | "usage";

export function panelKind(id: PanelId): "records" | "preview" | "info" {
  if (["tasks", "approvals", "schedules", "memory", "history", "mcp", "plugins", "notifications", "proposals", "sources", "triggers", "groups"].includes(id)) return "records";
  return ["git", "files", "find_files", "search"].includes(id) ? "preview" : "info";
}

/**
 * What a click or Enter on a row does. Task details may be opened, but
 * approvals remain selection-only so a click can never resolve one.
 */
export function rowActivation(id: PanelId): "select" | "open" {
  return id === "files" || id === "find_files" || id === "tasks" ? "open" : "select";
}

export type PanelRecord = Record<string, unknown>;

const CANCELLABLE = ["queued", "running", "waiting_for_input", "waiting_for_approval"];
const RETRYABLE = ["failed", "interrupted"];

export function recordActions(id: PanelId, record: PanelRecord): Action[] {
  if (id === "tasks" && typeof record.id === "string") {
    const status = String(record.status);
    if (status === "waiting_for_approval") return [{ id: "approve_task", label: "approve", keyName: "a" }];
    if (CANCELLABLE.includes(status)) return [{ id: "cancel", label: "cancel", keyName: "c" }];
    if (RETRYABLE.includes(status)) return [{ id: "retry", label: "retry", keyName: "r" }];
  }
  if (id === "approvals" && typeof record.id === "string")
    return [
      { id: "approve", label: "approve", keyName: "a" },
      { id: "deny", label: "deny", keyName: "d" },
    ];
  if (id === "mcp" && typeof record.id === "string")
    return [
      { id: "toggle", label: record.enabled === true ? "disable" : "enable", keyName: "e" },
      { id: "remove", label: "remove", keyName: "x" },
    ];
  if (id === "plugins" && typeof record.id === "string")
    return [
      { id: "plugin_toggle", label: record.enabled === true ? "disable" : "enable", keyName: "e" },
      { id: "plugin_remove", label: "uninstall", keyName: "x" },
    ];
  if (id === "schedules" && typeof record.id === "string")
    return [
      { id: "schedule_toggle", label: record.enabled === true ? "pause" : "resume", keyName: "e" },
      { id: "schedule_remove", label: "delete", keyName: "x" },
    ];
  if (id === "memory" && typeof record.id === "string")
    return [{ id: "memory_remove", label: "forget", keyName: "x" }];
  if (id === "notifications" && typeof record.id === "string" && record.read_at == null)
    return [{ id: "notification_read", label: "mark read", keyName: "r" }];
  if (id === "proposals" && typeof record.id === "string" && record.status === "open")
    return [
      { id: "proposal_accept", label: "accept", keyName: "a" },
      { id: "proposal_dismiss", label: "dismiss", keyName: "d" },
    ];
  if (id === "sources" && typeof record.id === "string")
    return [
      { id: "source_toggle", label: record.enabled === true ? "pause" : "resume", keyName: "e" },
      { id: "source_remove", label: "remove", keyName: "x" },
    ];
  if (id === "triggers" && typeof record.id === "string")
    return [
      { id: "trigger_toggle", label: record.enabled === true ? "disable" : "enable", keyName: "e" },
      { id: "trigger_remove", label: "remove", keyName: "x" },
    ];
  if (id === "history" && typeof record.id === "string")
    return [{ id: "history_restore", label: "restore", keyName: "r" }];
  if (typeof record.path !== "string") return [];
  if (id === "files" || id === "find_files")
    return record.directory === true
      ? [{ id: "browse", label: "browse", keyName: "enter" }]
      : [
          { id: "read", label: "read", keyName: "enter" },
          { id: "attach", label: "attach", keyName: "a" },
        ];
  if (id === "git") return [{ id: "diff", label: "diff", keyName: "d" }];
  return [];
}

export const GIT_VIEWS = [
  { id: "status", label: "status", keyName: "1" },
  { id: "diff", label: "diff", keyName: "2" },
  { id: "log", label: "log", keyName: "3" },
  { id: "branches", label: "branches", keyName: "4" },
  { id: "stage", label: "stage", keyName: "5" },
  { id: "unstage", label: "unstage", keyName: "6" },
  { id: "diff_staged", label: "staged", keyName: "7" },
  { id: "status_json", label: "changed files", keyName: "8" },
  { id: "diff_selected", label: "diff selected", keyName: "d" },
] as const;
