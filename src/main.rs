mod agent;
mod autostart;
mod budget;
mod chats;
mod commands;
pub mod computer;
mod config;
mod context;
mod continuity;
mod dashboard;
mod desktop;
mod doctor;
mod event;
mod event_source_runner;
mod event_sources;
mod gateway;
mod groups;
mod history;
mod install;
mod integration_cli;
mod lease;
mod logging;
mod mcp;
mod model;
mod model_cache;
mod notifications;
mod plugins;
mod pricing;
mod proposals;
mod protocol;
mod provider;
mod react;
mod recurrence;
mod runtime;
mod safety;
mod session;
mod tasks;
mod tools;
mod usage;
mod voice;
mod worker;
mod workspace;

#[cfg(feature = "tui")]
mod theme;

#[cfg(feature = "tui")]
mod tui;
use std::process::ExitCode;

use anyhow::Result;

use agent::Agent;
use event::AgentEvent;
use history::History;
use tokio_util::sync::CancellationToken;

use crate::{model::DynamicModel, runtime::PermissionProfile, session::SessionInfo};

use dialoguer::Confirm;

fn confirm_setup() -> Result<bool> {
    Ok(Confirm::new()
        .with_prompt("Luma is not configured yet. Run setup?")
        .default(true)
        .interact()?)
}

fn code_permissions(tools: &tools::ToolRegistry) -> PermissionProfile {
    PermissionProfile {
        // Only registered tools can use the network. Network mutations still
        // pass through the normal per-tool approval policy.
        allow_network: tools
            .names()
            .iter()
            .any(|name| tools.capabilities(name).requires_network),
        ..PermissionProfile::default()
    }
}

fn main() -> ExitCode {
    // SAFETY: nothing has started a thread yet, including the async runtime.
    unsafe { install::apply_environment() };

    match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(anyhow::Error::from)
        .and_then(|runtime| runtime.block_on(run()))
    {
        Ok(()) => ExitCode::SUCCESS,

        Err(error) => {
            // The front end owns presentation, so a top-level failure has to
            // be legible in a plain terminal as well as in a log file.
            eprintln!("luma-core: {error:#}");

            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    // ========================================================
    // Logging
    // ========================================================

    let log_path = logging::init();

    tracing::info!("Luma starting");

    tracing::debug!(path = %log_path?.display(), "Logging initialized");

    // ========================================================
    // CLI
    // ========================================================

    let args = std::env::args().skip(1).collect::<Vec<_>>();

    if integration_cli::handles(&args) {
        return integration_cli::run(&args);
    }

    // The desktop server receives JSONL over stdin. It must never run the
    // interactive setup prompt on that stream, or an unconfigured install
    // will wait forever instead of returning a protocol error.
    if args.as_slice() == ["desktop-server"] {
        return run_desktop_server().await;
    }

    // Used by the installers.
    if args.as_slice() == ["setup"] {
        return config::setup::run_for_install().await;
    }

    if args.as_slice() == ["doctor"] {
        // `apply_environment` has already pointed the tools at the installation.
        let home = std::env::current_exe()
            .ok()
            .and_then(|executable| install::detect_home(&executable));
        let checks = doctor::diagnose(
            home.as_deref(),
            &install::read_record(&install::record_path()),
            &config::config_path(),
            &|key| std::env::var_os(key),
        );
        print!("{}", doctor::render(&checks));
        let failed = checks
            .iter()
            .filter(|check| check.status == doctor::Status::Failed)
            .count();
        anyhow::ensure!(failed == 0, "{failed} check(s) failed");
        return Ok(());
    }

    if (args.len() == 3 || args.len() == 4) && args[0] == "install-record" {
        return install::update_record(
            &install::record_path(),
            install::InstallRecord {
                luma_home: Some(args[1].clone()),
                browsers_path: (!args[2].is_empty()).then(|| args[2].clone()),
                components: args.get(3).map(|components| {
                    if components == "none" {
                        Vec::new()
                    } else {
                        components
                            .split(',')
                            .filter(|component| !component.is_empty())
                            .map(str::to_owned)
                            .collect()
                    }
                }),
                ..Default::default()
            },
        );
    }

    if args.first().is_some_and(|argument| argument == "gateway") {
        return gateway::run_command(&args[1..]).await;
    }

    if args.len() == 2 && args[0] == "task-worker" {
        return worker::run_task_worker(&args[1]).await;
    }

    if !args.is_empty() {
        anyhow::bail!(
            "CLI commands are provided by the Ink app. Invoke `luma` instead of `luma-core`."
        );
    }

    // ========================================================
    // Setup
    // ========================================================

    if !config::exists() {
        if confirm_setup()? {
            config::setup::run().await?;

            return Ok(());
        }

        println!("Luma cannot start without configuration.");

        return Ok(());
    }

    // ========================================================
    // Configuration
    // ========================================================

    let config = config::load()?;

    // ========================================================
    // Tools
    // ========================================================

    let mut tools = tools::code_registry();
    let computer_context = if install::component_enabled("computer-vm") {
        let computer_manager = computer::ComputerManager::open_default()?;
        let computer =
            computer_manager.get_or_create_for_owner("luma-code", "Luma Code Computer")?;
        // Started on demand via `computer_control`; booting here would block
        // startup on the guest image download.
        let computer_lease = computer_manager.acquire(&computer.id)?;
        tools::computer::register(
            &mut tools,
            computer_manager,
            computer.clone(),
            computer_lease,
        )?;
        Some(format!(
            "# Your Luma Computer\n\nYou have a persistent Debian Linux virtual machine with {} MiB RAM, {} vCPUs, and an {} GiB virtual disk. Its workspace is `{}` and is shared with the host. Use `computer_inspect` to inspect its files and processes, and `computer_control` to manage the VM, filesystem, and terminal. Its guest disk and workspace persist between Code sessions. Terminal network access is {}. The VM is stopped until you start it with `computer_control` (action `start`); the very first start downloads the guest image and can take several minutes.",
            computer.options.memory_mb,
            computer.options.cpu_count,
            computer.options.disk_gb,
            computer.workspace.display(),
            if computer.options.network_access {
                "enabled"
            } else {
                "disabled"
            }
        ))
    } else {
        None
    };
    plugins::register_enabled_tools(&mut tools)?;
    mcp::register_enabled_tools(&mut tools)?;
    let tool_names = tools.names();

    // ========================================================
    // ReAct model (shared by action selection and final responses)
    // ========================================================

    let model = DynamicModel::new(&config.model, &config.pricing);
    let react = react::ReAct::new(model.clone(), &tools);

    // ========================================================
    // History / Workspace
    // ========================================================

    let history = History::load();

    workspace::bootstrap::WorkspaceBootstrap::initialize()?;

    let galaxy = workspace::bootstrap::WorkspaceBootstrap::load()?;

    // ========================================================
    // Agent
    // ========================================================

    let permissions = code_permissions(&tools);
    let mut agent = Agent::new(model, react, tools, history, galaxy);
    if let Some(context) = computer_context {
        agent.add_system_context(context);
    }
    agent.set_permission_profile(permissions);

    // ========================================================
    // Channels
    // ========================================================

    let (event_tx, event_rx) = tokio::sync::mpsc::channel::<AgentEvent>(100);

    let (input_tx, input_rx) = tokio::sync::mpsc::channel::<String>(100);

    let (confirmation_tx, confirmation_rx) = tokio::sync::mpsc::channel::<agent::Confirmation>(16);
    let (question_tx, question_rx) = tokio::sync::mpsc::channel::<agent::QuestionAnswer>(4);

    let cancel = CancellationToken::new();

    // The legacy Ratatui client consumes a broadcast stream. The dashboard
    // now runs through the same JSONL desktop server as the Ink client.
    let (ui_events, _) = tokio::sync::broadcast::channel::<AgentEvent>(256);
    let ui_events_for_bridge = ui_events.clone();
    tokio::spawn(async move {
        let mut event_rx = event_rx;
        while let Some(event) = event_rx.recv().await {
            let _ = ui_events_for_bridge.send(event);
        }
    });

    // ========================================================
    // Session
    // ========================================================

    let info = SessionInfo::new(
        config.model.provider.clone(),
        config.model.name.clone(),
        std::env::current_dir()?.display().to_string(),
        tool_names,
    );

    let request_cancel = session::RequestCancellation::new(cancel.clone());
    let session = session::Session::new(
        info,
        confirmation_tx,
        question_tx.clone(),
        request_cancel.clone(),
    );
    agent.set_auto_mode(session.auto_mode());

    // ========================================================
    // Agent
    // ========================================================

    let agent_cancel = cancel.clone();

    tokio::spawn(async move {
        if let Err(error) = agent
            .run(
                input_rx,
                event_tx,
                agent_cancel,
                request_cancel,
                confirmation_rx,
                question_rx,
            )
            .await
        {
            tracing::error!("Agent stopped: {}", error);
        }
    });

    // ========================================================
    // TUI mode
    // ========================================================

    #[cfg(feature = "tui")]
    {
        run_tui(session, ui_events.subscribe(), input_tx, cancel).await
    }

    // Without the Ratatui front end there is no terminal UI to fall back to.
    // The core is still reachable over JSONL, so point the user at it rather
    // than exiting silently.
    #[cfg(not(feature = "tui"))]
    {
        drop(session);
        drop(input_tx);

        anyhow::bail!(
            "this build has no terminal UI (built without the `tui` feature); \
             run `luma desktop-server` and connect a client over stdio JSONL"
        )
    }
}

#[cfg(feature = "tui")]
async fn run_tui(
    mut session: session::Session,
    mut events: tokio::sync::broadcast::Receiver<AgentEvent>,
    input_tx: tokio::sync::mpsc::Sender<String>,
    cancel: CancellationToken,
) -> Result<()> {
    tui::run(&mut session, &mut events, input_tx, cancel).await
}

// ============================================================
// Desktop server
// ============================================================

async fn run_desktop_server() -> Result<()> {
    // ========================================================
    // Configuration
    // ========================================================

    let config = config::load_or_default()?;

    // Open the shared store before accepting requests. The persistent gateway
    // is started after the UI handshake so a cold gateway boot (including its
    // database reconciliation) does not block the desktop connection.
    let runtime = runtime::RuntimeStore::open_default()?;

    // ========================================================
    // Tools
    // ========================================================

    let mut tools = tools::code_registry();
    let computer_manager = computer::ComputerManager::open_default()?;
    let computer = computer_manager.get_or_create_for_owner("luma-code", "Luma Code Computer")?;
    if install::component_enabled("computer-vm") {
        // A previous core process may still own the VM lease while shutting
        // down. Never block the UI handshake waiting for that process.
        if let Some(computer_lease) = computer_manager.try_acquire_if_available(&computer.id)? {
            tools::computer::register(
                &mut tools,
                computer_manager.clone(),
                computer.clone(),
                computer_lease,
            )?;
        } else {
            tracing::warn!(
                "Luma Computer is busy in another session; starting Code without computer tools"
            );
        }
    }
    plugins::register_enabled_tools(&mut tools)?;
    mcp::register_enabled_tools(&mut tools)?;
    let tool_names = tools.names();

    // ========================================================
    // ReAct
    // ========================================================

    let model = model::DynamicModel::new(&config.model, &config.pricing);
    let react = react::ReAct::new(model.clone(), &tools);

    // ========================================================
    // History / Workspace
    // ========================================================

    let history = History::load();

    workspace::bootstrap::WorkspaceBootstrap::initialize()?;

    let galaxy = workspace::bootstrap::WorkspaceBootstrap::load()?;

    // ========================================================
    // Agent
    // ========================================================

    let permissions = code_permissions(&tools);
    let mut agent = Agent::new(model.clone(), react, tools, history, galaxy);
    if install::component_enabled("computer-vm") {
        let computer = computer_manager.get(&computer.id)?;
        agent.add_system_context(format!(
            "# Your Luma Computer\n\nYou have a persistent Debian Linux virtual machine with {} MiB RAM, {} vCPUs, and an {} GiB virtual disk. Its workspace is `{}` and is shared with the host. Use `computer_inspect` to inspect its files and processes, and `computer_control` to manage the VM, filesystem, and terminal. Its guest disk and workspace persist between Code sessions. Terminal network access is {}. The VM is stopped until you start it with `computer_control` (action `start`); the very first start downloads the guest image and can take several minutes.",
            computer.options.memory_mb,
            computer.options.cpu_count,
            computer.options.disk_gb,
            computer.workspace.display(),
            if computer.options.network_access { "enabled" } else { "disabled" }
        ));
    }
    agent.set_permission_profile(permissions);

    // ========================================================
    // Channels
    // ========================================================

    let (event_tx, event_rx) = tokio::sync::mpsc::channel::<AgentEvent>(100);

    let (input_tx, input_rx) = tokio::sync::mpsc::channel::<String>(100);

    let (confirmation_tx, confirmation_rx) = tokio::sync::mpsc::channel::<agent::Confirmation>(16);
    let (question_tx, question_rx) = tokio::sync::mpsc::channel::<agent::QuestionAnswer>(4);

    let cancel = CancellationToken::new();

    let info = SessionInfo::new(
        config.model.provider.clone(),
        config.model.name.clone(),
        std::env::current_dir()?.display().to_string(),
        tool_names,
    );

    let request_cancel = session::RequestCancellation::new(cancel.clone());
    let session = session::Session::new(
        info,
        confirmation_tx.clone(),
        question_tx.clone(),
        request_cancel.clone(),
    );
    agent.set_auto_mode(session.auto_mode());

    // ========================================================
    // Agent
    // ========================================================

    let agent_cancel = cancel.clone();

    tokio::spawn(async move {
        if let Err(error) = agent
            .run(
                input_rx,
                event_tx,
                agent_cancel,
                request_cancel,
                confirmation_rx,
                question_rx,
            )
            .await
        {
            tracing::error!("Desktop agent stopped: {}", error);
        }
    });

    // ========================================================
    // Desktop protocol
    // ========================================================

    desktop::DesktopServer::new(
        session,
        input_tx,
        cancel,
        model,
        confirmation_tx,
        runtime,
        computer_manager,
        computer.id,
    )
    .run(event_rx)
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::code_permissions;
    use crate::tools::{Tool, ToolRegistry};

    struct NetworkTool;

    impl Tool for NetworkTool {
        fn name(&self) -> &str {
            "test_network"
        }
        fn description(&self) -> &str {
            "test"
        }
        fn execute(&self, _: &str) -> anyhow::Result<String> {
            Ok(String::new())
        }
        fn requires_network(&self) -> bool {
            true
        }
    }

    #[test]
    fn code_enables_network_policy_only_for_registered_network_tools() {
        let mut tools = ToolRegistry::new();
        assert!(!code_permissions(&tools).allow_network);
        tools.register(NetworkTool);
        assert!(code_permissions(&tools).allow_network);
    }
}
