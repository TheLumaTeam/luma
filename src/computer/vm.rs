//! QEMU-backed Linux virtual machines for Luma Computers.

#[cfg(unix)]
use std::io::{BufRead, BufReader, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
    process::{Child, Command as StdCommand, Stdio},
    sync::{Arc, Mutex, OnceLock, Weak},
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail};
use futures_util::StreamExt;
use sha2::{Digest, Sha512};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::{Instant, sleep},
};

use super::ComputerOptions;

const DEBIAN_IMAGE_ROOT: &str = "https://cloud.debian.org/images/cloud/trixie/latest";
const GUEST_USER: &str = "luma";
const WORKSPACE_TAG: &str = "luma-workspace";

type ProcessMapInner = Mutex<HashMap<String, VmProcess>>;
type ProcessMap = Arc<ProcessMapInner>;
type ProcessRegistry = Mutex<HashMap<PathBuf, Weak<ProcessMapInner>>>;
// Progress of the guest image download in this process, for the setup screen.
static DOWNLOADED_BYTES: AtomicU64 = AtomicU64::new(0);
static TOTAL_BYTES: AtomicU64 = AtomicU64::new(0);

pub(super) fn download_progress() -> (u64, u64) {
    (
        DOWNLOADED_BYTES.load(Ordering::Relaxed),
        TOTAL_BYTES.load(Ordering::Relaxed),
    )
}

/// Host programs and firmware a VM needs that are not installed.
pub(super) fn missing_requirements() -> Vec<String> {
    let mut names = vec!["qemu-img", "ssh", "ssh-keygen"];
    names.extend(qemu_binary_name().ok());
    let mut missing = names
        .into_iter()
        .filter(|name| find_binary(name).is_none())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if firmware_paths().is_err() {
        missing.push("UEFI firmware".to_owned());
    }
    if cfg!(target_os = "linux")
        && ["genisoimage", "mkisofs", "xorriso"]
            .iter()
            .all(|name| find_binary(name).is_none())
    {
        missing.push("genisoimage".to_owned());
    }
    missing
}

pub(super) fn find_program(name: &str) -> Option<PathBuf> {
    find_binary(name)
}

static VM_PROCESS_REGISTRY: OnceLock<ProcessRegistry> = OnceLock::new();

#[derive(Clone)]
pub(super) struct VmManager {
    root: Arc<PathBuf>,
    processes: ProcessMap,
}

struct VmProcess {
    child: Child,
    ssh_port: u16,
    key_path: PathBuf,
    qmp_path: PathBuf,
    qmp_directory: PathBuf,
    _lease: File,
}

impl Drop for VmProcess {
    fn drop(&mut self) {
        shutdown_qemu(&mut self.child, &self.qmp_path);
        let _ = fs::remove_dir_all(&self.qmp_directory);
    }
}

impl VmManager {
    pub(super) fn open(root: impl Into<PathBuf>) -> Self {
        let root = root.into();
        let root = fs::canonicalize(&root).unwrap_or(root);
        let registry = VM_PROCESS_REGISTRY.get_or_init(|| Mutex::new(HashMap::new()));
        let processes = {
            let mut registry = registry
                .lock()
                .expect("VM process registry lock was poisoned");
            if let Some(processes) = registry.get(&root).and_then(Weak::upgrade) {
                processes
            } else {
                let processes = Arc::new(Mutex::new(HashMap::new()));
                registry.insert(root.clone(), Arc::downgrade(&processes));
                processes
            }
        };
        Self {
            root: Arc::new(root),
            processes,
        }
    }

    pub(super) async fn start(
        &self,
        id: &str,
        directory: &Path,
        workspace: &Path,
        options: &ComputerOptions,
    ) -> Result<()> {
        if cfg!(target_os = "windows") {
            bail!("QEMU virtual computers are not supported on Windows yet");
        }
        if self.is_running(id)? {
            return self.wait_until_ready(id).await;
        }

        let qemu = self.binary(qemu_binary_name()?)?;
        let qemu_img = self.binary("qemu-img")?;
        self.binary("ssh")?;
        find_binary("ssh-keygen").ok_or_else(|| {
            anyhow!("OpenSSH ssh-keygen is required to create a private VM login key")
        })?;
        let (firmware_code, firmware_vars) = firmware_paths()?;

        let vm_directory = directory.join("vm");
        fs::create_dir_all(&vm_directory)?;
        super::set_private_permissions(&vm_directory)?;
        let lease_path = directory.join("vm.lock");
        let lease = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(&lease_path)?;
        super::set_private_file_permissions(&lease_path)?;
        match lease.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => {
                bail!("this computer is already running in another Luma process")
            }
            Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
        }

        let base_image = self.ensure_base_image().await?;
        let disk = vm_directory.join("disk.qcow2");
        if !disk.exists() {
            let output = Command::new(qemu_img)
                .args(["create", "-f", "qcow2", "-F", "qcow2", "-b"])
                .arg(&base_image)
                .arg(&disk)
                .arg(format!("{}G", options.disk_gb))
                .output()
                .await
                .context("could not create the virtual computer disk")?;
            if !output.status.success() {
                bail!(
                    "qemu-img could not create the computer disk: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                );
            }
        }

        let key_path = vm_directory.join("ssh_ed25519");
        ensure_ssh_key(&key_path)?;
        let seed = vm_directory.join("seed.iso");
        self.create_seed(&vm_directory, &seed, id, &key_path)
            .await?;

        let ssh_port = reserve_local_port()?;
        let vars_copy = vm_directory.join("firmware-vars.fd");
        if !vars_copy.exists() {
            fs::copy(&firmware_vars, &vars_copy).with_context(|| {
                format!(
                    "could not prepare virtual machine firmware from {}",
                    firmware_vars.display()
                )
            })?;
        }

        let stdout = File::create(vm_directory.join("qemu.stdout.log"))?;
        let stderr = File::create(vm_directory.join("qemu.stderr.log"))?;
        let qmp_directory = PathBuf::from("/tmp").join(format!("luma-{id}"));
        if qmp_directory.exists() {
            stop_orphan_qemu(&qmp_directory.join("qmp.sock"))?;
            fs::remove_dir_all(&qmp_directory)?;
        }
        fs::create_dir(&qmp_directory)?;
        if let Err(error) = super::set_private_permissions(&qmp_directory) {
            let _ = fs::remove_dir_all(&qmp_directory);
            return Err(error);
        }
        let qmp_path = qmp_directory.join("qmp.sock");
        let mut command = StdCommand::new(qemu);
        command
            .arg("-machine")
            .arg(machine_name())
            .arg("-cpu")
            .arg(cpu_model())
            .arg("-smp")
            .arg(options.cpu_count.to_string())
            .arg("-m")
            .arg(options.memory_mb.to_string())
            .arg("-accel")
            .arg(accelerator())
            .arg("-drive")
            .arg(format!(
                "if=pflash,format=raw,readonly=on,file={}",
                qemu_path(&firmware_code)
            ))
            .arg("-drive")
            .arg(format!(
                "if=pflash,format=raw,file={}",
                qemu_path(&vars_copy)
            ))
            .arg("-drive")
            .arg(format!("if=virtio,format=qcow2,file={}", qemu_path(&disk)))
            .arg("-drive")
            .arg(format!(
                "if=virtio,format=raw,readonly=on,file={}",
                qemu_path(&seed)
            ))
            .arg("-virtfs")
            .arg(format!(
                "local,path={},mount_tag={},security_model=none,id=luma-workspace",
                qemu_path(workspace),
                WORKSPACE_TAG
            ))
            .arg("-netdev")
            .arg(format!(
                "user,id=net0,restrict={},hostfwd=tcp:127.0.0.1:{ssh_port}-:22",
                if options.network_access { "off" } else { "on" }
            ))
            .args(["-device", "virtio-net-pci,netdev=net0"])
            .args(["-device", "virtio-rng-pci"])
            .args(["-display", "none", "-monitor", "none", "-no-reboot"])
            .arg("-qmp")
            .arg(format!("unix:{},server=on,wait=off", qemu_path(&qmp_path)))
            .arg("-serial")
            .arg(format!(
                "file:{}",
                qemu_path(&vm_directory.join("serial.log"))
            ));

        command.stdin(Stdio::null()).stdout(stdout).stderr(stderr);
        let child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let _ = fs::remove_dir_all(&qmp_directory);
                return Err(error).context(format!(
                    "could not start QEMU; install QEMU for this host (missing or unusable {})",
                    qemu_binary_name().unwrap_or("QEMU")
                ));
            }
        };
        tracing::info!(
            computer_id = id,
            memory_mb = options.memory_mb,
            cpu_count = options.cpu_count,
            "Started Luma Computer virtual machine"
        );

        let vm_process = VmProcess {
            child,
            ssh_port,
            key_path,
            qmp_path,
            qmp_directory,
            _lease: lease,
        };
        self.processes
            .lock()
            .map_err(|_| anyhow!("virtual machine process lock was poisoned"))?
            .insert(id.to_owned(), vm_process);

        if let Err(error) = self.wait_until_ready(id).await {
            self.stop(id)?;
            let log = fs::read_to_string(vm_directory.join("serial.log")).unwrap_or_default();
            let qemu_log =
                fs::read_to_string(vm_directory.join("qemu.stderr.log")).unwrap_or_default();
            bail!(
                "the Linux virtual machine did not become ready: {error}\nQEMU stderr:\n{}\nGuest serial:\n{}",
                qemu_log.trim(),
                log.lines()
                    .rev()
                    .take(24)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n")
            );
        }
        Ok(())
    }

    pub(super) fn stop(&self, id: &str) -> Result<()> {
        let local_process = self
            .processes
            .lock()
            .map_err(|_| anyhow!("virtual machine process lock was poisoned"))?
            .remove(id);
        if local_process.is_some() {
            return Ok(());
        }

        let lease_path = self.root.join(id).join("vm.lock");
        let _lease = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(&lease_path)?;
        match _lease.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => {
                bail!("the computer VM is running in another Luma process")
            }
            Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
        }
        let qmp_directory = PathBuf::from("/tmp").join(format!("luma-{id}"));
        let qmp_path = qmp_directory.join("qmp.sock");
        if qmp_path.exists() {
            stop_orphan_qemu(&qmp_path)?;
            let _ = fs::remove_dir_all(&qmp_directory);
        }
        Ok(())
    }

    pub(super) fn is_active(&self, id: &str) -> Result<bool> {
        if self.is_running(id)? {
            return Ok(true);
        }
        let qmp_path = PathBuf::from("/tmp")
            .join(format!("luma-{id}"))
            .join("qmp.sock");
        Ok(qmp_path.exists() && qmp_execute(&qmp_path, "query-status").is_ok())
    }

    pub(super) fn ssh_command(&self, id: &str, command: &str) -> Result<Command> {
        if cfg!(target_os = "windows") {
            bail!("Luma Computer virtual machines are not supported on Windows yet");
        }
        let (port, key_path) = {
            let processes = self
                .processes
                .lock()
                .map_err(|_| anyhow!("virtual machine process lock was poisoned"))?;
            let process = processes
                .get(id)
                .ok_or_else(|| anyhow!("computer {id} has no running virtual machine"))?;
            (process.ssh_port, process.key_path.clone())
        };
        let ssh = self.binary("ssh")?;
        let mut process = Command::new(ssh);
        process
            .args([
                "-T",
                "-p",
                &port.to_string(),
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "StrictHostKeyChecking=no",
                "-o",
                "UserKnownHostsFile=/dev/null",
                "-o",
                "IdentitiesOnly=yes",
                "-o",
                "LogLevel=ERROR",
                "-i",
            ])
            .arg(key_path)
            .arg(format!("{GUEST_USER}@127.0.0.1"))
            .arg(format!(
                "cd /workspace && export HOME=/workspace/.home TMPDIR=/workspace/.tmp && exec /bin/sh -c {}",
                shell_quote(command)
            ));
        Ok(process)
    }

    pub(super) fn is_running(&self, id: &str) -> Result<bool> {
        let mut processes = self
            .processes
            .lock()
            .map_err(|_| anyhow!("virtual machine process lock was poisoned"))?;
        let Some(process) = processes.get_mut(id) else {
            return Ok(false);
        };
        if process.child.try_wait()?.is_some() {
            processes.remove(id);
            return Ok(false);
        }
        Ok(true)
    }

    async fn wait_until_ready(&self, id: &str) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(120);
        loop {
            if !self.is_running(id)? {
                bail!("the QEMU process exited during guest startup");
            }
            let mut probe = self.ssh_command(id, "true")?;
            probe
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            if probe.status().await.is_ok_and(|status| status.success()) {
                return Ok(());
            }
            if Instant::now() >= deadline {
                bail!("SSH did not become available within 120 seconds");
            }
            sleep(Duration::from_millis(500)).await;
        }
    }

    pub(super) fn image_ready(&self) -> bool {
        self.image_path()
            .is_ok_and(|path| fs::metadata(path).is_ok_and(|file| file.len() > 64 * 1024 * 1024))
    }

    fn image_path(&self) -> Result<PathBuf> {
        let architecture = guest_architecture()?;
        Ok(self
            .root
            .join("images")
            .join(format!("debian-13-genericcloud-{architecture}.qcow2")))
    }

    async fn ensure_base_image(&self) -> Result<PathBuf> {
        let architecture = guest_architecture()?;
        let filename = format!("debian-13-genericcloud-{architecture}.qcow2");
        let images = self.root.join("images");
        fs::create_dir_all(&images)?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(images.join(".image.lock"))?;
        lock.lock()?;
        let destination = images.join(&filename);
        if destination.is_file() && fs::metadata(&destination)?.len() > 64 * 1024 * 1024 {
            return Ok(destination);
        }

        let client = reqwest::Client::builder()
            .user_agent(concat!("Luma/", env!("CARGO_PKG_VERSION")))
            // A stalled download must fail so that it can be retried.
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(60))
            .build()?;
        let sums = client
            .get(format!("{DEBIAN_IMAGE_ROOT}/SHA512SUMS"))
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;
        let expected = sums
            .lines()
            .find_map(|line| {
                let mut fields = line.split_whitespace();
                let digest = fields.next()?;
                let name = fields.next()?;
                (name == filename).then(|| digest.to_owned())
            })
            .ok_or_else(|| anyhow!("Debian did not publish a SHA-512 checksum for {filename}"))?;

        tracing::info!(image = %filename, "Downloading Debian Linux image for Luma Computers");
        let temporary = destination.with_extension("qcow2.download");
        download_resuming(
            &client,
            &format!("{DEBIAN_IMAGE_ROOT}/{filename}"),
            &temporary,
        )
        .await?;
        if sha512_of(&temporary).await? != expected {
            let _ = fs::remove_file(&temporary);
            bail!("the downloaded Debian virtual machine image failed its SHA-512 checksum");
        }
        fs::rename(&temporary, &destination)?;
        super::set_private_file_permissions(&destination)?;
        tracing::info!(image = %filename, "Debian guest image downloaded and checksum verified");
        Ok(destination)
    }

    async fn create_seed(
        &self,
        vm_directory: &Path,
        seed: &Path,
        id: &str,
        key_path: &Path,
    ) -> Result<()> {
        let public_key = tokio::fs::read_to_string(key_path.with_extension("pub")).await?;
        let public_key = public_key.trim();
        if public_key
            .chars()
            .any(|character| matches!(character, '\n' | '\r' | '\''))
        {
            bail!("the computer SSH public key contains invalid characters");
        }
        let seed_directory = vm_directory.join("seed");
        tokio::fs::create_dir_all(&seed_directory).await?;
        let hostname = id.replace('_', "-");
        tokio::fs::write(
            seed_directory.join("meta-data"),
            format!("instance-id: {id}\nlocal-hostname: luma-{hostname}\n"),
        )
        .await?;
        let user_data = format!(
            "#cloud-config\nusers:\n  - default\n  - name: {GUEST_USER}\n    gecos: Luma Computer\n    groups: [sudo]\n    shell: /bin/bash\n    lock_passwd: true\n    sudo: [\"ALL=(ALL) NOPASSWD:ALL\"]\n    ssh_authorized_keys:\n      - {public_key}\nssh_pwauth: false\ndisable_root: true\ngrowpart:\n  mode: auto\n  devices: [\"/\"]\nresize_rootfs: true\nbootcmd:\n  - [modprobe, 9pnet_virtio]\nmounts:\n  - [{WORKSPACE_TAG}, /workspace, 9p, \"trans=virtio,version=9p2000.L,access=any,_netdev,nofail\", \"0\", \"0\"]\nruncmd:\n  - [bash, -lc, \"mkdir -p /workspace/.home /workspace/.tmp\"]\n"
        );
        tokio::fs::write(seed_directory.join("user-data"), user_data).await?;
        let _ = tokio::fs::remove_file(seed).await;

        #[cfg(target_os = "macos")]
        let output = Command::new("/usr/bin/hdiutil")
            .args(["makehybrid", "-o"])
            .arg(seed)
            .args(["-iso", "-joliet", "-default-volume-name", "CIDATA"])
            .arg(&seed_directory)
            .output()
            .await
            .context("could not create the cloud-init seed image with hdiutil")?;

        #[cfg(target_os = "linux")]
        let output = {
            let iso_tool = ["genisoimage", "mkisofs", "xorriso"]
                .into_iter()
                .find_map(|name| self.binary(name).ok())
                .ok_or_else(|| {
                    anyhow!("install genisoimage, mkisofs, or xorriso to create the VM seed image")
                })?;
            if iso_tool.file_name().is_some_and(|name| name == "xorriso") {
                Command::new(iso_tool)
                    .args(["-as", "mkisofs", "-output"])
                    .arg(seed)
                    .args(["-volid", "CIDATA", "-joliet", "-rock"])
                    .arg(&seed_directory)
                    .output()
                    .await?
            } else {
                Command::new(iso_tool)
                    .args(["-output"])
                    .arg(seed)
                    .args(["-volid", "CIDATA", "-joliet", "-rock"])
                    .arg(&seed_directory)
                    .output()
                    .await?
            }
        };

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if !output.status.success() {
            bail!(
                "could not create the VM cloud-init seed image: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(())
    }

    fn binary(&self, name: &str) -> Result<PathBuf> {
        find_binary(name)
            .ok_or_else(|| anyhow!("required executable `{name}` was not found on PATH"))
    }
}

/// Downloads `url` into `path`, continuing from the bytes already there when
/// the connection drops. Gives up after several attempts that add nothing.
async fn download_resuming(client: &reqwest::Client, url: &str, path: &Path) -> Result<()> {
    let mut stalled = 0;
    loop {
        let before = fs::metadata(path).map_or(0, |file| file.len());
        let Err(error) = download_rest(client, url, path, before).await else {
            return Ok(());
        };
        let after = fs::metadata(path).map_or(0, |file| file.len());
        stalled = if after > before { 0 } else { stalled + 1 };
        if stalled >= 5 {
            return Err(error.context("the download kept failing; try again to resume it"));
        }
        tracing::warn!(%error, downloaded = after, "Download interrupted; resuming");
        sleep(Duration::from_secs(1)).await;
    }
}

async fn download_rest(
    client: &reqwest::Client,
    url: &str,
    path: &Path,
    offset: u64,
) -> Result<()> {
    let mut request = client.get(url);
    if offset > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={offset}-"));
    }
    let response = request.send().await?;
    // Nothing is left to fetch; the checksum decides whether the file is good.
    if offset > 0 && response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        return Ok(());
    }
    let response = response.error_for_status()?;
    let resumed = response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    let mut downloaded = if resumed { offset } else { 0 };
    TOTAL_BYTES.store(
        response
            .content_length()
            .map_or(0, |length| downloaded + length),
        Ordering::Relaxed,
    );
    DOWNLOADED_BYTES.store(downloaded, Ordering::Relaxed);
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(resumed)
        .truncate(!resumed)
        .open(path)
        .await?;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(error) => {
                file.flush().await?;
                return Err(error.into());
            }
        };
        file.write_all(&chunk).await?;
        downloaded += chunk.len() as u64;
        DOWNLOADED_BYTES.store(downloaded, Ordering::Relaxed);
    }
    file.flush().await?;
    Ok(())
}

async fn sha512_of(path: &Path) -> Result<String> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut digest = Sha512::new();
    let mut buffer = vec![0; 1 << 20];
    loop {
        let read = file.read(&mut buffer).await?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn ensure_ssh_key(path: &Path) -> Result<()> {
    if path.is_file() && path.with_extension("pub").is_file() {
        return Ok(());
    }
    let ssh_keygen = find_binary("ssh-keygen").ok_or_else(|| {
        anyhow!("OpenSSH ssh-keygen is required to create a private VM login key")
    })?;
    let output = StdCommand::new(ssh_keygen)
        .args(["-q", "-t", "ed25519", "-N", "", "-C", "luma-computer", "-f"])
        .arg(path)
        .output()
        .context("could not create the computer SSH key")?;
    if !output.status.success() {
        bail!(
            "ssh-keygen failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    super::set_private_file_permissions(path)?;
    Ok(())
}

fn reserve_local_port() -> Result<u16> {
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
    Ok(listener.local_addr()?.port())
}

fn shutdown_qemu(child: &mut Child, qmp_path: &Path) {
    if child.try_wait().ok().flatten().is_some() {
        return;
    }

    let _ = qmp_execute(qmp_path, "system_powerdown");

    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while std::time::Instant::now() < deadline {
        if child.try_wait().ok().flatten().is_some() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if child.try_wait().ok().flatten().is_none() {
        let _ = qmp_execute(qmp_path, "quit");
        let quit_deadline = std::time::Instant::now() + Duration::from_secs(2);
        while std::time::Instant::now() < quit_deadline {
            if child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    if child.try_wait().ok().flatten().is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn stop_orphan_qemu(qmp_path: &Path) -> Result<()> {
    if !qmp_path.exists() {
        return Ok(());
    }
    if let Err(error) = qmp_execute(qmp_path, "system_powerdown") {
        if matches!(
            error.kind(),
            std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::NotFound
        ) {
            return Ok(());
        }
        return Err(error).context("could not shut down the previous QEMU process");
    }
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while qmp_path.exists() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    if qmp_path.exists() {
        let _ = qmp_execute(qmp_path, "quit");
        let quit_deadline = std::time::Instant::now() + Duration::from_secs(2);
        while qmp_path.exists() && std::time::Instant::now() < quit_deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    if qmp_path.exists() {
        bail!(
            "a previous QEMU process is still using this computer's disk; stop it before starting this computer again"
        );
    }
    Ok(())
}

#[cfg(unix)]
fn qmp_execute(qmp_path: &Path, command: &str) -> std::io::Result<()> {
    let stream = std::os::unix::net::UnixStream::connect(qmp_path)?;
    stream.set_read_timeout(Some(Duration::from_secs(1)))?;
    stream.set_write_timeout(Some(Duration::from_secs(1)))?;
    let mut reader = BufReader::new(stream);
    let mut greeting = String::new();
    reader.read_line(&mut greeting)?;
    if greeting.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "QMP closed before greeting",
        ));
    }
    reader
        .get_mut()
        .write_all(b"{\"execute\":\"qmp_capabilities\"}\r\n")?;
    let mut response = String::new();
    reader.read_line(&mut response)?;
    if response.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "QMP closed during capability negotiation",
        ));
    }
    let request = format!("{{\"execute\":\"{command}\"}}\r\n");
    reader.get_mut().write_all(request.as_bytes())?;
    Ok(())
}

#[cfg(not(unix))]
fn qmp_execute(_qmp_path: &Path, _command: &str) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "QMP shutdown is unavailable on this platform",
    ))
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn qemu_path(path: &Path) -> String {
    path.to_string_lossy().replace(',', ",,")
}

fn find_binary(name: &str) -> Option<PathBuf> {
    let mut directories = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    directories.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
    ]);
    directories
        .into_iter()
        .map(|directory| directory.join(name))
        .find(|candidate| candidate.is_file())
}

fn qemu_binary_name() -> Result<&'static str> {
    #[cfg(target_arch = "aarch64")]
    {
        Ok("qemu-system-aarch64")
    }
    #[cfg(target_arch = "x86_64")]
    {
        Ok("qemu-system-x86_64")
    }
    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    {
        bail!("QEMU virtual computers are supported on ARM64 and x86-64 hosts")
    }
}

fn guest_architecture() -> Result<&'static str> {
    #[cfg(target_arch = "aarch64")]
    {
        Ok("arm64")
    }
    #[cfg(target_arch = "x86_64")]
    {
        Ok("amd64")
    }
    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    {
        bail!("Debian guest images are available for ARM64 and x86-64 hosts")
    }
}

fn machine_name() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "virt"
    } else {
        "q35"
    }
}

fn cpu_model() -> &'static str {
    if accelerator() == "tcg,thread=multi" {
        "max"
    } else {
        "host"
    }
}

fn accelerator() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "hvf"
    }
    #[cfg(target_os = "linux")]
    {
        if OpenOptions::new()
            .read(true)
            .write(true)
            .open("/dev/kvm")
            .is_ok()
        {
            "kvm"
        } else {
            "tcg,thread=multi"
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        "tcg,thread=multi"
    }
}

fn firmware_paths() -> Result<(PathBuf, PathBuf)> {
    let pairs = if cfg!(target_arch = "aarch64") {
        vec![
            (
                PathBuf::from("/opt/homebrew/share/qemu/edk2-aarch64-code.fd"),
                PathBuf::from("/opt/homebrew/share/qemu/edk2-arm-vars.fd"),
            ),
            (
                PathBuf::from("/usr/local/share/qemu/edk2-aarch64-code.fd"),
                PathBuf::from("/usr/local/share/qemu/edk2-arm-vars.fd"),
            ),
            (
                PathBuf::from("/usr/share/AAVMF/AAVMF_CODE.fd"),
                PathBuf::from("/usr/share/AAVMF/AAVMF_VARS.fd"),
            ),
            (
                PathBuf::from("/usr/share/edk2/aarch64/QEMU_EFI-pflash.raw"),
                PathBuf::from("/usr/share/edk2/aarch64/vars-template-pflash.raw"),
            ),
            (
                PathBuf::from("/usr/share/qemu-efi-aarch64/QEMU_EFI.fd"),
                PathBuf::from("/usr/share/qemu-efi-aarch64/QEMU_VARS.fd"),
            ),
            (
                PathBuf::from("/usr/share/qemu-efi-aarch64/QEMU_EFI.fd"),
                PathBuf::from("/usr/share/qemu-efi-aarch64/vars-template-pflash.raw"),
            ),
        ]
    } else {
        vec![
            (
                PathBuf::from("/opt/homebrew/share/qemu/edk2-x86_64-code.fd"),
                PathBuf::from("/opt/homebrew/share/qemu/edk2-x86_64-vars.fd"),
            ),
            (
                PathBuf::from("/usr/local/share/qemu/edk2-x86_64-code.fd"),
                PathBuf::from("/usr/local/share/qemu/edk2-x86_64-vars.fd"),
            ),
            (
                PathBuf::from("/usr/share/OVMF/OVMF_CODE.fd"),
                PathBuf::from("/usr/share/OVMF/OVMF_VARS.fd"),
            ),
            (
                PathBuf::from("/usr/share/OVMF/OVMF_CODE_4M.fd"),
                PathBuf::from("/usr/share/OVMF/OVMF_VARS_4M.fd"),
            ),
            (
                PathBuf::from("/usr/share/edk2/ovmf/OVMF_CODE.fd"),
                PathBuf::from("/usr/share/edk2/ovmf/OVMF_VARS.fd"),
            ),
            (
                PathBuf::from("/usr/share/edk2/x64/OVMF_CODE.fd"),
                PathBuf::from("/usr/share/edk2/x64/OVMF_VARS.fd"),
            ),
        ]
    };
    pairs
        .into_iter()
        .find(|(code, vars)| code.is_file() && vars.is_file())
        .ok_or_else(|| anyhow!("matching UEFI code and variable firmware files were not found; install the QEMU EDK2 firmware package"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_dropped_download_resumes_where_it_stopped() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/image", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            // The first reply promises ten bytes and hangs up after four.
            for (request, reply) in [
                "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n0123",
                "HTTP/1.1 206 Partial Content\r\nContent-Length: 6\r\nConnection: close\r\n\r\n456789",
            ]
            .into_iter()
            .enumerate()
            {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream);
                let mut head = String::new();
                while !head.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut head).unwrap() > 0);
                }
                if request == 1 {
                    assert!(head.to_lowercase().contains("range: bytes=4-"), "{head}");
                }
                reader.get_mut().write_all(reply.as_bytes()).unwrap();
            }
        });
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("image.download");

        download_resuming(&reqwest::Client::new(), &url, &path)
            .await
            .unwrap();

        assert_eq!(fs::read_to_string(path).unwrap(), "0123456789");
    }

    #[test]
    fn remote_shell_arguments_are_quoted_without_expanding_user_input() {
        assert_eq!(
            shell_quote("printf 'hello world'"),
            "'printf '\\''hello world'\\'''"
        );
        assert_eq!(
            shell_quote("$(touch /tmp/should-not-run)"),
            "'$(touch /tmp/should-not-run)'"
        );
    }

    #[test]
    fn qemu_option_paths_escape_commas() {
        assert_eq!(
            qemu_path(Path::new("/tmp/a,b/disk.qcow2")),
            "/tmp/a,,b/disk.qcow2"
        );
    }

    #[test]
    fn managers_for_the_same_root_share_the_running_vm_registry() {
        let root = tempfile::tempdir().unwrap();
        let first = VmManager::open(root.path());
        let second = VmManager::open(root.path());
        assert!(Arc::ptr_eq(&first.processes, &second.processes));
    }

    #[tokio::test]
    #[ignore = "downloads the Debian cloud image and boots a real QEMU guest"]
    async fn debian_guest_boots_shares_its_workspace_and_keeps_its_disk() {
        let root = tempfile::tempdir().unwrap();
        let images = root.path().join("images");
        fs::create_dir_all(&images).unwrap();
        if let Some(image) = std::env::var_os("LUMA_VM_TEST_IMAGE") {
            fs::copy(
                image,
                images.join(format!(
                    "debian-13-genericcloud-{}.qcow2",
                    guest_architecture().unwrap()
                )),
            )
            .unwrap();
        }

        let id = "computer_vm_integration";
        let directory = root.path().join(id);
        let workspace = directory.join("workspace");
        fs::create_dir_all(workspace.join(".home")).unwrap();
        fs::create_dir_all(workspace.join(".tmp")).unwrap();
        fs::write(workspace.join("host-shared.txt"), "from host").unwrap();
        let manager = VmManager::open(root.path());
        let options = ComputerOptions::default();

        manager
            .start(id, &directory, &workspace, &options)
            .await
            .unwrap();
        let first = manager
            .ssh_command(
                id,
                "uname -s && pwd && grep -q 'luma-workspace /workspace 9p' /proc/mounts && test -f /workspace/host-shared.txt && printf 'from guest' > /workspace/guest-shared.txt && sudo touch /root/luma-vm-persist",
            )
            .unwrap()
            .output()
            .await
            .unwrap();
        manager.stop(id).unwrap();
        assert!(
            first.status.success(),
            "{}",
            String::from_utf8_lossy(&first.stderr)
        );
        assert_eq!(
            fs::read_to_string(workspace.join("guest-shared.txt")).unwrap(),
            "from guest"
        );

        manager
            .start(id, &directory, &workspace, &options)
            .await
            .unwrap();
        let second = manager
            .ssh_command(
                id,
                "test -f /root/luma-vm-persist && test -f /workspace/guest-shared.txt && printf persistent",
            )
            .unwrap()
            .output()
            .await
            .unwrap();
        manager.stop(id).unwrap();
        assert!(
            second.status.success(),
            "{}",
            String::from_utf8_lossy(&second.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&second.stdout), "persistent");
    }
}
