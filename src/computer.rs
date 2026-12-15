//! Persistent Linux virtual machines that agents can operate independently.
//!
//! Each computer owns a durable workspace and a supervised Linux VM. The module
//! has no dependency on agents, model providers, or UI transports.

pub mod setup;
mod vm;

use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    fs::OpenOptions,
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
};
#[cfg(unix)]
use std::{
    ffi::{CStr, CString},
    io::{Read, Write},
    os::fd::{AsRawFd, FromRawFd},
    os::unix::ffi::OsStrExt,
};
#[cfg(test)]
use tokio::process::Command;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin},
    sync::Mutex as AsyncMutex,
};

const MAX_CAPTURE_BYTES: usize = 1024 * 1024;
const MAX_COMMAND_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ComputerStatus {
    Created,
    Running,
    Stopped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerInfo {
    pub id: String,
    pub owner_id: Option<String>,
    pub name: String,
    pub status: ComputerStatus,
    pub created_at: u64,
    pub workspace: PathBuf,
    pub options: ComputerOptions,
}

/// Capabilities granted to processes running inside a computer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct ComputerOptions {
    /// Allow processes to use the host network. Disabled by default.
    pub network_access: bool,
    /// Memory assigned to the Linux guest, in MiB.
    pub memory_mb: u32,
    /// Virtual CPUs assigned to the guest.
    pub cpu_count: u8,
    /// Maximum virtual disk size, in GiB.
    pub disk_gb: u8,
}

impl Default for ComputerOptions {
    fn default() -> Self {
        Self {
            network_access: false,
            memory_mb: 1024,
            cpu_count: 2,
            disk_gb: 8,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ComputerState {
    id: String,
    name: String,
    created_at: u64,
    #[serde(default)]
    options: ComputerOptions,
    #[serde(default)]
    owner_id: Option<String>,
}

/// Keeps another task worker from attaching to the same agent computer.
pub struct ComputerLease {
    _lock: fs::File,
}

struct ProcessRecord {
    child: Child,
    stdin: Arc<AsyncMutex<Option<ChildStdin>>>,
    stdout: Arc<Mutex<Vec<u8>>>,
    stderr: Arc<Mutex<Vec<u8>>>,
    stdout_task: Option<tokio::task::JoinHandle<()>>,
    stderr_task: Option<tokio::task::JoinHandle<()>>,
    process_group: Option<u32>,
}

impl Drop for ProcessRecord {
    fn drop(&mut self) {
        // A core shutdown must not leave an agent's shell running unattended.
        kill_process_group(self.process_group);
        let _ = self.child.start_kill();
    }
}

#[derive(Clone)]
pub struct ComputerManager {
    root: Arc<PathBuf>,
    processes: Arc<AsyncMutex<HashMap<String, HashMap<String, ProcessRecord>>>>,
    statuses: Arc<Mutex<HashMap<String, ComputerStatus>>>,
    vm: vm::VmManager,
    #[cfg(test)]
    host_backend: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessInfo {
    pub id: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl ComputerManager {
    /// Open the persistent computer store. The default location is
    /// `~/Library/Application Support/luma/computers` on macOS and the usual
    /// Luma config directory on other platforms.
    pub fn open(root: impl Into<PathBuf>) -> Result<Self> {
        let root = root.into();
        fs::create_dir_all(&root)
            .with_context(|| format!("could not create computer store at {}", root.display()))?;
        let root = root.canonicalize()?;
        set_private_permissions(&root)?;
        Ok(Self {
            vm: vm::VmManager::open(root.clone()),
            root: Arc::new(root),
            processes: Arc::new(AsyncMutex::new(HashMap::new())),
            statuses: Arc::new(Mutex::new(HashMap::new())),
            // Unit tests exercise the existing process supervisor without
            // downloading and booting a full guest for every test case.
            #[cfg(test)]
            host_backend: cfg!(test),
        })
    }

    pub fn open_default() -> Result<Self> {
        let root = crate::config::config_dir().join("computers");
        Self::open(root)
    }

    pub fn create(&self, name: impl Into<String>) -> Result<ComputerInfo> {
        self.create_with_options(name, ComputerOptions::default())
    }

    pub fn create_with_options(
        &self,
        name: impl Into<String>,
        options: ComputerOptions,
    ) -> Result<ComputerInfo> {
        self.create_inner(name.into(), options, None)
    }

    /// Find or create the persistent computer owned by one Luma agent.
    pub fn get_or_create_for_owner(
        &self,
        owner_id: &str,
        name: impl Into<String>,
    ) -> Result<ComputerInfo> {
        if owner_id.is_empty() || owner_id.len() > 256 {
            bail!("computer owner ID must contain between 1 and 256 characters");
        }
        let lock_path = self.root.join(".manager.lock");
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_path)?;
        set_private_file_permissions(&self.root.join(".manager.lock"))?;
        lock.lock()?;
        for entry in fs::read_dir(self.root.as_ref())? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            if let Ok(state) = read_state(&entry.path())
                && state.owner_id.as_deref() == Some(owner_id)
            {
                return self.get(&state.id);
            }
        }
        self.create_inner(
            name.into(),
            ComputerOptions::default(),
            Some(owner_id.to_owned()),
        )
    }

    /// Acquire exclusive access while a worker is attached to this computer.
    pub fn acquire(&self, id: &str) -> Result<ComputerLease> {
        let path = self.directory(id)?.join("computer.lock");
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)?;
        set_private_file_permissions(&self.directory(id)?.join("computer.lock"))?;
        lock.lock()?;
        Ok(ComputerLease { _lock: lock })
    }

    /// Attempt to acquire a computer without waiting for its current worker.
    pub fn try_acquire(&self, id: &str) -> Result<ComputerLease> {
        self.try_acquire_if_available(id)?
            .ok_or_else(|| anyhow!("this computer is already attached to another task"))
    }

    /// Attempt to acquire a computer without waiting, returning `None` when
    /// another process currently owns it. Desktop startup uses this so a
    /// previous session's lease cannot delay the Core ready handshake.
    pub fn try_acquire_if_available(&self, id: &str) -> Result<Option<ComputerLease>> {
        let path = self.directory(id)?.join("computer.lock");
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)?;
        set_private_file_permissions(&self.directory(id)?.join("computer.lock"))?;
        match lock.try_lock() {
            Ok(()) => Ok(Some(ComputerLease { _lock: lock })),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(error)) => Err(error.into()),
        }
    }

    fn create_inner(
        &self,
        name: String,
        options: ComputerOptions,
        owner_id: Option<String>,
    ) -> Result<ComputerInfo> {
        validate_options(&options)?;
        let name = name.trim();
        if name.is_empty() || name.len() > 100 {
            bail!("computer name must contain between 1 and 100 characters");
        }
        let id = format!("computer_{}", uuid::Uuid::new_v4());
        let directory = self.root.join(&id);
        fs::create_dir_all(directory.join("workspace"))?;
        fs::create_dir_all(directory.join("workspace/.home"))?;
        fs::create_dir_all(directory.join("workspace/.tmp"))?;
        set_private_permissions(&directory)?;
        set_private_permissions(&directory.join("workspace"))?;
        set_private_permissions(&directory.join("workspace/.home"))?;
        set_private_permissions(&directory.join("workspace/.tmp"))?;
        let state = ComputerState {
            id: id.clone(),
            name: name.to_owned(),
            created_at: unix_time(),
            options,
            owner_id,
        };
        write_state(&directory, &state)?;
        self.statuses
            .lock()
            .map_err(|_| anyhow!("computer state lock was poisoned"))?
            .insert(id.clone(), ComputerStatus::Created);
        Ok(self.info(state, ComputerStatus::Created))
    }

    pub fn list(&self) -> Result<Vec<ComputerInfo>> {
        let mut computers = Vec::new();
        for entry in fs::read_dir(self.root.as_ref())? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let Ok(state) = read_state(&entry.path()) else {
                continue;
            };
            let stored_status = self
                .statuses
                .lock()
                .map_err(|_| anyhow!("computer state lock was poisoned"))?
                .get(&state.id)
                .copied()
                .unwrap_or(ComputerStatus::Stopped);
            let status = self.current_status(&state.id, stored_status)?;
            computers.push(self.info(state, status));
        }
        computers.sort_by_key(|computer| computer.created_at);
        Ok(computers)
    }

    pub fn get(&self, id: &str) -> Result<ComputerInfo> {
        let state = read_state(&self.directory(id)?)?;
        let stored_status = self
            .statuses
            .lock()
            .map_err(|_| anyhow!("computer state lock was poisoned"))?
            .get(id)
            .copied()
            .unwrap_or(ComputerStatus::Stopped);
        let status = self.current_status(id, stored_status)?;
        Ok(self.info(state, status))
    }

    fn current_status(&self, id: &str, stored: ComputerStatus) -> Result<ComputerStatus> {
        #[cfg(test)]
        if self.host_backend {
            return Ok(stored);
        }
        if self.vm.is_active(id)? {
            Ok(ComputerStatus::Running)
        } else if stored == ComputerStatus::Running {
            Ok(ComputerStatus::Stopped)
        } else {
            Ok(stored)
        }
    }

    /// Change VM resources and network policy while the computer is stopped.
    pub fn set_options(&self, id: &str, options: ComputerOptions) -> Result<ComputerInfo> {
        validate_options(&options)?;
        let directory = self.directory(id)?;
        let mut state = read_state(&directory)?;
        if state.options != options && self.get(id)?.status == ComputerStatus::Running {
            bail!("stop the computer before changing its VM resources or network access");
        }
        let vm_lock_path = directory.join("vm.lock");
        if state.options != options && vm_lock_path.exists() {
            let lock = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&vm_lock_path)?;
            match lock.try_lock() {
                Ok(()) => {}
                Err(std::fs::TryLockError::WouldBlock) => {
                    bail!(
                        "stop the computer in its owning Luma process before changing VM settings"
                    )
                }
                Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
            }
        }
        if state.options.disk_gb != options.disk_gb && directory.join("vm/disk.qcow2").exists() {
            bail!(
                "the virtual disk size is fixed after the first VM boot; create a new computer to choose another size"
            );
        }
        state.options = options;
        write_state(&directory, &state)?;
        self.get(id)
    }

    pub async fn start(&self, id: &str) -> Result<ComputerInfo> {
        let info = self.get(id)?;
        #[cfg(all(not(test), not(target_os = "windows")))]
        self.vm
            .start(id, &self.directory(id)?, &info.workspace, &info.options)
            .await?;
        #[cfg(test)]
        if !self.host_backend {
            self.vm
                .start(id, &self.directory(id)?, &info.workspace, &info.options)
                .await?;
        }
        self.statuses
            .lock()
            .map_err(|_| anyhow!("computer state lock was poisoned"))?
            .insert(id.to_owned(), ComputerStatus::Running);
        Ok(ComputerInfo {
            status: ComputerStatus::Running,
            ..info
        })
    }

    pub async fn stop(&self, id: &str) -> Result<ComputerInfo> {
        self.get(id)?;
        let mut all = self.processes.lock().await;
        if let Some(processes) = all.get_mut(id) {
            for record in processes.values_mut() {
                kill_process_group(record.process_group);
                if record.child.try_wait()?.is_none() {
                    let _ = record.child.kill().await;
                }
                let _ = record.child.wait().await;
                if let Some(task) = record.stdout_task.take() {
                    let _ = task.await;
                }
                if let Some(task) = record.stderr_task.take() {
                    let _ = task.await;
                }
            }
            processes.clear();
        }
        #[cfg(not(test))]
        self.vm.stop(id)?;
        #[cfg(test)]
        if !self.host_backend {
            self.vm.stop(id)?;
        }
        self.statuses
            .lock()
            .map_err(|_| anyhow!("computer state lock was poisoned"))?
            .insert(id.to_owned(), ComputerStatus::Stopped);
        let mut info = self.get(id)?;
        info.status = ComputerStatus::Stopped;
        Ok(info)
    }

    pub async fn restart(&self, id: &str) -> Result<ComputerInfo> {
        self.stop(id).await?;
        self.start(id).await
    }

    pub async fn remove(&self, id: &str) -> Result<()> {
        let directory = self.directory(id)?;
        #[cfg(unix)]
        let _task_lease = {
            let path = directory.join("computer.lock");
            let lock = OpenOptions::new()
                .create(true)
                .truncate(false)
                .read(true)
                .write(true)
                .open(&path)?;
            set_private_file_permissions(&path)?;
            match lock.try_lock() {
                Ok(()) => lock,
                Err(std::fs::TryLockError::WouldBlock) => {
                    bail!("cannot remove a computer while a task is using it")
                }
                Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
            }
        };
        self.stop(id).await?;
        #[cfg(unix)]
        let _vm_lease = {
            let path = directory.join("vm.lock");
            let lock = OpenOptions::new()
                .create(true)
                .truncate(false)
                .read(true)
                .write(true)
                .open(&path)?;
            set_private_file_permissions(&path)?;
            match lock.try_lock() {
                Ok(()) => lock,
                Err(std::fs::TryLockError::WouldBlock) => {
                    bail!(
                        "cannot remove a computer while its VM is running in another Luma process"
                    )
                }
                Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
            }
        };
        fs::remove_dir_all(directory)?;
        self.statuses
            .lock()
            .map_err(|_| anyhow!("computer state lock was poisoned"))?
            .remove(id);
        self.processes.lock().await.remove(id);
        Ok(())
    }

    pub fn read_file(&self, id: &str, path: &str) -> Result<Vec<u8>> {
        let workspace = self.workspace(id)?;
        #[cfg(unix)]
        {
            let (parent, name) = open_relative_parent(&workspace, path, false)?;
            let fd = unsafe {
                libc::openat(
                    parent.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
                )
            };
            if fd < 0 {
                return Err(std::io::Error::last_os_error())
                    .context("could not open computer file");
            }
            let mut file = unsafe { fs::File::from_raw_fd(fd) };
            if !file.metadata()?.is_file() {
                bail!("computer path is not a regular file");
            }
            let mut contents = Vec::new();
            file.read_to_end(&mut contents)
                .context("could not read computer file")?;
            Ok(contents)
        }
        #[cfg(not(unix))]
        {
            let path = resolve_path(&workspace, path, false)?;
            fs::read(path).context("could not read computer file")
        }
    }

    pub fn write_file(&self, id: &str, path: &str, contents: &[u8]) -> Result<()> {
        let workspace = self.workspace(id)?;
        #[cfg(unix)]
        {
            let (parent, name) = open_relative_parent(&workspace, path, true)?;
            let fd = unsafe {
                libc::openat(
                    parent.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_TRUNC
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC
                        | libc::O_NONBLOCK,
                    0o600,
                )
            };
            if fd < 0 {
                return Err(std::io::Error::last_os_error())
                    .context("could not open computer file for writing");
            }
            let mut file = unsafe { fs::File::from_raw_fd(fd) };
            if !file.metadata()?.is_file() {
                bail!("computer path is not a regular file");
            }
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
            file.write_all(contents)
                .context("could not write computer file")
        }
        #[cfg(not(unix))]
        {
            let path = resolve_path(&workspace, path, true)?;
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
                set_private_permissions(parent)?;
            }
            fs::write(&path, contents).context("could not write computer file")?;
            set_private_file_permissions(&path)
        }
    }

    pub fn create_directory(&self, id: &str, path: &str) -> Result<()> {
        let workspace = self.workspace(id)?;
        #[cfg(unix)]
        {
            let _directory = open_relative_dir(&workspace, path, true)?;
            Ok(())
        }
        #[cfg(not(unix))]
        {
            let path = resolve_path(&workspace, path, true)?;
            fs::create_dir_all(&path).context("could not create computer directory")?;
            set_private_permissions(&path)
        }
    }

    pub fn list_directory(&self, id: &str, path: &str) -> Result<Vec<String>> {
        let workspace = self.workspace(id)?;
        #[cfg(unix)]
        {
            let directory = open_relative_dir(&workspace, path, false)?;
            let mut entries = list_directory_fd(&directory)?;
            entries.sort();
            Ok(entries)
        }
        #[cfg(not(unix))]
        {
            let path = resolve_path(&workspace, path, false)?;
            let mut entries = fs::read_dir(path)?
                .map(|entry| {
                    let entry = entry?;
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let suffix = if entry.file_type()?.is_dir() { "/" } else { "" };
                    Ok(format!("{name}{suffix}"))
                })
                .collect::<Result<Vec<_>>>()?;
            entries.sort();
            Ok(entries)
        }
    }

    pub fn move_path(&self, id: &str, from: &str, to: &str) -> Result<()> {
        let workspace = self.workspace(id)?;
        #[cfg(unix)]
        {
            let (source_parent, source_name) =
                open_relative_parent(&workspace, from, false).context("invalid source path")?;
            let (target_parent, target_name) =
                open_relative_parent(&workspace, to, true).context("invalid destination path")?;
            let result = unsafe {
                libc::renameat(
                    source_parent.as_raw_fd(),
                    source_name.as_ptr(),
                    target_parent.as_raw_fd(),
                    target_name.as_ptr(),
                )
            };
            if result < 0 {
                return Err(std::io::Error::last_os_error())
                    .context("could not move computer path");
            }
            Ok(())
        }
        #[cfg(not(unix))]
        {
            let from = resolve_path(&workspace, from, false)?;
            let to = resolve_path(&workspace, to, true)?;
            if from == workspace || to == workspace {
                bail!("the computer workspace root cannot be moved");
            }
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)?;
                set_private_permissions(parent)?;
            }
            fs::rename(from, to).context("could not move computer path")
        }
    }

    pub fn delete_path(&self, id: &str, path: &str) -> Result<()> {
        let workspace = self.workspace(id)?;
        #[cfg(unix)]
        {
            let (parent, name) =
                open_relative_parent(&workspace, path, false).context("invalid computer path")?;
            remove_entry_at(&parent, &name)
        }
        #[cfg(not(unix))]
        {
            let path = resolve_path(&workspace, path, false)?;
            if path == workspace {
                bail!("the computer workspace root cannot be deleted");
            }
            let metadata = fs::symlink_metadata(&path)?;
            if metadata.is_dir() {
                fs::remove_dir_all(path)?;
            } else {
                fs::remove_file(path)?;
            }
            Ok(())
        }
    }

    pub async fn start_process(&self, id: &str, command: &str) -> Result<String> {
        self.ensure_running(id)?;
        if command.trim().is_empty() || command.len() > MAX_COMMAND_BYTES {
            bail!("command must contain between 1 and {MAX_COMMAND_BYTES} bytes");
        }
        let workspace = self.workspace(id)?;
        #[cfg(test)]
        let options = self.get(id)?.options;
        #[cfg(test)]
        let mut process = if self.host_backend {
            sandboxed_command(&workspace, command, &options)?
        } else {
            let mut process = self.vm.ssh_command(id, command)?;
            process
                .env_clear()
                .env("HOME", workspace.join(".home"))
                .env("TMPDIR", workspace.join(".tmp"))
                .env(
                    "PATH",
                    "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                )
                .env("LANG", "en_US.UTF-8");
            process
        };
        #[cfg(not(test))]
        let mut process = {
            let mut process = self.vm.ssh_command(id, command)?;
            process
                .env_clear()
                .env("HOME", workspace.join(".home"))
                .env("TMPDIR", workspace.join(".tmp"))
                .env(
                    "PATH",
                    "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                )
                .env("LANG", "en_US.UTF-8");
            process
        };
        #[cfg(unix)]
        process.process_group(0);
        process
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .stdin(Stdio::piped());
        let mut child = process
            .spawn()
            .context("could not start computer process")?;
        let process_group = child.id();
        let stdin = Arc::new(AsyncMutex::new(child.stdin.take()));
        let stdout = Arc::new(Mutex::new(Vec::new()));
        let stderr = Arc::new(Mutex::new(Vec::new()));
        let stdout_task = if let Some(mut stream) = child.stdout.take() {
            let capture = stdout.clone();
            Some(tokio::spawn(async move {
                capture_stream(&mut stream, capture).await
            }))
        } else {
            None
        };
        let stderr_task = if let Some(mut stream) = child.stderr.take() {
            let capture = stderr.clone();
            Some(tokio::spawn(async move {
                capture_stream(&mut stream, capture).await
            }))
        } else {
            None
        };
        let process_id = format!("process_{}", uuid::Uuid::new_v4());
        let mut all_processes = self.processes.lock().await;
        if self
            .statuses
            .lock()
            .map_err(|_| anyhow!("computer state lock was poisoned"))?
            .get(id)
            .copied()
            .unwrap_or(ComputerStatus::Stopped)
            != ComputerStatus::Running
        {
            kill_process_group(process_group);
            let _ = child.kill().await;
            let _ = child.wait().await;
            bail!("computer {id} stopped while the process was starting");
        }
        all_processes.entry(id.to_owned()).or_default().insert(
            process_id.clone(),
            ProcessRecord {
                child,
                stdin,
                stdout,
                stderr,
                stdout_task,
                stderr_task,
                process_group,
            },
        );
        Ok(process_id)
    }

    pub async fn write_process_stdin(
        &self,
        id: &str,
        process_id: &str,
        input: &[u8],
    ) -> Result<()> {
        let stdin = {
            let all = self.processes.lock().await;
            all.get(id)
                .and_then(|processes| processes.get(process_id))
                .map(|record| record.stdin.clone())
                .ok_or_else(|| anyhow!("unknown process: {process_id}"))?
        };
        let mut stdin = stdin.lock().await;
        let stdin = stdin
            .as_mut()
            .ok_or_else(|| anyhow!("process stdin is unavailable"))?;
        stdin.write_all(input).await?;
        stdin.flush().await?;
        Ok(())
    }

    /// Close stdin so an interactive process can observe end-of-input.
    pub async fn close_process_stdin(&self, id: &str, process_id: &str) -> Result<()> {
        let stdin = {
            let all = self.processes.lock().await;
            all.get(id)
                .and_then(|processes| processes.get(process_id))
                .map(|record| record.stdin.clone())
                .ok_or_else(|| anyhow!("unknown process: {process_id}"))?
        };
        stdin.lock().await.take();
        Ok(())
    }

    /// Return the current state and captured output for every process.
    pub async fn list_processes(&self, id: &str) -> Result<Vec<ProcessInfo>> {
        self.get(id)?;
        let ids = self
            .processes
            .lock()
            .await
            .get(id)
            .map(|processes| processes.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        let mut result = Vec::with_capacity(ids.len());
        for process_id in ids {
            result.push(self.process_info(id, &process_id).await?);
        }
        Ok(result)
    }

    pub async fn process_info(&self, id: &str, process_id: &str) -> Result<ProcessInfo> {
        let mut all = self.processes.lock().await;
        let record = all
            .get_mut(id)
            .and_then(|processes| processes.get_mut(process_id))
            .ok_or_else(|| anyhow!("unknown process: {process_id}"))?;
        let status = record.child.try_wait()?;
        let group_running = process_group_is_running(record.process_group);
        if status.is_some() && !group_running {
            if let Some(task) = record.stdout_task.take() {
                let _ = task.await;
            }
            if let Some(task) = record.stderr_task.take() {
                let _ = task.await;
            }
        }
        Ok(ProcessInfo {
            id: process_id.to_owned(),
            running: status.is_none() || group_running,
            exit_code: status.and_then(|status| status.code()),
            stdout: captured_text(&record.stdout),
            stderr: captured_text(&record.stderr),
        })
    }

    pub async fn stop_process(&self, id: &str, process_id: &str) -> Result<ProcessInfo> {
        let mut all = self.processes.lock().await;
        let record = all
            .get_mut(id)
            .and_then(|processes| processes.get_mut(process_id))
            .ok_or_else(|| anyhow!("unknown process: {process_id}"))?;
        kill_process_group(record.process_group);
        if record.child.try_wait()?.is_none() {
            record.child.kill().await?;
        }
        let status = record.child.wait().await?;
        if let Some(task) = record.stdout_task.take() {
            let _ = task.await;
        }
        if let Some(task) = record.stderr_task.take() {
            let _ = task.await;
        }
        Ok(ProcessInfo {
            id: process_id.to_owned(),
            running: false,
            exit_code: status.code(),
            stdout: captured_text(&record.stdout),
            stderr: captured_text(&record.stderr),
        })
    }

    fn directory(&self, id: &str) -> Result<PathBuf> {
        validate_id(id)?;
        let path = self.root.join(id);
        if !path.join("computer.json").is_file() {
            bail!("unknown computer: {id}");
        }
        Ok(path)
    }

    fn workspace(&self, id: &str) -> Result<PathBuf> {
        let workspace = self.directory(id)?.join("workspace");
        Ok(workspace.canonicalize()?)
    }

    fn ensure_running(&self, id: &str) -> Result<()> {
        self.get(id)?;
        if self
            .statuses
            .lock()
            .map_err(|_| anyhow!("computer state lock was poisoned"))?
            .get(id)
            .copied()
            .unwrap_or(ComputerStatus::Stopped)
            != ComputerStatus::Running
        {
            bail!("computer {id} is stopped; start it before running commands");
        }
        Ok(())
    }

    fn info(&self, state: ComputerState, status: ComputerStatus) -> ComputerInfo {
        ComputerInfo {
            workspace: self.root.join(&state.id).join("workspace"),
            options: state.options,
            owner_id: state.owner_id,
            id: state.id,
            name: state.name,
            status,
            created_at: state.created_at,
        }
    }
}

fn validate_id(id: &str) -> Result<()> {
    if !id.starts_with("computer_")
        || id.len() > 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        bail!("invalid computer id");
    }
    Ok(())
}

fn validate_options(options: &ComputerOptions) -> Result<()> {
    if !(512..=16_384).contains(&options.memory_mb) {
        bail!("computer memory must be between 512 and 16384 MiB");
    }
    if !(1..=8).contains(&options.cpu_count) {
        bail!("computer CPU count must be between 1 and 8");
    }
    if !(4..=128).contains(&options.disk_gb) {
        bail!("computer disk size must be between 4 and 128 GiB");
    }
    Ok(())
}

#[cfg(unix)]
fn path_components(relative: &str) -> Result<Vec<CString>> {
    let path = Path::new(relative);
    let mut components = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(name) => components
                .push(CString::new(name.as_bytes()).context("computer path contains a null byte")?),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                bail!("computer paths must stay inside the workspace")
            }
        }
    }
    Ok(components)
}

#[cfg(unix)]
fn open_directory_at(parent: &fs::File, name: &CString) -> Result<fs::File> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error())
            .context("computer path is not a safe directory");
    }
    Ok(unsafe { fs::File::from_raw_fd(fd) })
}

#[cfg(unix)]
fn open_relative_dir(workspace: &Path, relative: &str, create: bool) -> Result<fs::File> {
    let mut directory = fs::File::open(workspace)?;
    for name in path_components(relative)? {
        if create {
            let result = unsafe { libc::mkdirat(directory.as_raw_fd(), name.as_ptr(), 0o700) };
            if result < 0 {
                let error = std::io::Error::last_os_error();
                if error.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(error).context("could not create computer directory");
                }
            }
        }
        directory = open_directory_at(&directory, &name)?;
    }
    Ok(directory)
}

#[cfg(unix)]
fn open_relative_parent(
    workspace: &Path,
    relative: &str,
    create: bool,
) -> Result<(fs::File, CString)> {
    let mut components = path_components(relative)?;
    let name = components
        .pop()
        .ok_or_else(|| anyhow!("the workspace root has no parent entry"))?;
    let mut directory = fs::File::open(workspace)?;
    for component in components {
        if create {
            let result = unsafe { libc::mkdirat(directory.as_raw_fd(), component.as_ptr(), 0o700) };
            if result < 0 {
                let error = std::io::Error::last_os_error();
                if error.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(error).context("could not create computer directory");
                }
            }
        }
        directory = open_directory_at(&directory, &component)?;
    }
    Ok((directory, name))
}

#[cfg(unix)]
fn directory_names(directory: &fs::File) -> Result<Vec<CString>> {
    let duplicate = unsafe { libc::dup(directory.as_raw_fd()) };
    if duplicate < 0 {
        return Err(std::io::Error::last_os_error())
            .context("could not inspect computer directory");
    }
    let stream = unsafe { libc::fdopendir(duplicate) };
    if stream.is_null() {
        unsafe { libc::close(duplicate) };
        return Err(std::io::Error::last_os_error())
            .context("could not inspect computer directory");
    }
    let mut names = Vec::new();
    loop {
        let entry = unsafe { libc::readdir(stream) };
        if entry.is_null() {
            break;
        }
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
        if name.to_bytes() != b"." && name.to_bytes() != b".." {
            names.push(name.to_owned());
        }
    }
    unsafe { libc::closedir(stream) };
    Ok(names)
}

#[cfg(unix)]
fn stat_at(parent: &fs::File, name: &CString) -> Result<libc::stat> {
    let mut metadata = std::mem::MaybeUninit::<libc::stat>::zeroed();
    let result = unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            metadata.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if result < 0 {
        return Err(std::io::Error::last_os_error()).context("computer path does not exist");
    }
    Ok(unsafe { metadata.assume_init() })
}

#[cfg(unix)]
fn list_directory_fd(directory: &fs::File) -> Result<Vec<String>> {
    let mut entries = Vec::new();
    for name in directory_names(directory)? {
        let metadata = stat_at(directory, &name)?;
        let suffix = if metadata.st_mode & libc::S_IFMT == libc::S_IFDIR {
            "/"
        } else {
            ""
        };
        entries.push(format!("{}{suffix}", name.to_string_lossy()));
    }
    Ok(entries)
}

#[cfg(unix)]
fn remove_entry_at(parent: &fs::File, name: &CString) -> Result<()> {
    let metadata = stat_at(parent, name)?;
    let is_directory = metadata.st_mode & libc::S_IFMT == libc::S_IFDIR;
    if is_directory {
        let directory = open_directory_at(parent, name)?;
        for child in directory_names(&directory)? {
            remove_entry_at(&directory, &child)?;
        }
    }
    let flags = if is_directory { libc::AT_REMOVEDIR } else { 0 };
    let result = unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), flags) };
    if result < 0 {
        return Err(std::io::Error::last_os_error()).context("could not delete computer path");
    }
    Ok(())
}

#[cfg(not(unix))]
fn resolve_path(workspace: &Path, relative: &str, allow_missing: bool) -> Result<PathBuf> {
    let relative = Path::new(relative);
    if relative.as_os_str().is_empty() {
        return Ok(workspace.to_path_buf());
    }
    if relative.components().any(|component| {
        matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        bail!("computer paths must stay inside the workspace");
    }
    let mut current = workspace.to_path_buf();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            continue;
        };
        current.push(name);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                bail!("computer paths cannot traverse symbolic links")
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && allow_missing => {}
            Err(error) => return Err(error.into()),
        }
    }
    if !current.starts_with(workspace) {
        bail!("computer path escaped its workspace");
    }
    Ok(current)
}

#[cfg(test)]
fn sandboxed_command(
    workspace: &Path,
    command: &str,
    options: &ComputerOptions,
) -> Result<Command> {
    #[cfg(target_os = "macos")]
    {
        let profile = macos_profile(workspace, options);
        let mut process = Command::new("/usr/bin/sandbox-exec");
        process
            .arg("-p")
            .arg(profile)
            .arg("/bin/sh")
            .arg("-c")
            .arg(command)
            .current_dir(workspace);
        configure_process_environment(
            &mut process,
            workspace,
            &workspace.join(".home"),
            &workspace.join(".tmp"),
        )?;
        Ok(process)
    }
    #[cfg(target_os = "linux")]
    {
        let mut process = Command::new("bwrap");
        process.args(["--die-with-parent", "--new-session", "--unshare-all"]);
        if options.network_access {
            process.arg("--share-net");
        }
        for path in ["/usr", "/bin", "/sbin", "/lib", "/lib64"] {
            if Path::new(path).exists() {
                process.args(["--ro-bind", path, path]);
            }
        }
        process.args([
            "--dir",
            "/etc",
            "--dir",
            "/etc/ssl",
            "--dir",
            "/var",
            "--dir",
            "/run",
            "--dir",
            "/home",
            "--dir",
            "/root",
            "--dir",
            "/workspace",
            "--dir",
            "/nix",
        ]);
        for path in [
            "/etc/ld.so.cache",
            "/etc/alternatives",
            "/etc/ssl/certs",
            "/etc/passwd",
            "/etc/group",
            "/etc/nsswitch.conf",
            "/etc/hosts",
            "/etc/hostname",
            "/etc/resolv.conf",
            "/nix/store",
            "/run/current-system",
            "/etc/static",
        ] {
            if Path::new(path).exists() {
                process.args(["--ro-bind", path, path]);
            }
        }
        process
            .args([
                "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--bind",
            ])
            .arg(workspace)
            .arg("/workspace")
            .args(["--chdir"])
            .arg("/workspace")
            .args(["/bin/sh", "-c", command]);
        configure_process_environment(
            &mut process,
            workspace,
            Path::new("/workspace/.home"),
            Path::new("/workspace/.tmp"),
        )?;
        Ok(process)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = (workspace, command);
        bail!("isolated computers are not yet supported on Windows")
    }
}

#[cfg(all(test, target_os = "macos"))]
fn macos_profile(workspace: &Path, options: &ComputerOptions) -> String {
    let workspace = sbpl_quote(&workspace.to_string_lossy());
    let home = sbpl_quote(&dirs::home_dir().unwrap_or_default().to_string_lossy());
    let mut profile = format!(
        "(version 1)\n(allow default)\n(deny file-read* (subpath \"/Users\") (subpath \"{home}\") (subpath \"/Volumes\") (subpath \"/Network\") (subpath \"/private/var/root\") (subpath \"/Library/Keychains\") (subpath \"/private/var/db/dslocal\"))\n(deny file-write*)\n(allow file-read* (subpath \"{workspace}\"))\n(allow file-write* (subpath \"{workspace}\"))\n"
    );
    if !options.network_access {
        profile.push_str("(deny network*)\n");
    }
    profile
}

#[cfg(all(test, target_os = "macos"))]
fn sbpl_quote(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

#[cfg(test)]
fn configure_process_environment(
    process: &mut Command,
    workspace: &Path,
    home: &Path,
    temp: &Path,
) -> Result<()> {
    fs::create_dir_all(workspace.join(".home"))?;
    fs::create_dir_all(workspace.join(".tmp"))?;
    set_private_permissions(&workspace.join(".home"))?;
    set_private_permissions(&workspace.join(".tmp"))?;
    process
        .env_clear()
        .env("HOME", home)
        .env("TMPDIR", temp)
        .env(
            "PATH",
            "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin",
        )
        .env("LANG", "en_US.UTF-8");
    Ok(())
}

#[cfg(unix)]
fn set_private_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_private_permissions(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(unix)]
fn set_private_file_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_private_file_permissions(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(unix)]
fn kill_process_group(process_group: Option<u32>) {
    if let Some(process_group) = process_group {
        // Each command starts in its own process group, so background children
        // are stopped together with the shell that launched them.
        unsafe {
            libc::kill(-(process_group as i32), libc::SIGKILL);
        }
    }
}

#[cfg(not(unix))]
fn kill_process_group(_process_group: Option<u32>) {}

#[cfg(unix)]
fn process_group_is_running(process_group: Option<u32>) -> bool {
    process_group.is_some_and(|group| unsafe {
        libc::kill(-(group as i32), 0) == 0
            || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    })
}

#[cfg(not(unix))]
fn process_group_is_running(_process_group: Option<u32>) -> bool {
    false
}

async fn capture_stream<R: tokio::io::AsyncRead + Unpin>(
    stream: &mut R,
    capture: Arc<Mutex<Vec<u8>>>,
) {
    let mut buffer = [0_u8; 8192];
    while let Ok(read) = stream.read(&mut buffer).await {
        if read == 0 {
            break;
        }
        if let Ok(mut output) = capture.lock() {
            let remaining = MAX_CAPTURE_BYTES.saturating_sub(output.len());
            output.extend_from_slice(&buffer[..read.min(remaining)]);
        }
    }
}

fn captured_text(capture: &Arc<Mutex<Vec<u8>>>) -> String {
    capture
        .lock()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

fn write_state(directory: &Path, state: &ComputerState) -> Result<()> {
    let path = directory.join("computer.json");
    let temporary = directory.join("computer.json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(state)?)?;
    set_private_file_permissions(&temporary)?;
    fs::rename(temporary, path)?;
    Ok(())
}

fn read_state(directory: &Path) -> Result<ComputerState> {
    let state: ComputerState = serde_json::from_slice(&fs::read(directory.join("computer.json"))?)?;
    validate_id(&state.id)?;
    Ok(state)
}

fn unix_time() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn computer_state_and_files_survive_manager_reopen() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("persistent test").unwrap();
        assert_eq!(
            manager.get(&computer.id).unwrap().status,
            ComputerStatus::Created
        );
        manager
            .write_file(&computer.id, "notes/todo.txt", b"persisted")
            .unwrap();
        let reopened = ComputerManager::open(root.path()).unwrap();
        let restored = reopened.get(&computer.id).unwrap();
        assert_eq!(restored.name, "persistent test");
        assert_eq!(restored.status, ComputerStatus::Stopped);
        assert_eq!(
            reopened.read_file(&computer.id, "notes/todo.txt").unwrap(),
            b"persisted"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&computer.workspace)
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(computer.workspace.join("notes/todo.txt"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn filesystem_rejects_traversal_and_symlinks() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("safe paths").unwrap();
        assert!(manager.read_file(&computer.id, "../secret").is_err());
        #[cfg(unix)]
        {
            fs::write(outside.path().join("secret.txt"), b"host secret").unwrap();
            std::os::unix::fs::symlink(outside.path(), computer.workspace.join("escape")).unwrap();
            assert!(manager.read_file(&computer.id, "escape/secret").is_err());
            assert!(
                manager
                    .write_file(&computer.id, "escape/new.txt", b"no")
                    .is_err()
            );
            assert!(
                manager
                    .create_directory(&computer.id, "escape/new-dir")
                    .is_err()
            );
            assert!(manager.list_directory(&computer.id, "escape").is_err());
            assert!(
                manager
                    .move_path(&computer.id, "escape/secret.txt", "copied.txt")
                    .is_err()
            );
            assert!(
                manager
                    .delete_path(&computer.id, "escape/secret.txt")
                    .is_err()
            );

            std::os::unix::fs::symlink(
                outside.path().join("secret.txt"),
                computer.workspace.join("secret-link"),
            )
            .unwrap();
            assert!(manager.read_file(&computer.id, "secret-link").is_err());
            assert!(
                manager
                    .write_file(&computer.id, "secret-link", b"overwritten")
                    .is_err()
            );
            assert_eq!(
                fs::read(outside.path().join("secret.txt")).unwrap(),
                b"host secret"
            );
        }
    }

    #[test]
    fn filesystem_supports_directory_move_and_delete() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("filesystem operations").unwrap();
        manager
            .create_directory(&computer.id, "drafts/2026")
            .unwrap();
        manager
            .write_file(&computer.id, "drafts/2026/notes.txt", b"hello")
            .unwrap();
        manager
            .move_path(&computer.id, "drafts/2026/notes.txt", "notes/final.txt")
            .unwrap();
        assert_eq!(
            manager.read_file(&computer.id, "notes/final.txt").unwrap(),
            b"hello"
        );
        assert!(manager.delete_path(&computer.id, "drafts").is_ok());
        assert!(manager.delete_path(&computer.id, "").is_err());
        assert!(manager.move_path(&computer.id, "", "moved-root").is_err());
    }

    #[tokio::test]
    async fn terminal_processes_are_supervised_and_capture_output() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("terminal test").unwrap();
        manager.start(&computer.id).await.unwrap();
        let process = manager
            .start_process(&computer.id, "printf hello; printf problem >&2")
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let info = manager.process_info(&computer.id, &process).await.unwrap();
        assert!(!info.running);
        assert_eq!(info.stdout, "hello", "stderr: {}", info.stderr);
        assert_eq!(info.stderr, "problem", "stdout: {}", info.stdout);
        assert_eq!(info.exit_code, Some(0));
        assert_eq!(manager.list_processes(&computer.id).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn stopping_a_process_also_stops_its_background_children() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("process group test").unwrap();
        manager.start(&computer.id).await.unwrap();
        let process = manager
            .start_process(&computer.id, "sleep 30 & echo ready")
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let info = manager.process_info(&computer.id, &process).await.unwrap();
        assert!(
            info.running,
            "background child should keep the process group alive"
        );
        let stopped = manager.stop_process(&computer.id, &process).await.unwrap();
        assert!(!stopped.running);
    }

    #[tokio::test]
    async fn terminal_supports_interactive_stdin_and_eof() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("interactive terminal test").unwrap();
        manager.start(&computer.id).await.unwrap();
        let process = manager
            .start_process(&computer.id, "read line; printf 'received:%s' \"$line\"")
            .await
            .unwrap();
        manager
            .write_process_stdin(&computer.id, &process, b"hello\n")
            .await
            .unwrap();
        manager
            .close_process_stdin(&computer.id, &process)
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let info = manager.process_info(&computer.id, &process).await.unwrap();
        assert!(!info.running);
        assert_eq!(info.stdout, "received:hello");
    }

    #[tokio::test]
    async fn dropping_manager_stops_its_processes() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("shutdown cleanup").unwrap();
        manager.start(&computer.id).await.unwrap();
        let marker = computer.workspace.join("should-not-exist.txt");
        let command = format!("sleep 0.5; touch '{}'", marker.display());
        manager.start_process(&computer.id, &command).await.unwrap();
        drop(manager);
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(
            !marker.exists(),
            "dropping the manager should kill its process group"
        );
    }

    #[test]
    fn network_access_is_disabled_by_default_and_persisted() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("offline by default").unwrap();
        assert!(!computer.options.network_access);
        let online = manager
            .create_with_options(
                "network enabled",
                ComputerOptions {
                    network_access: true,
                    ..ComputerOptions::default()
                },
            )
            .unwrap();
        let reopened = ComputerManager::open(root.path()).unwrap();
        assert!(reopened.get(&online.id).unwrap().options.network_access);
        assert_eq!(computer.options.memory_mb, 1024);
        assert_eq!(computer.options.cpu_count, 2);
        assert_eq!(computer.options.disk_gb, 8);
    }

    #[test]
    fn vm_resource_limits_are_validated() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        assert!(manager.create("too little memory").is_ok());
        assert!(
            manager
                .create_with_options(
                    "invalid memory",
                    ComputerOptions {
                        memory_mb: 256,
                        ..ComputerOptions::default()
                    }
                )
                .is_err()
        );
        assert!(
            manager
                .create_with_options(
                    "invalid CPU count",
                    ComputerOptions {
                        cpu_count: 0,
                        ..ComputerOptions::default()
                    }
                )
                .is_err()
        );
        assert!(
            manager
                .create_with_options(
                    "invalid disk size",
                    ComputerOptions {
                        disk_gb: 2,
                        ..ComputerOptions::default()
                    }
                )
                .is_err()
        );
        let computer = manager.create("fixed disk").unwrap();
        fs::create_dir_all(computer.workspace.parent().unwrap().join("vm")).unwrap();
        fs::write(
            computer.workspace.parent().unwrap().join("vm/disk.qcow2"),
            b"disk",
        )
        .unwrap();
        assert!(
            manager
                .set_options(
                    &computer.id,
                    ComputerOptions {
                        disk_gb: 16,
                        ..ComputerOptions::default()
                    }
                )
                .is_err()
        );
        let legacy: ComputerOptions = serde_json::from_str(r#"{"network_access":true}"#).unwrap();
        assert_eq!(legacy.memory_mb, 1024);
        assert_eq!(legacy.cpu_count, 2);
        assert_eq!(legacy.disk_gb, 8);
    }

    #[tokio::test]
    async fn vm_settings_require_a_stopped_computer() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("resource changes").unwrap();
        manager.start(&computer.id).await.unwrap();
        assert!(
            manager
                .set_options(
                    &computer.id,
                    ComputerOptions {
                        memory_mb: 2048,
                        ..ComputerOptions::default()
                    }
                )
                .is_err()
        );
        manager.stop(&computer.id).await.unwrap();
        assert_eq!(
            manager
                .set_options(
                    &computer.id,
                    ComputerOptions {
                        memory_mb: 2048,
                        ..ComputerOptions::default()
                    }
                )
                .unwrap()
                .options
                .memory_mb,
            2048
        );
    }

    #[tokio::test]
    async fn removing_a_computer_requires_no_active_task_lease() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("leased computer").unwrap();
        let lease = manager.acquire(&computer.id).unwrap();
        assert!(manager.remove(&computer.id).await.is_err());
        drop(lease);
        manager.remove(&computer.id).await.unwrap();
        assert!(manager.get(&computer.id).is_err());
    }

    #[test]
    fn agent_ownership_is_persistent_and_computer_leases_are_exclusive() {
        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let first = manager
            .get_or_create_for_owner("agent_ada", "Ada's computer")
            .unwrap();
        let same = manager
            .get_or_create_for_owner("agent_ada", "ignored name")
            .unwrap();
        let other = manager
            .get_or_create_for_owner("agent_bo", "Bo's computer")
            .unwrap();
        assert_eq!(first.id, same.id);
        assert_ne!(first.id, other.id);
        let reopened = ComputerManager::open(root.path()).unwrap();
        assert_eq!(
            reopened
                .get_or_create_for_owner("agent_ada", "restored computer")
                .unwrap()
                .id,
            first.id
        );

        let lease = manager.try_acquire(&first.id).unwrap();
        let second_manager = ComputerManager::open(root.path()).unwrap();
        assert!(second_manager.try_acquire(&first.id).is_err());
        assert!(
            second_manager
                .try_acquire_if_available(&first.id)
                .unwrap()
                .is_none()
        );
        drop(lease);
        assert!(second_manager.try_acquire(&first.id).is_ok());
        assert!(
            second_manager
                .try_acquire_if_available(&first.id)
                .unwrap()
                .is_some()
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_profile_allows_the_workspace_and_denies_host_home_and_network() {
        let workspace = Path::new("/tmp/luma computer");
        let profile = macos_profile(workspace, &ComputerOptions::default());
        assert!(profile.contains("(allow default)"));
        assert!(profile.contains("(deny file-read*"));
        assert!(profile.contains("/tmp/luma computer"));
        assert!(profile.contains("/Volumes"));
        assert!(profile.contains("(deny network*)"));
        let network_profile = macos_profile(
            workspace,
            &ComputerOptions {
                network_access: true,
                ..ComputerOptions::default()
            },
        );
        assert!(!network_profile.contains("(deny network*)"));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn macos_terminal_cannot_read_host_home_or_write_outside_workspace() {
        let host_home = dirs::home_dir()
            .unwrap()
            .to_string_lossy()
            .replace('\'', "'\\''");
        let host_marker = format!(
            "/private/tmp/luma-computer-host-write-{}.txt",
            uuid::Uuid::new_v4()
        );
        let command = format!(
            "if ls '{host_home}' >/dev/null 2>&1; then printf host-readable; else printf host-read-blocked; fi; if touch '{host_marker}' 2>/dev/null; then printf host-writable; else printf host-write-blocked; fi"
        );

        let root = tempfile::tempdir().unwrap();
        let manager = ComputerManager::open(root.path()).unwrap();
        let computer = manager.create("macOS isolation test").unwrap();
        manager.start(&computer.id).await.unwrap();
        let process = manager.start_process(&computer.id, &command).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let info = manager.process_info(&computer.id, &process).await.unwrap();
        assert_eq!(info.exit_code, Some(0), "stderr: {}", info.stderr);
        assert_eq!(info.stdout, "host-read-blockedhost-write-blocked");
        assert!(!Path::new(&host_marker).exists());
    }
}
