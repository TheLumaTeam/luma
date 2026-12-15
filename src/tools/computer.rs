//! Agent-facing controls for a persistent Luma Computer instance.

use std::sync::{Arc, mpsc};

use anyhow::{Context, Result, anyhow};
use serde::Deserialize;

use crate::computer::{ComputerInfo, ComputerLease, ComputerManager, ProcessInfo};

use super::{Tool, ToolRegistry};

pub fn register(
    registry: &mut ToolRegistry,
    manager: ComputerManager,
    computer: ComputerInfo,
    lease: ComputerLease,
) -> Result<()> {
    let runtime = Arc::new(
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()?,
    );
    let lease = Arc::new(lease);
    registry.register(ComputerInspect::new(
        manager.clone(),
        computer.clone(),
        runtime.clone(),
        lease.clone(),
    ));
    registry.register(ComputerControl::new(manager, computer, runtime, lease));
    Ok(())
}

struct ComputerInspect {
    manager: ComputerManager,
    computer: ComputerInfo,
    description: String,
    runtime: Arc<tokio::runtime::Runtime>,
    _lease: Arc<ComputerLease>,
}

impl ComputerInspect {
    fn new(
        manager: ComputerManager,
        computer: ComputerInfo,
        runtime: Arc<tokio::runtime::Runtime>,
        lease: Arc<ComputerLease>,
    ) -> Self {
        Self {
            manager,
            description: format!(
                "Inspect your persistent Luma Computer `{}`. Its workspace is `{}`. Input JSON: {{\"action\":\"status\"}}, {{\"action\":\"read_file\",\"path\":\"notes.md\"}}, {{\"action\":\"list_directory\",\"path\":\".\"}}, {{\"action\":\"process_info\",\"process_id\":\"...\"}}, or {{\"action\":\"list_processes\"}}. Paths are relative to the computer workspace.",
                computer.id,
                computer.workspace.display()
            ),
            computer,
            runtime,
            _lease: lease,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum InspectRequest {
    Status,
    ReadFile {
        path: String,
    },
    ListDirectory {
        #[serde(default)]
        path: String,
    },
    ProcessInfo {
        process_id: String,
    },
    ListProcesses,
}

impl Tool for ComputerInspect {
    fn name(&self) -> &str {
        "computer_inspect"
    }

    fn description(&self) -> &str {
        &self.description
    }

    fn execute(&self, input: &str) -> Result<String> {
        let request: InspectRequest = serde_json::from_str(input)
            .context("computer_inspect expects a JSON object with an action")?;
        match request {
            InspectRequest::Status => Ok(serde_json::to_string(
                &self.manager.get(&self.computer.id)?,
            )?),
            InspectRequest::ReadFile { path } => {
                let bytes = self.manager.read_file(&self.computer.id, &path)?;
                Ok(String::from_utf8_lossy(&bytes).into_owned())
            }
            InspectRequest::ListDirectory { path } => Ok(serde_json::to_string(
                &self.manager.list_directory(&self.computer.id, &path)?,
            )?),
            InspectRequest::ProcessInfo { process_id } => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                let info = run_async(self.runtime.clone(), async move {
                    manager.process_info(&computer_id, &process_id).await
                })?;
                encode_process(info)
            }
            InspectRequest::ListProcesses => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                let processes = run_async(self.runtime.clone(), async move {
                    manager.list_processes(&computer_id).await
                })?;
                Ok(serde_json::to_string(&processes)?)
            }
        }
    }

    fn is_read_only(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
}

struct ComputerControl {
    manager: ComputerManager,
    computer: ComputerInfo,
    description: String,
    runtime: Arc<tokio::runtime::Runtime>,
    _lease: Arc<ComputerLease>,
}

impl ComputerControl {
    fn new(
        manager: ComputerManager,
        computer: ComputerInfo,
        runtime: Arc<tokio::runtime::Runtime>,
        lease: Arc<ComputerLease>,
    ) -> Self {
        Self {
            manager,
            description: format!(
                "Operate your persistent Luma Computer `{}`. It is a Debian Linux virtual machine with {} MiB RAM, {} vCPUs, and a {} GiB virtual disk. Its workspace is shared with `{}` on the host. Input JSON actions: `start`, `stop`, `restart`, `write_file` (path, content), `create_directory` (path), `move_path` (from, to), `delete_path` (path), `start_process` (command), `write_stdin` (process_id, input), `close_stdin` (process_id), or `stop_process` (process_id). Use computer_inspect to read files, list directories, and inspect process output. Guest disk and workspace files persist between tasks. Network access: {}.",
                computer.id,
                computer.options.memory_mb,
                computer.options.cpu_count,
                computer.options.disk_gb,
                computer.workspace.display(),
                if computer.options.network_access {
                    "enabled"
                } else {
                    "disabled"
                }
            ),
            computer,
            runtime,
            _lease: lease,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum ControlRequest {
    Start,
    Stop,
    Restart,
    WriteFile { path: String, content: String },
    CreateDirectory { path: String },
    MovePath { from: String, to: String },
    DeletePath { path: String },
    StartProcess { command: String },
    WriteStdin { process_id: String, input: String },
    CloseStdin { process_id: String },
    StopProcess { process_id: String },
}

impl Tool for ComputerControl {
    fn name(&self) -> &str {
        "computer_control"
    }

    fn description(&self) -> &str {
        &self.description
    }

    fn execute(&self, input: &str) -> Result<String> {
        let request: ControlRequest = serde_json::from_str(input)
            .context("computer_control expects a JSON object with an action")?;
        match request {
            ControlRequest::Start => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                Ok(serde_json::to_string(&run_async(
                    self.runtime.clone(),
                    async move { manager.start(&computer_id).await },
                )?)?)
            }
            ControlRequest::Stop => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                Ok(serde_json::to_string(&run_async(
                    self.runtime.clone(),
                    async move { manager.stop(&computer_id).await },
                )?)?)
            }
            ControlRequest::Restart => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                Ok(serde_json::to_string(&run_async(
                    self.runtime.clone(),
                    async move { manager.restart(&computer_id).await },
                )?)?)
            }
            ControlRequest::WriteFile { path, content } => {
                self.manager
                    .write_file(&self.computer.id, &path, content.as_bytes())?;
                Ok(format!("Wrote {} bytes to {path}", content.len()))
            }
            ControlRequest::CreateDirectory { path } => {
                self.manager.create_directory(&self.computer.id, &path)?;
                Ok(format!("Created directory {path}"))
            }
            ControlRequest::MovePath { from, to } => {
                self.manager.move_path(&self.computer.id, &from, &to)?;
                Ok(format!("Moved {from} to {to}"))
            }
            ControlRequest::DeletePath { path } => {
                self.manager.delete_path(&self.computer.id, &path)?;
                Ok(format!("Deleted {path}"))
            }
            ControlRequest::StartProcess { command } => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                let process_id = run_async(self.runtime.clone(), async move {
                    manager.start_process(&computer_id, &command).await
                })?;
                Ok(serde_json::json!({"process_id": process_id}).to_string())
            }
            ControlRequest::WriteStdin { process_id, input } => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                run_async(self.runtime.clone(), async move {
                    manager
                        .write_process_stdin(&computer_id, &process_id, input.as_bytes())
                        .await
                })?;
                Ok("Wrote input to process stdin".into())
            }
            ControlRequest::CloseStdin { process_id } => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                run_async(self.runtime.clone(), async move {
                    manager.close_process_stdin(&computer_id, &process_id).await
                })?;
                Ok("Closed process stdin".into())
            }
            ControlRequest::StopProcess { process_id } => {
                let manager = self.manager.clone();
                let computer_id = self.computer.id.clone();
                let info = run_async(self.runtime.clone(), async move {
                    manager.stop_process(&computer_id, &process_id).await
                })?;
                encode_process(info)
            }
        }
    }

    fn is_builtin(&self) -> bool {
        true
    }
}

fn encode_process(info: ProcessInfo) -> Result<String> {
    Ok(serde_json::to_string(&info)?)
}

fn run_async<T, F>(runtime: Arc<tokio::runtime::Runtime>, future: F) -> Result<T>
where
    T: Send + 'static,
    F: std::future::Future<Output = Result<T>> + Send + 'static,
{
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("luma-computer-tool".into())
        .spawn(move || {
            let result = runtime.block_on(future);
            let _ = sender.send(result);
        })?;
    receiver
        .recv()
        .map_err(|_| anyhow!("computer operation thread stopped unexpectedly"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computer_tools_are_scoped_to_the_assigned_instance() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager
            .get_or_create_for_owner("agent_test", "test computer")
            .unwrap();
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(manager.start(&computer.id))
            .unwrap();
        let mut registry = ToolRegistry::new();
        register(
            &mut registry,
            manager.clone(),
            computer.clone(),
            manager.acquire(&computer.id).unwrap(),
        )
        .unwrap();

        assert!(registry.is_read_only("computer_inspect"));
        assert!(!registry.is_read_only("computer_control"));
        assert!(registry.capabilities("computer_control").builtin);
        registry
            .execute(
                "computer_control",
                r#"{"action":"write_file","path":"hello.txt","content":"hello"}"#,
            )
            .unwrap();
        assert_eq!(
            registry
                .execute(
                    "computer_inspect",
                    r#"{"action":"read_file","path":"hello.txt"}"#
                )
                .unwrap(),
            "hello"
        );
        let started = registry
            .execute(
                "computer_control",
                r#"{"action":"start_process","command":"printf done"}"#,
            )
            .unwrap();
        let process_id = serde_json::from_str::<serde_json::Value>(&started).unwrap()["process_id"]
            .as_str()
            .unwrap()
            .to_owned();
        std::thread::sleep(std::time::Duration::from_millis(100));
        let info = registry
            .execute(
                "computer_inspect",
                &serde_json::json!({"action":"process_info","process_id":process_id}).to_string(),
            )
            .unwrap();
        assert!(info.contains("done"));
    }
}
