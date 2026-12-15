//! One-click setup of a Luma Computer, driven by the desktop settings page.

use std::sync::Mutex;

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};

use super::{ComputerManager, vm};
use crate::install;

#[derive(Clone)]
enum Phase {
    Idle,
    Installing,
    Starting,
    Failed(String),
}

static PHASE: Mutex<Phase> = Mutex::new(Phase::Idle);

fn set_phase(phase: Phase) {
    *PHASE.lock().unwrap_or_else(|lock| lock.into_inner()) = phase;
}

fn phase() -> Phase {
    PHASE
        .lock()
        .unwrap_or_else(|lock| lock.into_inner())
        .clone()
}

/// What the setup page shows. Never starts or downloads anything.
pub fn status(manager: &ComputerManager, id: &str) -> Result<Value> {
    let computer = manager.get(id)?;
    let missing = vm::missing_requirements();
    let image_ready = manager.vm.image_ready();
    let (downloaded, total) = vm::download_progress();
    let (step, error) = match phase() {
        Phase::Idle => ("idle", None),
        Phase::Installing => ("installing", None),
        Phase::Starting if image_ready => ("booting", None),
        Phase::Starting => ("downloading", None),
        Phase::Failed(error) => ("failed", Some(error)),
    };
    let has_disk = manager.directory(id)?.join("vm/disk.qcow2").exists();
    Ok(json!({
        "supported": !cfg!(target_os = "windows"),
        "enabled": install::component_enabled("computer-vm"),
        "step": step,
        "error": error,
        "missing": missing,
        "install_command": install_command(),
        "can_install": homebrew().is_some(),
        "image_ready": image_ready,
        "has_disk": has_disk,
        "downloaded": downloaded,
        "total": total,
        "computer": computer,
    }))
}

/// Installs what is missing, then downloads and boots the VM in the
/// background. Calling it while it runs does nothing.
pub fn begin(manager: &ComputerManager, id: &str) -> Result<()> {
    if cfg!(target_os = "windows") {
        bail!("Luma Computer virtual machines are not supported on Windows yet");
    }
    manager.get(id)?;
    {
        let mut phase = PHASE.lock().unwrap_or_else(|lock| lock.into_inner());
        if matches!(*phase, Phase::Installing | Phase::Starting) {
            return Ok(());
        }
        *phase = Phase::Starting;
    }
    let (manager, id) = (manager.clone(), id.to_owned());
    tokio::spawn(async move {
        match run(&manager, &id).await {
            Ok(()) => set_phase(Phase::Idle),
            Err(error) => set_phase(Phase::Failed(format!("{error:#}"))),
        }
    });
    Ok(())
}

async fn run(manager: &ComputerManager, id: &str) -> Result<()> {
    if !vm::missing_requirements().is_empty() {
        set_phase(Phase::Installing);
        install_requirements().await?;
        set_phase(Phase::Starting);
    }
    set_enabled(true)?;
    manager.start(id).await?;
    Ok(())
}

fn homebrew() -> Option<std::path::PathBuf> {
    cfg!(target_os = "macos")
        .then(|| vm::find_program("brew"))
        .flatten()
}

fn install_command() -> &'static str {
    if cfg!(target_os = "macos") {
        "brew install qemu"
    } else {
        "install QEMU, qemu-img, OpenSSH, EDK2 firmware and genisoimage with your package manager"
    }
}

async fn install_requirements() -> Result<()> {
    let brew = homebrew().ok_or_else(|| {
        anyhow!(
            "Luma cannot install the requirements here. Please {} and try again.",
            install_command()
        )
    })?;
    let output = tokio::process::Command::new(brew)
        .args(["install", "qemu"])
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .context("could not run Homebrew")?;
    if !output.status.success() {
        bail!(
            "brew install qemu failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    let missing = vm::missing_requirements();
    if !missing.is_empty() {
        bail!(
            "still missing after installing QEMU: {}",
            missing.join(", ")
        );
    }
    Ok(())
}

/// Turns the computer tools on or off for agents.
pub fn set_enabled(enabled: bool) -> Result<()> {
    let path = install::record_path();
    let components = install::read_record(&path).components;
    // No list means every component is enabled, so there is nothing to add.
    if enabled && components.is_none() {
        return Ok(());
    }
    install::update_record(
        &path,
        install::InstallRecord {
            components: Some(install::with_component(components, "computer-vm", enabled)),
            ..Default::default()
        },
    )
}
