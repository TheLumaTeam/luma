# Luma Computer

Luma Computer provides persistent, isolated workspaces that the Rust core can
manage independently of model providers and agent orchestration.

Each Code session and Teammate has a persistent computer with a durable
workspace and supervised shell processes. Computer metadata and files survive
core restarts. A computer lease prevents two task workers from driving the same
agent computer at once. Running processes are stopped when the worker or core
manager shuts down and are not restored after a restart.

## Rust API

The API is exported as `luma_core::computer`:

```rust,no_run
#[tokio::main]
async fn main() -> anyhow::Result<()> {
use luma_core::computer::{ComputerManager, ComputerOptions};
use std::time::Duration;

let computers = ComputerManager::open_default()?;
let computer = computers.get_or_create_for_owner("agent_ada", "Ada's computer")?;
let _lease = computers.acquire(&computer.id)?;
computers.start(&computer.id)?;

computers.write_file(&computer.id, "notes/plan.md", b"Research plan")?;
let process = computers
    .start_process(&computer.id, "printf 'hello from Luma\\n'")
    .await?;
while computers.process_info(&computer.id, &process).await?.running {
    tokio::time::sleep(Duration::from_millis(10)).await;
}
let result = computers.process_info(&computer.id, &process).await?;
println!("{}", result.stdout);

computers.stop(&computer.id).await?;

// Network access is opt-in.
let online = computers.create_with_options(
    "online research",
    ComputerOptions { network_access: true },
)?;
Ok(())
}
```

`ComputerManager::open(path)` is available for tests and custom storage roots.
`open_default()` stores instances below `config_dir()/computers/`. Each
instance has a `computer.json` metadata file and a `workspace/` directory.
`get_or_create_for_owner` returns the same instance for an owner ID, and
`acquire` holds an exclusive lease for the lifetime of a worker.

The manager exposes lifecycle operations (`create`, `start`, `stop`,
`restart`, `get`, `list`, `remove`, and `set_options`), workspace operations (`read_file`,
`write_file`, `create_directory`, `list_directory`, `move_path`, and
`delete_path`), and process operations (`start_process`, `write_process_stdin`,
`close_process_stdin`, `process_info`, `list_processes`, and `stop_process`).
Process output is captured independently for stdout and stderr, up to 1 MiB
per stream. Processes run in their own process group so stopping a process or
computer also stops its background children.

Code and Teammate agents receive two scoped tools: `computer_inspect` for
read-only status, files, directories, and process output, and
`computer_control` for lifecycle, filesystem mutations, and terminal processes.
User-started Teammate runs use Luma's existing persistent Playwright browser
with the computer workspace as its working directory. Browser sign-ins remain
available through the existing Browser tab and takeover controls. Delegated and
event-triggered runs keep their existing restricted browser sessions.

## Isolation

- **macOS:** commands run under `sandbox-exec`. The computer workspace is
  writable, other writes are denied, reads from the host user's home directory
  are denied, and network access is denied unless enabled in
  `ComputerOptions`.
- **Linux:** commands run under Bubblewrap (`bwrap`) with a minimal read-only
  system filesystem, a writable workspace, isolated process and network
  namespaces, and no host home directory mounted. Network sharing is enabled
  only when requested.
- **Windows:** the isolated terminal backend is not implemented yet.

Teammate computer networking follows that Teammate's explicit network-access
setting and defaults to off when it has not been enabled. Code computers also
start with networking disabled. `set_options` can change this for a computer;
new terminal processes receive the updated policy.

The shell receives a clean environment with a workspace-local `HOME` and
temporary directory. Host environment variables, including provider tokens,
are not inherited by computer processes. The filesystem API rejects absolute
paths, parent traversal, and symbolic-link traversal.

This is an initial local runtime rather than a virtual machine: it does not yet
enforce CPU, memory, or disk quotas, and macOS system files outside the user's
home directory remain readable. Do not treat it as a hostile-code boundary for
untrusted multi-tenant workloads. Browser automation reuses Luma's existing
Playwright service and is currently exposed to Teammates.
