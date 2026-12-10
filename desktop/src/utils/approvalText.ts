import { parseToolInput, shorten } from "./friendlyTool";

/** What the card says a teammate wants to do, and whether the raw detail is the point. */
export interface ApprovalDescription {
  /** Finishes "<Teammate> wants to …". */
  action: string;
  /**
   * Show the raw request without a click: it is the content to review (a plan,
   * an unknown tool), the action runs, writes or sends something, or the
   * headline had to shorten a value.
   */
  detailIsContent: boolean;
}

const text = (data: Record<string, unknown> | null, ...keys: string[]) => {
  for (const key of keys) {
    const value = data?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
};

const quoted = (value: string, max = 140) => `"${shorten(value, max)}"`;
const isCut = (value: string | null, max = 140) => value !== null && value.replace(/\s+/g, " ").length > max;

/** Tools whose full arguments should always be on screen when deciding. */
const ALWAYS_SHOW_DETAIL = new Set(["run_command", "write_file", "patch_file", "http_request", "delegate_task", "message_teammate"]);

function when(data: Record<string, unknown> | null) {
  const every = data?.every_minutes;
  if (typeof every === "number" && every > 0) {
    if (every % 1440 === 0) return every === 1440 ? "every day" : `every ${every / 1440} days`;
    if (every % 60 === 0) return every === 60 ? "every hour" : `every ${every / 60} hours`;
    return every === 1 ? "every minute" : `every ${every} minutes`;
  }
  const once = text(data, "once_at");
  if (once) return `once at ${once}`;
  const times = Array.isArray(data?.at) ? (data.at as unknown[]).filter((item): item is string => typeof item === "string") : [];
  const days = Array.isArray(data?.days) ? (data.days as unknown[]).filter((item): item is string => typeof item === "string") : [];
  if (times.length) return `at ${times.join(", ")}${days.length ? ` on ${days.join(", ")}` : ""}`;
  return null;
}

/** A plain sentence for an approval request, built from the tool and its arguments. */
export function describeApproval(tool: string, args: string): ApprovalDescription {
  const data = parseToolInput(tool, args);
  const sentence = (action: string, cut = false): ApprovalDescription => ({
    action,
    detailIsContent: cut || ALWAYS_SHOW_DETAIL.has(tool),
  });

  switch (tool) {
    case "approve_plan":
      return { action: "you to approve a plan", detailIsContent: true };
    case "set_my_role": {
      const role = text(data, "role");
      return sentence(role ? `set its role to ${quoted(role)}` : "set its role", isCut(role));
    }
    case "run_command": {
      const command = text(data, "command", "cmd");
      return sentence(command ? `run the command ${quoted(command)}` : "run a command", isCut(command));
    }
    case "write_file":
    case "patch_file": {
      // The whole path: the folder is what shows where it lands.
      const path = text(data, "path", "file_path", "filePath");
      const verb = tool === "write_file" ? "write" : "edit";
      return sentence(path ? `${verb} the file ${quoted(path, 200)}` : `${verb} a file`, isCut(path, 200));
    }
    case "http_request": {
      const method = (text(data, "method") ?? "GET").toUpperCase();
      const url = text(data, "url");
      return sentence(url ? `send a ${method} request to ${quoted(url, 200)}` : "send a web request", isCut(url, 200));
    }
    case "message_teammate": {
      const who = text(data, "teammate");
      const message = text(data, "message");
      const to = who ? `message ${who}` : "message a teammate";
      return sentence(message ? `${to}: ${quoted(message)}` : to, isCut(message));
    }
    case "delegate_task": {
      const task = text(data, "task");
      return sentence(task ? `hand a task to a teammate: ${quoted(task)}` : "hand work to a teammate", isCut(task));
    }
    case "schedule_task": {
      const title = text(data, "title");
      const timing = when(data);
      const what = title ? `schedule ${quoted(title, 80)}` : "schedule a task";
      return sentence(timing ? `${what} ${timing}` : what, isCut(title, 80));
    }
    case "cancel_scheduled_task":
      return sentence("cancel a scheduled task");
    default:
      return { action: `use ${tool.replace(/[_-]+/g, " ")}`, detailIsContent: true };
  }
}

/** The full headline: "Ada wants to set its role to "Reviewer"". */
export function approvalSentence(teammate: string, tool: string, args: string): string {
  const { action } = describeApproval(tool, args);
  return `${teammate} wants ${action.startsWith("you ") ? "" : "to "}${action}`;
}
