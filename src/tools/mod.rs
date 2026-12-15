use anyhow::Result;
use std::collections::HashMap;

pub mod browser;
pub mod browser_session;
pub mod cache;
pub mod code;
pub mod code_intelligence;
pub mod computer;
pub mod delegation;
pub mod developer;
pub mod filesystem;
pub mod git;
pub mod github;
pub mod memory;
pub mod notify;
pub mod observability;
pub mod pages;
pub mod profile;
pub mod proposals;
pub mod routines;
pub mod scheduling;
pub mod shell;
pub mod skills;
pub mod titlebar;
pub mod web;

struct AskQuestion;

impl Tool for AskQuestion {
    fn name(&self) -> &str {
        "ask_question"
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Ask the user for missing information and wait for their answer. Use the ReAct tool action envelope with name `ask_question` and input JSON {\"prompt\":\"question\",\"choices\":[\"optional choice\"]}. This displays an interactive question in Luma; do not print the JSON to the user. Write choices that fit the situation; the user can always type their own answer instead, so never add an \"Other\" choice. This is an interactive control-flow action, not an approval."
    }
    fn execute(&self, _input: &str) -> Result<String> {
        anyhow::bail!("ask_question must be handled by the Agent interaction loop")
    }
    fn is_read_only(&self) -> bool {
        true
    }
}

/// The tool set Code mode and Teammates share. Add a tool here only when both
/// should have it; Code-only tools go in `code_registry()`, and a test keeps
/// Teammates a superset of this set.
pub fn default_registry() -> ToolRegistry {
    use cache::{CacheCreateDirectory, CacheDelete, CacheList, CacheRead, CacheWrite};
    use code_intelligence::{AnalyzeCodebase, FindReferences, FindSymbols};
    use developer::{
        CountLines, FileMetadata, FindTodos, GitBlame, GitBranches, GitLog, GitShow, InspectProject,
    };
    use filesystem::{
        find_files::FindFiles, list_directory::ListDirectory, patch_file::PatchFile,
        read_file::ReadFile, search_files::SearchFiles, write_file::WriteFile,
    };
    use git::{GitChanges, GitDiff, GitRevert, GitStage, GitStatus, GitUnstage};
    use observability::{AgentEvaluation, ExecutionMetrics};
    use pages::{DeletePage, ListPages, ReadPage, SavePage};
    use shell::RunCommand;
    use skills::{ListSkills, LoadSkill, ProposeSkill};
    use titlebar::SetTitlebarStatus;

    let mut tools = ToolRegistry::new();
    tools.register(ReadFile);
    tools.register(ListDirectory);
    tools.register(FindFiles);
    tools.register(RunCommand);
    tools.register(SearchFiles);
    tools.register(WriteFile);
    tools.register(PatchFile);
    tools.register(GitStatus);
    tools.register(GitDiff);
    tools.register(GitChanges);
    tools.register(GitStage);
    tools.register(GitUnstage);
    tools.register(GitRevert);
    tools.register(FindSymbols::default());
    tools.register(FindReferences::default());
    tools.register(AnalyzeCodebase::default());
    tools.register(GitLog);
    tools.register(GitShow);
    tools.register(GitBlame);
    tools.register(GitBranches);
    tools.register(FileMetadata);
    tools.register(FindTodos);
    tools.register(CountLines);
    tools.register(InspectProject);
    tools.register(ListSkills);
    tools.register(LoadSkill);
    tools.register(ProposeSkill);
    tools.register(ExecutionMetrics::default());
    tools.register(AgentEvaluation::default());
    tools.register(SetTitlebarStatus);
    tools.register(AskQuestion);
    tools.register(CacheList);
    tools.register(CacheRead);
    tools.register(CacheWrite);
    tools.register(CacheDelete);
    tools.register(CacheCreateDirectory);
    tools.register(ListPages);
    tools.register(ReadPage);
    tools.register(SavePage);
    tools.register(DeletePage);
    if crate::install::component_enabled("browser") {
        tools.register(browser::BrowserAutomate::default());
    }
    tools
}

/// The tools of Code mode: everything shared, plus the tools only Code mode
/// gets (see `code`). Teammates start from `default_registry()` instead, so
/// they never receive these.
pub fn code_registry() -> ToolRegistry {
    let mut tools = default_registry();
    register_personal_network_tools(&mut tools);
    tools.register(code::GitCommit);
    tools.register(code::GitSwitch);
    tools.register(code::GitStash);
    tools.register(code::MoveFile);
    tools.register(code::DeleteFile);
    tools.register(code::RunChecks);
    tools
}

/// Personal-agent tools are deliberately separate from the Code tool set.
/// Teammates receive the same local capabilities plus explicit network tools.
pub fn teammate_registry() -> ToolRegistry {
    let mut tools = default_registry();
    register_personal_network_tools(&mut tools);
    tools
}

/// Network tools shared by Code and Teammates. Availability is separate from
/// permission: each agent still needs network access in its permission profile.
fn register_personal_network_tools(tools: &mut ToolRegistry) {
    tools.register(web::WebSearch);
    tools.register(web::FetchUrl);
    tools.register(web::HttpRequest);
    tools.register(github::GetRepository);
    tools.register(github::ListIssues);
    tools.register(github::ListPullRequests);
    tools.register(github::GetPullRequest);
    tools.register(github::GetPullRequestFiles);
    tools.register(github::ListPullRequestReviews);
    tools.register(github::ListWorkflowRuns);
    tools.register(github::CreateIssue);
    tools.register(github::CommentOnIssue);
    tools.register(github::CreatePullRequest);
}

pub trait Tool: Send + Sync {
    fn name(&self) -> &str;

    fn description(&self) -> &str;

    /// Guidance for the model when deciding how and when to use this tool.
    /// Existing tools inherit a useful default from their user-facing description.
    fn model_guide(&self) -> &str {
        self.description()
    }

    /// JSON Schema sent to model providers for native function calling.
    /// Tools can override this with a precise schema; the permissive default
    /// preserves compatibility with existing tools while enabling dispatch.
    fn input_schema(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "object",
            "properties": {}
        })
    }

    fn execute(&self, input: &str) -> Result<String>;

    /// Tools are treated as mutating unless they explicitly declare that
    /// their operation is read-only. External integrations default to the
    /// safer mutating classification.
    fn is_read_only(&self) -> bool {
        false
    }

    /// Whether the tool's execution may access the public network.
    fn requires_network(&self) -> bool {
        false
    }

    /// Whether the tool only touches Luma-owned state (memory, messages, the
    /// application cache, Pages) and validates its own paths. Such tools run
    /// without an approval prompt unless the permission profile denies them,
    /// and workspace path checks do not apply to their inputs.
    fn is_luma_scoped(&self) -> bool {
        false
    }

    /// Whether the tool is a core Luma capability that stays available when a
    /// Teammate restricts its tool selection. Permission policy still applies.
    fn is_builtin(&self) -> bool {
        false
    }
}

/// What a tool can touch, as declared by the tool itself. Permission
/// decisions, path validation and tool-selection rules read these traits
/// instead of keeping their own lists of tool names. An unknown tool gets the
/// most cautious answer: mutating, local, not Luma-scoped.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ToolCapabilities {
    pub read_only: bool,
    pub requires_network: bool,
    pub luma_scoped: bool,
    pub builtin: bool,
}

impl ToolCapabilities {
    pub fn of(tool: &dyn Tool) -> Self {
        Self {
            read_only: tool.is_read_only(),
            requires_network: tool.requires_network(),
            luma_scoped: tool.is_luma_scoped(),
            builtin: tool.is_builtin(),
        }
    }

    pub fn mutating(&self) -> bool {
        !self.read_only
    }
}

/// The three pieces of metadata exposed to the model for every registered tool.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolMetadata {
    pub name: String,
    pub description: String,
    pub guide: String,
    pub input_schema: serde_json::Value,
}

pub struct ToolRegistry {
    tools: HashMap<String, Box<dyn Tool>>,
}

impl ToolRegistry {
    pub fn new() -> Self {
        Self {
            tools: HashMap::new(),
        }
    }

    pub fn register<T: Tool + 'static>(&mut self, tool: T) {
        self.tools.insert(tool.name().to_string(), Box::new(tool));
    }

    pub fn register_boxed(&mut self, tool: Box<dyn Tool>) {
        self.tools.insert(tool.name().to_string(), tool);
    }

    pub fn retain(&mut self, allowed: &[String]) {
        self.tools.retain(|name, _| {
            name == "ask_question"
                || name == "set_titlebar_status"
                || name == "recall_memory"
                || name == "save_memory"
                || allowed.iter().any(|item| item == name)
        });
    }

    pub fn execute(&self, name: &str, input: &str) -> Result<String> {
        let tool = self
            .tools
            .get(name)
            .ok_or_else(|| anyhow::anyhow!("Unknown tool: {name}"))?;

        tool.execute(input)
    }

    /// The capabilities a registered tool declares. Unknown tools get the
    /// cautious default (mutating, local, not Luma-scoped).
    pub fn capabilities(&self, name: &str) -> ToolCapabilities {
        self.tools
            .get(name)
            .map(|tool| ToolCapabilities::of(tool.as_ref()))
            .unwrap_or_default()
    }

    pub fn is_read_only(&self, name: &str) -> bool {
        self.capabilities(name).read_only
    }

    /// Names of registered tools that declare themselves built in.
    pub fn builtin_names(&self) -> Vec<String> {
        self.names()
            .into_iter()
            .filter(|name| self.capabilities(name).builtin)
            .collect()
    }

    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.tools.keys().cloned().collect();

        names.sort();

        names
    }

    pub fn metadata(&self) -> Vec<ToolMetadata> {
        let mut metadata: Vec<_> = self
            .tools
            .values()
            .map(|tool| ToolMetadata {
                name: tool.name().to_owned(),
                description: tool.description().to_owned(),
                guide: tool.model_guide().to_owned(),
                input_schema: tool.input_schema(),
            })
            .collect();
        metadata.sort_by(|left, right| left.name.cmp(&right.name));
        metadata
    }
}

impl Default for ToolRegistry {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::{code_registry, default_registry, teammate_registry};

    #[test]
    fn tools_declare_the_capabilities_permission_policy_relies_on() {
        let registry = teammate_registry();
        for name in [
            "read_file",
            "list_directory",
            "search_files",
            "git_status",
            "git_diff",
            "find_symbols",
            "find_references",
            "git_log",
            "git_show",
            "git_blame",
            "git_branches",
            "file_metadata",
            "find_todos",
            "count_lines",
            "inspect_project",
            "list_skills",
            "load_skill",
        ] {
            let capabilities = registry.capabilities(name);
            assert!(capabilities.read_only, "{name} should be read-only");
            assert!(!capabilities.luma_scoped, "{name} reads the workspace");
        }
        for name in ["run_command", "write_file", "patch_file", "git_stage"] {
            assert!(registry.capabilities(name).mutating(), "{name}");
        }
        for name in [
            "web_search",
            "fetch_url",
            "http_request",
            "browser_automate",
        ] {
            assert!(registry.capabilities(name).requires_network, "{name}");
        }
        for name in ["cache_write", "save_page", "delete_page", "list_pages"] {
            assert!(registry.capabilities(name).luma_scoped, "{name}");
        }
        // Unknown tools (unregistered MCP or plugin names) get the most
        // cautious answer.
        assert_eq!(
            registry.capabilities("mcp__unknown__tool"),
            super::ToolCapabilities::default()
        );
        assert!(registry.capabilities("mcp__unknown__tool").mutating());
    }

    #[test]
    fn code_mode_gets_tools_that_teammates_do_not() {
        const CODE_ONLY: [&str; 6] = [
            "git_commit",
            "git_switch",
            "git_stash",
            "move_file",
            "delete_file",
            "run_checks",
        ];
        let code = code_registry().names();
        let shared = default_registry().names();
        let teammates = teammate_registry().names();

        assert!(shared.iter().all(|name| code.contains(name)));
        for name in CODE_ONLY {
            assert!(
                code.iter().any(|tool| tool == name),
                "Code mode lacks {name}"
            );
            assert!(
                !shared.iter().any(|tool| tool == name),
                "{name} must not be shared"
            );
            assert!(
                !teammates.iter().any(|tool| tool == name),
                "Teammates got {name}"
            );
        }
        // Every one changes something, so none may skip approval.
        let registry = code_registry();
        for name in CODE_ONLY {
            assert!(!registry.is_read_only(name), "{name} must need approval");
            assert!(!registry.capabilities(name).luma_scoped, "{name}");
        }
    }

    #[test]
    fn code_and_teammates_both_get_personal_agent_network_tools() {
        let code = default_registry();
        let code_mode = code_registry();
        let teammates = teammate_registry();
        let code_tools = code.names();
        let code_mode_tools = code_mode.names();
        let teammate_tools = teammates.names();

        assert!(code_tools.iter().all(|name| teammate_tools.contains(name)));
        assert!(code_tools.iter().any(|name| name == "ask_question"));
        for name in [
            "cache_list",
            "cache_read",
            "cache_write",
            "cache_delete",
            "cache_create_directory",
            "list_pages",
            "read_page",
            "save_page",
            "delete_page",
        ] {
            assert!(code_tools.iter().any(|tool| tool == name), "missing {name}");
            assert!(
                teammate_tools.iter().any(|tool| tool == name),
                "missing {name}"
            );
        }
        assert!(code_tools.iter().any(|name| name == "set_titlebar_status"));
        assert!(teammate_tools.iter().any(|name| name == "ask_question"));
        assert!(
            teammate_tools
                .iter()
                .any(|name| name == "set_titlebar_status")
        );
        for name in [
            "web_search",
            "fetch_url",
            "http_request",
            "github_get_repository",
            "github_list_issues",
            "github_list_pull_requests",
            "github_get_pull_request",
            "github_get_pull_request_files",
            "github_list_pull_request_reviews",
            "github_list_workflow_runs",
            "github_create_issue",
            "github_comment_on_issue",
            "github_create_pull_request",
        ] {
            assert!(teammate_tools.iter().any(|tool| tool == name));
            assert!(code_mode_tools.iter().any(|tool| tool == name));
        }
        assert!(code_mode_tools.iter().all(|name| {
            teammate_tools.contains(name)
                || [
                    "git_commit",
                    "git_switch",
                    "git_stash",
                    "move_file",
                    "delete_file",
                    "run_checks",
                ]
                .contains(&name.as_str())
        }));
        assert!(code_tools.iter().any(|tool| tool == "browser_automate"));
        for name in [
            "github_get_repository",
            "github_list_issues",
            "github_list_pull_requests",
            "github_get_pull_request",
            "github_get_pull_request_files",
            "github_list_pull_request_reviews",
            "github_list_workflow_runs",
        ] {
            assert!(teammates.is_read_only(name), "{name} should be read-only");
            assert!(
                teammates.capabilities(name).requires_network,
                "{name} needs network"
            );
        }
        assert!(teammates.capabilities("browser_automate").requires_network);
        assert!(!teammates.is_read_only("browser_automate"));
        for name in [
            "github_create_issue",
            "github_comment_on_issue",
            "github_create_pull_request",
        ] {
            assert!(
                !teammates.is_read_only(name),
                "{name} must require approval"
            );
            assert!(
                teammates.capabilities(name).requires_network,
                "{name} needs network"
            );
        }
    }

    #[test]
    fn ask_question_remains_available_when_teammate_tools_are_allowlisted() {
        let mut tools = teammate_registry();
        tools.retain(&["read_file".into()]);
        assert!(tools.names().iter().any(|name| name == "ask_question"));
        assert!(
            tools
                .names()
                .iter()
                .any(|name| name == "set_titlebar_status")
        );
        assert!(tools.names().iter().any(|name| name == "read_file"));
    }

    #[test]
    fn built_in_read_only_tools_are_classified_for_permission_checks() {
        let tools = default_registry();
        for name in [
            "read_file",
            "list_directory",
            "search_files",
            "git_status",
            "list_skills",
            "load_skill",
            "execution_metrics",
            "evaluate_agent",
        ] {
            assert!(tools.is_read_only(name), "{name} should be read-only");
        }
        for name in ["write_file", "patch_file", "run_command", "propose_skill"] {
            assert!(!tools.is_read_only(name), "{name} must remain mutating");
        }
        assert!(tools.names().iter().any(|name| name == "propose_skill"));
        assert!(tools.names().iter().any(|name| name == "evaluate_agent"));
    }

    #[test]
    fn registry_exposes_sorted_complete_model_metadata() {
        let tools = default_registry();
        let metadata = tools.metadata();
        assert!(!metadata.is_empty());
        assert!(metadata.windows(2).all(|pair| pair[0].name <= pair[1].name));
        let read_file = metadata
            .iter()
            .find(|tool| tool.name == "read_file")
            .unwrap();
        assert!(read_file.description.contains("Read"));
        assert_eq!(read_file.guide, read_file.description);
    }
}
