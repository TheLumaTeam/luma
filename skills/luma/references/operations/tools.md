# Tools, integrations, and permissions

The authoritative source for which tools exist is `src/tools/mod.rs`
(`default_registry()` and `teammate_registry()`) and `src/tools/`. Always verify
against the source; the registry is the single place tool availability is
decided so Code and Teammates cannot silently diverge.

## Core tool set

See `default_registry()` in `src/tools/mod.rs`. Notable categories:

- **Filesystem:** `list_directory`, `read_file`, `write_file`, `patch_file`,
  `find_files`, `search_files`.
- **Process:** `run_command`, `inspect_project`.
- **Git:** `git_status`, `git_diff`, `git_changes`, `git_stage`, `git_unstage`,
  `git_revert`, `git_log`, `git_show`, `git_blame`, `git_branches`.
- **Code intelligence:** `find_symbols`, `find_references`, `analyze_codebase`.
- **Skills:** `list_skills`, `load_skill`, `propose_skill`.
- **Developer/observability:** `file_metadata`, `find_todos`, `count_lines`,
  `execution_metrics`, `agent_evaluation`, `set_titlebar_status`.
- **Luma-scoped state:** `ask_question`, `recall_memory`, `save_memory`, cache
  tools (`cache_list`, `cache_read`, `cache_write`, `cache_delete`,
  `cache_create_directory`), `list_pages`, `read_page`, `save_page`,
  `delete_page`.

## Code and Teammate network tools

Both `code_registry()` and `teammate_registry()` include internet-facing
tools: `web_search`, `fetch_url`, `http_request`, browser automation, plus GitHub tools (`create_issue`,
`comment_on_issue`, `create_pull_request`, and the pull/issue readers). It also
brings the delegation, memory, routines, scheduling, profile, and notification
tools to Teammates. Code additionally receives its Code-only Git and file
operations (`git_commit`, `git_switch`, `git_stash`, `move_file`, `delete_file`,
and `run_checks`). Installed plugins and configured MCP servers are registered
in the interactive Code runtimes as well.

## Permission model

Each tool declares capabilities via `ToolCapabilities` in `src/tools/mod.rs`:
`read_only` / `mutating`, `requires_network`, `luma_scoped`, and `builtin`.
Permission decisions and path validation read these traits instead of keeping
their own tool-name lists.

- Mutating and network tools can require approval; `is_luma_scoped` tools (Luma
  memory, messages, cache, Pages) run without an approval prompt unless the
  permission profile denies them, and validate their own paths.
- `is_builtin` core capabilities stay available when a Teammate restricts its
  tool selection; permission policy still applies.
- Teammate tool actions are journaled before and after execution; a crash leaves
  them "uncertain" until the user reconciles.

## Respect boundaries

Respect approval and permission boundaries. Do not bypass them. If a tool is
denied or needs network access you do not have, report the limitation rather than
finding a way around the permission system.
