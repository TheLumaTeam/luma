# Luma Computer

When the optional `computer-vm` component is installed, Luma Computer gives
every Code session and Teammate a persistent Debian Linux virtual machine
managed by QEMU. The Rust core controls the VM independently of model providers
and agent orchestration. Install it during setup or add it later with the
installer; without it, the rest of Luma works normally and Computer tools are
not advertised to agents.

Each computer has a persistent qcow2 system disk and a durable host-backed
workspace shared into the guest with VirtFS/9p. Commands run inside the guest
over a private SSH connection forwarded to localhost. Computer metadata, guest
packages, and workspace files survive core restarts. A computer lease prevents
two task workers from driving the same agent computer at once. Running VMs and
their processes stop when the owning core manager shuts down; the next start
boots the same disk again.

## Set up from the desktop app

Open **Settings → Computer** and press **Set up**. Luma installs QEMU with
Homebrew if it is missing on macOS, downloads the Debian image and boots the
VM. The same page turns the computer tools on or off (restart Luma to apply),
changes memory, CPUs, disk size and internet access, and starts or stops the
Luma Code computer. Opening the Computer panel no longer boots the VM.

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
computers.start(&computer.id).await?;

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

// Network access is opt-in. The VM defaults to 1 GiB RAM, 2 vCPUs, and an 8 GiB disk.
let online = computers.create_with_options(
    "online research",
    ComputerOptions { network_access: true, ..ComputerOptions::default() },
)?;
Ok(())
}
```

`ComputerManager::open(path)` is available for custom storage roots.
`open_default()` stores instances below `config_dir()/computers/`. Each
instance has a `computer.json` metadata file, a `workspace/` directory, and a
`vm/` directory containing its virtual disk, UEFI variables, SSH key, and
cloud-init seed. Debian's ARM64 or AMD64 base image is downloaded once into the
shared `images/` cache on first boot and verified against Debian's published
SHA-512 sum. Later starts reuse the cached image.
`get_or_create_for_owner` returns the same instance for an owner ID, and
`acquire` holds an exclusive lease for the lifetime of a worker.

The manager exposes lifecycle operations (`create`, async `start`, `stop`,
`restart`, `get`, `list`, `remove`, and `set_options`), workspace operations (`read_file`,
`write_file`, `create_directory`, `list_directory`, `move_path`, and
`delete_path`), and process operations (`start_process`, `write_process_stdin`,
`close_process_stdin`, `process_info`, `list_processes`, and `stop_process`).
Process output is captured independently for stdout and stderr, up to 1 MiB
per stream. Each guest gets its own SSH key and localhost-only forwarded SSH
port. The guest's virtual disk defaults to 8 GiB, with a 1 GiB memory limit and
2 virtual CPUs. `memory_mb`, `cpu_count`, and `disk_gb` can be set in
`ComputerOptions`; supported ranges are 512–16384 MiB, 1–8 CPUs, and 4–128 GiB.
Stop a computer before changing its resource or network settings. Memory and CPU
changes take effect on the next boot. The virtual disk size can be chosen before
the first boot and remains fixed after the guest disk is created.

With the component enabled, Code and Teammate agents receive two scoped tools: `computer_inspect` for
read-only status, files, directories, and process output, and
`computer_control` for lifecycle, filesystem mutations, and terminal processes.
When Browser use is also installed, user-started Teammate runs use Luma's
existing persistent Playwright browser with the computer workspace as its
working directory. Browser sign-ins remain available through the existing
Browser tab and takeover controls. Delegated and event-triggered runs keep their
existing restricted browser sessions.

## Virtualization and network policy

QEMU runs an ARM64 guest on ARM64 hosts and an AMD64 guest on x86-64 hosts.
macOS uses Apple's Hypervisor.framework through QEMU's HVF accelerator. Linux
uses KVM when `/dev/kvm` is available and falls back to QEMU's software
emulator. The guest is Debian 13 and boots with UEFI firmware.

The VM requires `qemu-system-*`, `qemu-img`, OpenSSH (`ssh` and `ssh-keygen`),
and the matching EDK2 UEFI firmware. macOS uses the built-in `hdiutil` to create
the cloud-init seed image. Linux also needs `genisoimage`, `mkisofs`, or
`xorriso`. QEMU and firmware are system dependencies; Luma does not bundle
them.

Network access is disabled by default. QEMU's user-mode network is restricted
to the host, with only the private SSH port forward exposed. Enabling
`ComputerOptions.network_access` allows the guest to reach external networks.
The SSH forward remains bound to `127.0.0.1`.

The guest system disk is size-limited by its qcow2 virtual capacity. The
workspace is shared from the host so existing Luma file tools, browser context,
and editors continue to use the same files; workspace storage therefore uses
host disk space and is not included in the guest disk limit. Host environment
variables, including provider tokens, are not passed into guest commands. The
filesystem API rejects absolute paths, parent traversal, and symbolic-link
traversal. Windows VM support is not implemented yet. Browser automation
continues to use Luma's existing Playwright service with the computer workspace.
