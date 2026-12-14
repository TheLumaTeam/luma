import { humanizeToolName } from "./friendlyTool";

type Activity = { name: string; failed?: boolean; durationMs?: number };

type Phrase = { doing: string; done: (count: number) => string };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const times = (count: number) => (count === 1 ? "" : ` ${count} times`);

/** A phrase for work that reads the same however often it happened, e.g. "Checked the schedule 3 times". */
const repeated = (doing: string, done: string): Phrase => ({ doing, done: (count) => `${done}${times(count)}` });

const WEB: Phrase = { doing: "Checking the web", done: (count) => `Checked ${plural(count, "page")}` };
const SEARCH: Phrase = { doing: "Searching the web", done: (count) => (count === 1 ? "Searched the web" : `Ran ${count} web searches`) };
const FILES: Phrase = { doing: "Looking through files", done: (count) => `Looked through files ${count === 1 ? "once" : `${count} times`}` };
const EDITS: Phrase = { doing: "Editing files", done: (count) => `Made ${plural(count, "file change")}` };
const COMMANDS: Phrase = { doing: "Running a command", done: (count) => `Ran ${plural(count, "command")}` };
const COMPUTER_READ = repeated("Inspecting the Luma Computer", "Inspected the Luma Computer");
const COMPUTER_WRITE: Phrase = { doing: "Working in the Luma Computer", done: (count) => `Made ${plural(count, "change")} in the Luma Computer` };
const CODE = repeated("Studying the code", "Studied the code");
const GIT_READ = repeated("Checking the changes", "Checked the changes");
const GIT_WRITE = repeated("Updating the changes", "Updated the changes");
const GITHUB_READ = repeated("Checking GitHub", "Checked GitHub");
const GITHUB_WRITE: Phrase = { doing: "Posting to GitHub", done: (count) => `Posted to GitHub${times(count)}` };
const CACHE_READ = repeated("Checking saved work", "Checked saved work");
const CACHE_WRITE: Phrase = { doing: "Saving work", done: (count) => `Made ${plural(count, "change")} to saved work` };
const PAGES_READ = repeated("Checking the Pages", "Checked the Pages");
const PAGE_SAVE: Phrase = { doing: "Saving a Page", done: (count) => `Saved ${plural(count, "Page")}` };
const PAGE_DELETE: Phrase = { doing: "Deleting a Page", done: (count) => `Deleted ${plural(count, "Page")}` };
const RECALL: Phrase = { doing: "Checking notes", done: () => "Checked notes" };
const REMEMBER: Phrase = { doing: "Saving a note", done: () => "Saved a note" };
const SKILLS_LIST = repeated("Checking available skills", "Checked available skills");
const SKILL_LOAD: Phrase = { doing: "Loading a skill", done: (count) => `Used ${plural(count, "skill")}` };
const ROUTINES = repeated("Checking routines", "Checked routines");
const DRAFT: Phrase = { doing: "Drafting a reusable workflow", done: (count) => `Drafted ${plural(count, "reusable workflow")}` };
const SCHEDULE_READ = repeated("Checking the schedule", "Checked the schedule");
const SCHEDULE_WRITE: Phrase = { doing: "Updating the schedule", done: (count) => `Made ${plural(count, "schedule change")}` };
const DELEGATE: Phrase = { doing: "Asking a teammate", done: () => "Worked with teammates" };
const TEAMS = repeated("Organizing the team", "Organized the team");
const ROLE: Phrase = { doing: "Updating its role", done: () => "Updated its role" };
const ASK: Phrase = { doing: "Asking you a question", done: (count) => (count === 1 ? "Asked you a question" : `Asked you ${count} questions`) };
const PROPOSE: Phrase = { doing: "Writing up a suggestion", done: (count) => `Suggested ${plural(count, "thing")} for you to approve` };
const MESSAGE: Phrase = { doing: "Sending you a message", done: (count) => `Sent you ${plural(count, "message")}` };
const METRICS = repeated("Checking how work went", "Checked how work went");
const OTHER: Phrase = { doing: "Working", done: (count) => `Took ${plural(count, "other step")}` };

/** Every tool the core registers under a fixed name. Connector and plugin tools are named by their server below. */
export const PHRASES: Record<string, Phrase> = {
  web_search: SEARCH,
  fetch_url: WEB, http_request: WEB, browser_automate: WEB,
  read_file: FILES, list_directory: FILES, search_files: FILES, find_files: FILES, file_metadata: FILES,
  write_file: EDITS, patch_file: EDITS,
  run_command: COMMANDS,
  computer_inspect: COMPUTER_READ, computer_control: COMPUTER_WRITE,
  delete_file: EDITS, move_file: EDITS, git_commit: GIT_WRITE, git_stash: GIT_WRITE, git_switch: GIT_WRITE, run_checks: COMMANDS,
  analyze_codebase: CODE, inspect_project: CODE, find_symbols: CODE, find_references: CODE, find_todos: CODE, count_lines: CODE,
  git_status: GIT_READ, git_diff: GIT_READ, git_log: GIT_READ, git_show: GIT_READ, git_blame: GIT_READ, git_branches: GIT_READ, git_changes: GIT_READ,
  git_stage: GIT_WRITE, git_unstage: GIT_WRITE, git_revert: GIT_WRITE,
  github_get_repository: GITHUB_READ, github_get_pull_request: GITHUB_READ, github_get_pull_request_files: GITHUB_READ,
  github_list_issues: GITHUB_READ, github_list_pull_requests: GITHUB_READ, github_list_pull_request_reviews: GITHUB_READ, github_list_workflow_runs: GITHUB_READ,
  github_create_issue: GITHUB_WRITE, github_create_pull_request: GITHUB_WRITE, github_comment_on_issue: GITHUB_WRITE,
  cache_read: CACHE_READ, cache_list: CACHE_READ,
  cache_write: CACHE_WRITE, cache_create_directory: CACHE_WRITE, cache_delete: CACHE_WRITE,
  list_pages: PAGES_READ, read_page: PAGES_READ,
  save_page: PAGE_SAVE, delete_page: PAGE_DELETE,
  recall_memory: RECALL, save_memory: REMEMBER,
  list_skills: SKILLS_LIST, load_skill: SKILL_LOAD,
  list_routines: ROUTINES, load_routine: ROUTINES,
  propose_skill: DRAFT, learn_workflow: DRAFT,
  list_scheduled_tasks: SCHEDULE_READ,
  schedule_task: SCHEDULE_WRITE, cancel_scheduled_task: SCHEDULE_WRITE, create_monitor: SCHEDULE_WRITE, stop_monitor: SCHEDULE_WRITE,
  list_monitors: SCHEDULE_READ,
  propose_action: PROPOSE,
  delegate_task: DELEGATE, message_teammate: DELEGATE, get_delegated_task: DELEGATE, list_delegated_tasks: DELEGATE, list_teammates: DELEGATE, add_task_dependency: DELEGATE,
  create_team: TEAMS, add_team_member: TEAMS, list_teams: TEAMS,
  set_my_role: ROLE,
  ask_question: ASK,
  message_user: MESSAGE,
  evaluate_agent: METRICS, execution_metrics: METRICS,
};

/** One phrase per connector or plugin, so counts add up per server: "Used GitHub 3 times". */
const servers = new Map<string, Phrase>();

function phraseFor(name: string): Phrase {
  const fixed = PHRASES[name];
  if (fixed) return fixed;
  const server = /^(?:mcp|plugin)__(.+?)__.+$/.exec(name)?.[1];
  if (!server) return OTHER;
  let phrase = servers.get(server);
  if (!phrase) {
    const label = humanizeToolName(server);
    phrase = repeated(`Using ${label}`, `Used ${label}`);
    servers.set(server, phrase);
  }
  return phrase;
}

/** One plain line for a group of tool calls, such as "Searched the web · Checked 4 pages". */
export function summarizeActivity(tools: Activity[], running: boolean): string {
  // The title bar status is how a Teammate reports progress, not something it did.
  const visible = tools.filter((tool) => tool.name !== "set_titlebar_status");
  if (visible.length === 0) return running ? "Working…" : "Updated status";
  const current = running ? [...visible].reverse().find((tool) => tool.durationMs === undefined) : undefined;
  if (current) return `${phraseFor(current.name).doing}…`;
  const counts = new Map<Phrase, number>();
  for (const tool of visible) {
    const phrase = phraseFor(tool.name);
    counts.set(phrase, (counts.get(phrase) ?? 0) + 1);
  }
  const failed = visible.filter((tool) => tool.failed).length;
  const parts = [...counts].map(([phrase, count]) => phrase.done(count));
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(" · ");
}
