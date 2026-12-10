//! Tools that only Code mode gets.
//!
//! Teammates build on `default_registry()` and never see these: they cover the
//! edit, check and commit loop of a person working in their own repository,
//! where Teammates act on someone's behalf and keep to the shared tools.
//! Every tool here changes something, so each one goes through approval.

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;

use super::{
    Tool,
    git::{command_output, git, repository_path},
};

const CHECK_TIMEOUT: Duration = Duration::from_secs(300);
const CHECK_OUTPUT_BYTES: usize = 20_000;
const MAX_COMMIT_MESSAGE: usize = 5_000;

fn parse<T: for<'de> Deserialize<'de>>(tool: &str, input: &str) -> Result<T> {
    serde_json::from_str(input).with_context(|| format!("invalid {tool} JSON"))
}

// ---------------------------------------------------------------------------
// git_commit
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct CommitInput {
    #[serde(default = "dot")]
    path: String,
    message: String,
}

fn dot() -> String {
    ".".into()
}

pub struct GitCommit;

impl Tool for GitCommit {
    fn name(&self) -> &str {
        "git_commit"
    }

    fn description(&self) -> &str {
        "Commit the files that are already staged. Input JSON: {\"path\":\"repository directory\",\"message\":\"commit message\"}. Stage files with git_stage first; nothing is staged for you. Repository hooks run, and there is no way to skip them or amend a commit."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let args: CommitInput = parse("git_commit", input)?;
        let message = args.message.trim();
        if message.is_empty() {
            bail!("git_commit: the commit message cannot be empty");
        }
        if message.len() > MAX_COMMIT_MESSAGE {
            bail!("git_commit: the commit message is longer than {MAX_COMMIT_MESSAGE} bytes");
        }
        let repository = repository_path(&args.path)?;
        let staged = git(&repository)
            .args(["diff", "--cached", "--quiet"])
            .status()
            .context("failed to execute git diff; is Git installed?")?;
        if staged.success() {
            bail!("git_commit: nothing is staged. Stage files with git_stage first.");
        }
        let output = git(&repository)
            .args(["commit", "--quiet", "-m", message])
            .output()
            .context("failed to execute git commit")?;
        command_output("git commit", output)?;
        let summary = git(&repository)
            .args(["log", "-1", "--oneline", "--shortstat"])
            .output()
            .context("failed to read the new commit")?;
        Ok(format!(
            "Committed.\n{}",
            command_output("git log", summary)?.trim()
        ))
    }
}

// ---------------------------------------------------------------------------
// git_switch
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct SwitchInput {
    #[serde(default = "dot")]
    path: String,
    branch: String,
    #[serde(default)]
    create: bool,
}

pub struct GitSwitch;

impl Tool for GitSwitch {
    fn name(&self) -> &str {
        "git_switch"
    }

    fn description(&self) -> &str {
        "Switch to a branch, or create one and switch to it. Input JSON: {\"path\":\"repository directory\",\"branch\":\"name\",\"create\":false}. Set create=true to start a new branch from the current commit. Git refuses to switch when local changes would be overwritten."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let args: SwitchInput = parse("git_switch", input)?;
        let branch = args.branch.trim();
        if branch.is_empty() || branch.starts_with('-') {
            bail!("git_switch: invalid branch name");
        }
        let repository = repository_path(&args.path)?;
        let valid = git(&repository)
            .args(["check-ref-format", "--branch", branch])
            .output()
            .context("failed to execute git check-ref-format")?;
        if !valid.status.success() {
            bail!("git_switch: `{branch}` is not a valid branch name");
        }
        let mut command = git(&repository);
        command.arg("switch");
        if args.create {
            command.arg("--create");
        }
        command.arg(branch);
        let output = command.output().context("failed to execute git switch")?;
        if !output.status.success() {
            bail!(
                "git switch failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(if args.create {
            format!("Created and switched to {branch}.")
        } else {
            format!("Switched to {branch}.")
        })
    }
}

// ---------------------------------------------------------------------------
// git_stash
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct StashInput {
    #[serde(default = "dot")]
    path: String,
    action: String,
    message: Option<String>,
}

pub struct GitStash;

impl Tool for GitStash {
    fn name(&self) -> &str {
        "git_stash"
    }

    fn description(&self) -> &str {
        "Set local changes aside or bring them back. Input JSON: {\"path\":\"repository directory\",\"action\":\"push|pop|list\",\"message\":\"optional label for push\"}. push stashes tracked changes (untracked files stay), pop re-applies the newest stash and drops it, list shows what is stashed."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let args: StashInput = parse("git_stash", input)?;
        let repository = repository_path(&args.path)?;
        let mut command = git(&repository);
        command.arg("stash");
        match args.action.as_str() {
            "push" => {
                command.arg("push");
                if let Some(message) = args.message.as_deref().map(str::trim)
                    && !message.is_empty()
                {
                    command.args(["--message", message]);
                }
            }
            "pop" => {
                command.arg("pop");
            }
            "list" => {
                command.arg("list");
            }
            other => bail!("git_stash: unknown action `{other}`; use push, pop or list"),
        }
        let output = command.output().context("failed to execute git stash")?;
        let text = command_output("git stash", output)?;
        Ok(if text.trim().is_empty() {
            format!("git stash {}: done.", args.action)
        } else {
            text
        })
    }
}

// ---------------------------------------------------------------------------
// move_file / delete_file
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct MoveInput {
    from: String,
    to: String,
}

pub struct MoveFile;

impl Tool for MoveFile {
    fn name(&self) -> &str {
        "move_file"
    }

    fn description(&self) -> &str {
        "Move or rename a file or directory inside the workspace. Input JSON: {\"from\":\"existing path\",\"to\":\"new path\"}. Missing parent directories of `to` are created. It refuses to overwrite anything that already exists."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let args: MoveInput = parse("move_file", input)?;
        let (from, to) = (Path::new(&args.from), Path::new(&args.to));
        if args.from.trim().is_empty() || args.to.trim().is_empty() {
            bail!("move_file: both `from` and `to` are required");
        }
        if fs::symlink_metadata(from).is_err() {
            bail!("move_file: `{}` does not exist", args.from);
        }
        if fs::symlink_metadata(to).is_ok() {
            bail!(
                "move_file: `{}` already exists; nothing was overwritten",
                args.to
            );
        }
        if let Some(parent) = to.parent().filter(|parent| !parent.as_os_str().is_empty()) {
            fs::create_dir_all(parent)
                .with_context(|| format!("could not create {}", parent.display()))?;
        }
        fs::rename(from, to).with_context(|| format!("could not move {}", args.from))?;
        Ok(format!("Moved {} to {}.", args.from, args.to))
    }
}

#[derive(Deserialize)]
struct DeleteInput {
    path: String,
}

pub struct DeleteFile;

impl Tool for DeleteFile {
    fn name(&self) -> &str {
        "delete_file"
    }

    fn description(&self) -> &str {
        "Delete one file inside the workspace. Input JSON: {\"path\":\"file\"}. Directories are refused, so a whole tree can never go in one call. The deletion is not undoable unless the file is tracked by Git."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let args: DeleteInput = parse("delete_file", input)?;
        if args.path.trim().is_empty() {
            bail!("delete_file: a path is required");
        }
        let metadata = fs::symlink_metadata(&args.path)
            .with_context(|| format!("delete_file: `{}` does not exist", args.path))?;
        if metadata.is_dir() {
            bail!(
                "delete_file: `{}` is a directory; only files can be deleted",
                args.path
            );
        }
        fs::remove_file(&args.path).with_context(|| format!("could not delete {}", args.path))?;
        Ok(format!("Deleted {}.", args.path))
    }
}

// ---------------------------------------------------------------------------
// run_checks
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct ChecksInput {
    #[serde(default = "dot")]
    path: String,
    kind: String,
    filter: Option<String>,
}

pub struct RunChecks;

/// The command a kind of check runs in a project, from what the project has.
fn plan_check(dir: &Path, kind: &str, filter: Option<&str>) -> Result<(String, Vec<String>)> {
    let strings = |parts: &[&str]| {
        parts
            .iter()
            .map(|part| part.to_string())
            .collect::<Vec<_>>()
    };
    if !matches!(kind, "test" | "lint" | "typecheck" | "build") {
        bail!("run_checks: kind must be test, lint, typecheck or build");
    }
    let filter = filter.map(str::trim).filter(|value| !value.is_empty());
    if let Some(filter) = filter
        && (filter.starts_with('-') || kind != "test")
    {
        bail!("run_checks: `filter` is a test name and only applies to kind=test");
    }

    if dir.join("Cargo.toml").is_file() {
        let mut args = match kind {
            "test" => strings(&["test"]),
            "lint" => strings(&["clippy", "--all-targets", "--", "-D", "warnings"]),
            "typecheck" => strings(&["check", "--all-targets"]),
            _ => strings(&["build"]),
        };
        if let Some(filter) = filter {
            args.push(filter.to_string());
        }
        return Ok(("cargo".into(), args));
    }

    if let Ok(manifest) = fs::read_to_string(dir.join("package.json")) {
        let manifest: serde_json::Value =
            serde_json::from_str(&manifest).context("package.json is not valid JSON")?;
        let candidates: &[&str] = match kind {
            "test" => &["test"],
            "lint" => &["lint"],
            "typecheck" => &["typecheck", "type-check", "tsc"],
            _ => &["build"],
        };
        let script = candidates
            .iter()
            .find(|name| manifest["scripts"].get(**name).is_some())
            .ok_or_else(|| anyhow!("run_checks: package.json has no `{}` script", candidates[0]))?;
        let bun = dir.join("bun.lock").is_file() || dir.join("bun.lockb").is_file();
        let mut args = strings(&["run", script]);
        if let Some(filter) = filter {
            if !bun {
                args.push("--".into());
            }
            args.push(filter.to_string());
        }
        return Ok((if bun { "bun" } else { "npm" }.into(), args));
    }

    if dir.join("go.mod").is_file() {
        let mut args = match kind {
            "test" => strings(&["test", "./..."]),
            "lint" => strings(&["vet", "./..."]),
            _ => strings(&["build", "./..."]),
        };
        if let Some(filter) = filter {
            args.extend(["-run".into(), filter.to_string()]);
        }
        return Ok(("go".into(), args));
    }

    let python = ["pyproject.toml", "pytest.ini", "setup.py", "setup.cfg"]
        .iter()
        .any(|name| dir.join(name).is_file());
    if python {
        let mut args = match kind {
            "test" => strings(&["-m", "pytest"]),
            "lint" => strings(&["-m", "ruff", "check", "."]),
            "typecheck" => strings(&["-m", "mypy", "."]),
            _ => bail!("run_checks: Python projects have no build step to run"),
        };
        if let Some(filter) = filter {
            args.extend(["-k".into(), filter.to_string()]);
        }
        return Ok(("python3".into(), args));
    }

    bail!(
        "run_checks: no Cargo.toml, package.json, go.mod or Python project found in {}",
        dir.display()
    )
}

fn drain(mut stream: impl Read + Send + 'static) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stream.read_to_end(&mut bytes);
        bytes
    })
}

/// The end of the output, where a compiler or test runner reports what failed.
fn tail(text: &str) -> String {
    if text.len() <= CHECK_OUTPUT_BYTES {
        return text.to_string();
    }
    let mut start = text.len() - CHECK_OUTPUT_BYTES;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!(
        "... [output cut to its last {CHECK_OUTPUT_BYTES} bytes] ...\n{}",
        &text[start..]
    )
}

fn run_with_timeout(
    dir: &Path,
    program: &str,
    args: &[String],
) -> Result<(Option<i32>, String, bool)> {
    let mut child = Command::new(program)
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("could not start `{program}`; is it installed?"))?;
    let stdout = drain(child.stdout.take().context("no stdout")?);
    let stderr = drain(child.stderr.take().context("no stderr")?);
    let started = Instant::now();
    let (status, timed_out) = loop {
        if let Some(status) = child.try_wait()? {
            break (status.code(), false);
        }
        if started.elapsed() >= CHECK_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            break (None, true);
        }
        thread::sleep(Duration::from_millis(50));
    };
    let mut text = String::from_utf8_lossy(&stdout.join().unwrap_or_default()).into_owned();
    let errors = String::from_utf8_lossy(&stderr.join().unwrap_or_default()).into_owned();
    if !errors.is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&errors);
    }
    Ok((status, text, timed_out))
}

impl Tool for RunChecks {
    fn name(&self) -> &str {
        "run_checks"
    }

    fn description(&self) -> &str {
        "Run the project's own tests, linter, type checker or build, picking the command from the project (Cargo, package.json with bun or npm, Go, Python). Input JSON: {\"path\":\"project directory\",\"kind\":\"test|lint|typecheck|build\",\"filter\":\"optional test name, kind=test only\"}. Reports the command, exit code and the end of the output. Stops after 5 minutes."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let args: ChecksInput = parse("run_checks", input)?;
        let dir = PathBuf::from(repository_path(&args.path)?);
        let (program, arguments) = plan_check(&dir, &args.kind, args.filter.as_deref())?;
        let command = format!("{program} {}", arguments.join(" "));
        let started = Instant::now();
        let (code, output, timed_out) = run_with_timeout(&dir, &program, &arguments)?;
        let seconds = started.elapsed().as_secs_f32();
        let verdict = if timed_out {
            format!("TIMED OUT after {} s", CHECK_TIMEOUT.as_secs())
        } else {
            match code {
                Some(0) => format!("PASSED in {seconds:.1} s"),
                Some(code) => format!("FAILED with exit code {code} in {seconds:.1} s"),
                None => "STOPPED by a signal".into(),
            }
        };
        Ok(format!("$ {command}\n{verdict}\n\n{}", tail(&output)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repository() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for args in [
            &["init", "--quiet"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Test"],
            &["config", "commit.gpgsign", "false"],
        ] {
            assert!(
                Command::new("git")
                    .arg("-C")
                    .arg(dir.path())
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        for args in [&["add", "a.txt"][..], &["commit", "--quiet", "-m", "first"]] {
            assert!(
                Command::new("git")
                    .arg("-C")
                    .arg(dir.path())
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        dir
    }

    fn json(value: serde_json::Value) -> String {
        value.to_string()
    }

    #[test]
    fn commit_needs_something_staged_and_a_message() {
        let dir = repository();
        let path = dir.path();
        let nothing = json(serde_json::json!({"path": path, "message": "x"}));
        assert!(
            GitCommit
                .execute(&nothing)
                .unwrap_err()
                .to_string()
                .contains("nothing is staged")
        );

        fs::write(path.join("a.txt"), "two\n").unwrap();
        Command::new("git")
            .arg("-C")
            .arg(path)
            .args(["add", "a.txt"])
            .status()
            .unwrap();
        let blank = json(serde_json::json!({"path": path, "message": "  "}));
        assert!(GitCommit.execute(&blank).is_err());

        let ok = json(serde_json::json!({"path": path, "message": "second"}));
        let result = GitCommit.execute(&ok).unwrap();
        assert!(result.contains("second"), "{result}");
    }

    #[test]
    fn switch_creates_and_changes_branches_and_rejects_bad_names() {
        let dir = repository();
        let path = dir.path();
        let create = json(serde_json::json!({"path": path, "branch": "feature/x", "create": true}));
        assert!(GitSwitch.execute(&create).unwrap().contains("Created"));
        let back = json(serde_json::json!({"path": path, "branch": "feature/x"}));
        assert!(GitSwitch.execute(&back).unwrap().contains("Switched"));
        for bad in ["--detach", "a..b", "", "has space"] {
            let input = json(serde_json::json!({"path": path, "branch": bad}));
            assert!(GitSwitch.execute(&input).is_err(), "{bad}");
        }
    }

    #[test]
    fn stash_sets_changes_aside_and_brings_them_back() {
        let dir = repository();
        let path = dir.path();
        fs::write(path.join("a.txt"), "changed\n").unwrap();
        let push = json(serde_json::json!({"path": path, "action": "push", "message": "wip"}));
        GitStash.execute(&push).unwrap();
        assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "one\n");
        let list = json(serde_json::json!({"path": path, "action": "list"}));
        assert!(GitStash.execute(&list).unwrap().contains("wip"));
        let pop = json(serde_json::json!({"path": path, "action": "pop"}));
        GitStash.execute(&pop).unwrap();
        assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "changed\n");
        let unknown = json(serde_json::json!({"path": path, "action": "drop"}));
        assert!(GitStash.execute(&unknown).is_err());
    }

    #[test]
    fn move_renames_without_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a.txt"), dir.path().join("sub/b.txt"));
        fs::write(&a, "x").unwrap();
        let input = json(serde_json::json!({"from": a, "to": b}));
        MoveFile.execute(&input).unwrap();
        assert!(!a.exists() && b.is_file());

        fs::write(&a, "y").unwrap();
        let clash = json(serde_json::json!({"from": a, "to": b}));
        assert!(
            MoveFile
                .execute(&clash)
                .unwrap_err()
                .to_string()
                .contains("already exists")
        );
        assert_eq!(fs::read_to_string(&b).unwrap(), "x");
        let missing =
            json(serde_json::json!({"from": dir.path().join("none"), "to": dir.path().join("z")}));
        assert!(MoveFile.execute(&missing).is_err());
    }

    #[test]
    fn delete_removes_one_file_and_never_a_directory() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        fs::write(&file, "x").unwrap();
        let folder = dir.path().join("keep");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("inside"), "x").unwrap();

        let dir_input = json(serde_json::json!({"path": folder}));
        assert!(DeleteFile.execute(&dir_input).is_err());
        assert!(folder.join("inside").exists());

        let input = json(serde_json::json!({"path": file}));
        DeleteFile.execute(&input).unwrap();
        assert!(!file.exists());
        assert!(DeleteFile.execute(&input).is_err());
    }

    #[test]
    fn checks_pick_the_command_from_the_project() {
        let dir = tempfile::tempdir().unwrap();
        assert!(plan_check(dir.path(), "test", None).is_err());

        fs::write(dir.path().join("Cargo.toml"), "[package]\n").unwrap();
        assert_eq!(
            plan_check(dir.path(), "test", Some("parses")).unwrap(),
            ("cargo".into(), vec!["test".into(), "parses".into()])
        );
        assert_eq!(plan_check(dir.path(), "lint", None).unwrap().1[0], "clippy");
        assert!(plan_check(dir.path(), "test", Some("--help")).is_err());
        assert!(plan_check(dir.path(), "lint", Some("x")).is_err());
        assert!(plan_check(dir.path(), "deploy", None).is_err());
    }

    #[test]
    fn checks_use_bun_when_it_has_a_lockfile_and_need_the_script() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("package.json"),
            r#"{"scripts":{"typecheck":"tsc --noEmit","test":"vitest"}}"#,
        )
        .unwrap();
        let npm = plan_check(dir.path(), "typecheck", None).unwrap();
        assert_eq!(npm, ("npm".into(), vec!["run".into(), "typecheck".into()]));
        assert_eq!(
            plan_check(dir.path(), "test", Some("a")).unwrap().1,
            vec!["run", "test", "--", "a"]
        );
        fs::write(dir.path().join("bun.lock"), "").unwrap();
        assert_eq!(plan_check(dir.path(), "typecheck", None).unwrap().0, "bun");
        assert!(
            plan_check(dir.path(), "lint", None)
                .unwrap_err()
                .to_string()
                .contains("no `lint` script")
        );
    }

    #[test]
    fn running_a_check_reports_pass_and_fail_and_the_end_of_the_output() {
        let dir = tempfile::tempdir().unwrap();
        let sh = |script: &str| {
            run_with_timeout(dir.path(), "sh", &["-c".into(), script.into()]).unwrap()
        };
        let (code, output, timed_out) = sh("echo fine");
        assert_eq!((code, output.trim(), timed_out), (Some(0), "fine", false));
        let (code, output, _) = sh("echo bad >&2; exit 3");
        assert_eq!(code, Some(3));
        assert!(output.contains("bad"));
        assert!(tail(&"x".repeat(CHECK_OUTPUT_BYTES + 10)).starts_with("... [output cut"));
    }
}
