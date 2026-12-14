/**
 * One plain sentence for a single tool call, for people who don't want to see
 * commands, paths or JSON. Developer mode shows the full detail instead.
 */

export function humanizeToolName(name: string) {
  const text = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Bare-string inputs from older tools, mapped to the field each tool means. */
function plainInput(name: string, input: string): Record<string, unknown> | null {
  const value = input.trim();
  if (!value) return null;
  switch (name) {
    case "run_command": return { command: value };
    case "read_file": case "list_directory": case "write_file": case "patch_file": case "find_files": return { path: value };
    case "search_files": return { pattern: value };
    case "web_search": return { query: value };
    case "fetch_url": return { url: value };
    default: return null;
  }
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** Tool input as an object. Some runs record it as `tool_name {json}`. */
export function parseToolInput(name: string, input: string): Record<string, unknown> | null {
  const trimmed = input.trim();
  const unprefixed = trimmed.startsWith(`${name} `) ? trimmed.slice(name.length).trim() : trimmed;
  return parseObject(unprefixed) ?? plainInput(name, unprefixed);
}

export function field(data: Record<string, unknown> | null, keys: string[]) {
  for (const key of keys) {
    const value = data?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export function fileName(path: string | null) {
  if (!path) return null;
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  const last = parts[parts.length - 1];
  return !last || last === "." ? null : last;
}

export function site(url: string | null) {
  if (!url) return null;
  try { return new URL(url).hostname.replace(/^www\./, "") || null; }
  catch { return null; }
}

/** "pages/drafts/event-landing.html" → "event landing". */
function pageName(value: string | null) {
  const base = fileName(value)?.replace(/\.html?$/i, "");
  return base ? shorten(base.replace(/[-_]+/g, " ").trim(), 48) || null : null;
}

export function shorten(value: string, max = 70) {
  const single = value.replace(/\s+/g, " ");
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

const PATH_KEYS = ["path", "file_path", "filePath", "target", "directory", "dir"];

export const FIXED: Record<string, string> = {
  run_command: "Ran a command",
  computer_inspect: "Inspected the Luma Computer",
  computer_control: "Operated the Luma Computer",
  delete_file: "Deleted a file",
  move_file: "Moved a file",
  git_commit: "Committed the changes",
  git_stash: "Stashed the changes",
  git_switch: "Switched branches",
  run_checks: "Ran project checks",
  save_memory: "Saved a note",
  recall_memory: "Checked notes",
  set_my_role: "Updated its role",
  set_titlebar_status: "Updated its status",
  delegate_task: "Asked a teammate for help",
  message_teammate: "Messaged a teammate",
  get_delegated_task: "Checked on a teammate",
  list_delegated_tasks: "Checked on teammates",
  list_teammates: "Looked up the team",
  git_status: "Checked what changed",
  git_diff: "Looked at the changes",
  git_log: "Looked at the history",
  git_show: "Looked at a past change",
  git_blame: "Looked at who changed what",
  git_branches: "Looked at the branches",
  find_symbols: "Looked up code",
  find_references: "Looked up where code is used",
  find_todos: "Looked for to-dos",
  count_lines: "Counted lines",
  file_metadata: "Checked a file",
  inspect_project: "Looked over the project",
  list_skills: "Checked available skills",
  browser_automate: "Used the browser",
  analyze_codebase: "Looked over the code",
  git_changes: "Checked what changed",
  git_stage: "Staged changes",
  git_unstage: "Unstaged changes",
  git_revert: "Undid changes to files",
  github_get_repository: "Looked up the repository on GitHub",
  github_get_pull_request: "Looked at a pull request",
  github_get_pull_request_files: "Looked at a pull request's files",
  github_list_issues: "Looked at the issues",
  github_list_pull_requests: "Looked at the pull requests",
  github_list_pull_request_reviews: "Looked at a pull request's reviews",
  github_list_workflow_runs: "Checked the CI runs",
  github_create_issue: "Opened an issue",
  github_create_pull_request: "Opened a pull request",
  github_comment_on_issue: "Commented on GitHub",
  cache_read: "Read saved work",
  cache_list: "Looked through saved work",
  cache_write: "Saved work",
  cache_create_directory: "Made a folder for saved work",
  cache_delete: "Removed saved work",
  list_pages: "Looked through the Pages",
  list_routines: "Checked routines",
  load_routine: "Used a routine",
  propose_skill: "Drafted a skill",
  learn_workflow: "Drafted a routine",
  list_scheduled_tasks: "Checked the schedule",
  schedule_task: "Scheduled a task",
  cancel_scheduled_task: "Cancelled a scheduled task",
  create_monitor: "Set up a check",
  list_monitors: "Checked its monitors",
  stop_monitor: "Stopped a check",
  propose_action: "Suggested something for you to approve",
  add_task_dependency: "Ordered teammates' tasks",
  create_team: "Created a team",
  add_team_member: "Added someone to a team",
  list_teams: "Looked up the teams",
  ask_question: "Asked you a question",
  message_user: "Sent you a message",
  evaluate_agent: "Checked how a teammate is doing",
  execution_metrics: "Checked usage and timing",
};

export function friendlyToolLabel(name: string, input: string): string {
  const connector = /^mcp__(.+?)__(.+)$/.exec(name);
  if (connector) return `Used ${humanizeToolName(connector[1])}: ${humanizeToolName(connector[2]).toLowerCase()}`;
  const plugin = /^plugin__(.+?)__(.+)$/.exec(name);
  if (plugin) return `Used the ${humanizeToolName(plugin[1])} plugin: ${humanizeToolName(plugin[2]).toLowerCase()}`;
  if (FIXED[name]) return FIXED[name];

  const data = parseToolInput(name, input);
  const file = fileName(field(data, PATH_KEYS));
  switch (name) {
    case "web_search": {
      const query = field(data, ["query", "q"]);
      return query ? `Searched the web for ${shorten(query)}` : "Searched the web";
    }
    case "fetch_url": {
      const host = site(field(data, ["url"]));
      return host ? `Opened ${host}` : "Opened a page";
    }
    case "http_request": {
      const host = site(field(data, ["url"]));
      return host ? `Contacted ${host}` : "Contacted a service";
    }
    case "read_file": return file ? `Read ${file}` : "Read a file";
    case "write_file": return file ? `Wrote ${file}` : "Wrote a file";
    case "patch_file": return file ? `Edited ${file}` : "Edited a file";
    case "list_directory": return file ? `Looked in ${file}` : "Looked in the project folder";
    case "find_files": return "Looked for files";
    case "search_files": {
      const pattern = field(data, ["pattern", "query", "regex", "text"]);
      // Words read fine; a regular expression is noise to most people.
      return pattern && /^[\p{L}\p{N} '’-]+$/u.test(pattern) ? `Searched the files for “${shorten(pattern, 48)}”` : "Searched the files";
    }
    case "read_page": case "save_page": case "delete_page": {
      const page = pageName(field(data, ["name", "path"]));
      const verb = name === "read_page" ? "Read" : name === "save_page" ? "Saved" : "Deleted";
      return page ? `${verb} the ${page} Page` : `${verb} a Page`;
    }
    case "load_skill": {
      const skill = field(data, ["name", "skill"]);
      return skill ? `Used the ${skill} skill` : "Used a skill";
    }
    default:
      return humanizeToolName(name);
  }
}
