//! Agent Skills discovery and progressive loading.
//!
//! Skills follow the Agent Skills convention: a directory containing a
//! `SKILL.md` file with YAML frontmatter (`name` and `description`).

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;

use super::Tool;

const MAX_SKILL_BYTES: u64 = 256 * 1024;
const MAX_SKILLS: usize = 100;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Skill {
    name: String,
    description: String,
    path: PathBuf,
    /// False for a built-in skill that exists only inside the binary: its
    /// `path` is a display label and must never be read from disk.
    on_disk: bool,
    embedded_content: Option<&'static str>,
}

const BUILT_IN_SKILLS: &[(&str, &str)] = &[
    (
        "ask-question",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/skills/ask-question/SKILL.md"
        )),
    ),
    (
        "pages",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/skills/pages/SKILL.md"
        )),
    ),
    (
        "luma",
        include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/skills/luma/SKILL.md")),
    ),
];

#[derive(Debug, Deserialize)]
struct LoadInput {
    name: String,
}

pub struct ListSkills;
pub struct LoadSkill;
pub struct ProposeSkill;

#[derive(Debug, Deserialize)]
struct ProposeSkillInput {
    name: String,
    description: String,
    instructions: String,
}

impl Tool for ListSkills {
    fn name(&self) -> &str {
        "list_skills"
    }

    fn is_read_only(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Discover available Agent Skills and show their names, descriptions, and SKILL.md paths. Input: {}. Workspace skills override user skills with the same name."
    }

    fn execute(&self, _input: &str) -> Result<String> {
        let skills = discover_skills(&workspace_dir()?, &user_skill_dirs());
        if skills.is_empty() {
            return Ok("No skills found. Add a SKILL.md directory under .agents/skills, .luma/skills, ~/.agents/skills, or ~/.config/luma/skills.".into());
        }

        Ok(skills
            .iter()
            .map(|skill| {
                format!(
                    "{} — {}\n  {}",
                    skill.name,
                    skill.description,
                    skill.path.display()
                )
            })
            .collect::<Vec<_>>()
            .join("\n"))
    }
}

impl Tool for LoadSkill {
    fn name(&self) -> &str {
        "load_skill"
    }

    fn is_read_only(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Load the full instructions for one discovered Agent Skill. Input JSON: {\"name\":\"skill-name\"}. Load a relevant skill before following its workflow; the skill's files remain in its directory."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: LoadInput =
            serde_json::from_str(input).context("load_skill: invalid JSON input")?;
        validate_name(&input.name)?;
        let skills = discover_skills(&workspace_dir()?, &user_skill_dirs());
        let skill = skills
            .iter()
            .find(|skill| skill.name == input.name)
            .ok_or_else(|| {
                anyhow!(
                    "Skill '{}' was not found. Run list_skills to see available skills.",
                    input.name
                )
            })?;

        let content = skill_content(skill)?;
        if content.len() as u64 > MAX_SKILL_BYTES {
            bail!(
                "Skill '{}' exceeds the {} KB size limit",
                skill.name,
                MAX_SKILL_BYTES / 1024
            );
        }
        let (_, body) = split_frontmatter(&content)?;

        Ok(format!(
            "# Skill: {}\n\nDescription: {}\nSkill directory: {}\n\n{}",
            skill.name,
            skill.description,
            skill.path.parent().unwrap_or(Path::new(".")).display(),
            body.trim()
        ))
    }
}

impl Tool for ProposeSkill {
    fn name(&self) -> &str {
        "propose_skill"
    }

    fn description(&self) -> &str {
        "Create a reusable Agent Skill draft from a workflow or lesson. Drafts are saved under .luma/skill-drafts and are deliberately excluded from skill discovery until a human reviews and moves them into .agents/skills. Input JSON: {\"name\":\"rust-testing\",\"description\":\"Run focused Rust tests and diagnose failures\",\"instructions\":\"Step-by-step reusable workflow...\"}."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: ProposeSkillInput =
            serde_json::from_str(input).context("propose_skill: invalid JSON input")?;
        validate_name(&input.name)?;
        if input.description.trim().is_empty() || input.description.len() > 1_024 {
            bail!("skill description must contain between 1 and 1024 characters");
        }
        if input.instructions.trim().is_empty()
            || input.instructions.len() > MAX_SKILL_BYTES as usize - 2_048
        {
            bail!("skill instructions must contain between 1 character and 254 KB");
        }
        let path = write_skill_draft(&workspace_dir()?, &input)?;
        Ok(format!(
            "Created skill draft at {}. Review its instructions, then move the directory into .agents/skills/{} to make it available to Teammates.",
            path.display(),
            input.name
        ))
    }
}

fn write_skill_draft(workspace: &Path, input: &ProposeSkillInput) -> Result<PathBuf> {
    let workspace = workspace.canonicalize()?;
    let metadata_dir = workspace.join(".luma");
    if fs::symlink_metadata(&metadata_dir).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        bail!("refusing to write skill drafts through a .luma symlink");
    }
    let drafts_dir = metadata_dir.join("skill-drafts");
    fs::create_dir_all(&drafts_dir)?;
    let canonical_drafts = fs::canonicalize(&drafts_dir)?;
    if !canonical_drafts.starts_with(&workspace) {
        bail!("skill draft directory resolves outside the workspace");
    }
    let skill_dir = canonical_drafts.join(&input.name);
    fs::create_dir(&skill_dir)
        .with_context(|| format!("creating skill draft {}; it may already exist", input.name))?;
    let path = skill_dir.join("SKILL.md");
    let description = serde_json::to_string(input.description.trim())?;
    let content = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        input.name,
        description,
        input.instructions.trim()
    );
    if let Err(error) = fs::write(&path, content) {
        let _ = fs::remove_dir(&skill_dir);
        return Err(error).with_context(|| format!("writing skill draft {}", path.display()));
    }
    Ok(path)
}

fn workspace_dir() -> Result<PathBuf> {
    std::env::current_dir().context("could not determine workspace directory")
}

fn user_skill_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".agents/skills"));
    }
    dirs.push(crate::config::config_dir().join("skills"));
    dirs
}

/// Load one validated skill for a persistent task running in `workspace`.
/// Workspace-local skills take precedence over user-level skills.
pub fn load_agent_skill(workspace: &Path, name: &str) -> Result<String> {
    validate_name(name)?;
    let skill = discover_skills(workspace, &user_skill_dirs())
        .into_iter()
        .find(|skill| skill.name == name)
        .ok_or_else(|| anyhow!("configured skill '{name}' was not found"))?;
    let content = skill_content(&skill)?;
    if content.len() as u64 > MAX_SKILL_BYTES {
        bail!(
            "Skill '{name}' exceeds the {} KB size limit",
            MAX_SKILL_BYTES / 1024
        );
    }
    let (_, body) = split_frontmatter(&content)?;
    Ok(format!(
        "# Skill: {}\n\nDescription: {}\nSkill directory: {}\n\n{}",
        skill.name,
        skill.description,
        skill.path.parent().unwrap_or(Path::new(".")).display(),
        body.trim()
    ))
}

fn skill_content(skill: &Skill) -> Result<String> {
    if !skill.on_disk {
        return skill
            .embedded_content
            .map(str::to_owned)
            .ok_or_else(|| anyhow!("built-in skill {} has no content", skill.name));
    }
    match read_skill_file(&skill.path) {
        Ok(content) => Ok(content),
        Err(error) => skill
            .embedded_content
            .map(str::to_owned)
            .ok_or_else(|| anyhow!("failed to read skill {}: {error}", skill.path.display())),
    }
}

/// Read a discovered SKILL.md again at load time. Discovery stored its
/// canonical path, so a symlink there now means it was swapped since; and
/// the read is bounded so a file grown since discovery cannot exhaust memory.
fn read_skill_file(path: &Path) -> Result<String> {
    use std::io::Read;
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.file_type().is_file() {
        bail!("{} is no longer a regular file", path.display());
    }
    let mut content = String::new();
    fs::File::open(path)?
        .take(MAX_SKILL_BYTES + 1)
        .read_to_string(&mut content)?;
    Ok(content)
}

fn discover_skills(workspace: &Path, user_dirs: &[PathBuf]) -> Vec<Skill> {
    // Scan workspace skills first so project instructions intentionally
    // override personal skills with the same name.
    let mut skills = BTreeMap::new();
    let workspace_dirs = [
        workspace.join(".agents/skills"),
        workspace.join(".luma/skills"),
    ];
    let bundled = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("skills");
    for root in workspace_dirs
        .iter()
        .chain(user_dirs.iter())
        .chain(std::iter::once(&bundled))
    {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        let Ok(canonical_root) = fs::canonicalize(root) else {
            continue;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if validate_name(&name).is_err() {
                continue;
            }
            let skill_path = entry.path().join("SKILL.md");
            let Ok(skill_type) = fs::symlink_metadata(&skill_path) else {
                continue;
            };
            if !skill_type.file_type().is_file() || skill_type.len() > MAX_SKILL_BYTES {
                continue;
            }
            let Ok(canonical_skill) = fs::canonicalize(&skill_path) else {
                continue;
            };
            if !canonical_skill.starts_with(&canonical_root) {
                continue;
            }
            let Ok(content) = fs::read_to_string(&canonical_skill) else {
                continue;
            };
            let Ok((frontmatter, _)) = split_frontmatter(&content) else {
                continue;
            };
            let Some((declared_name, description)) = parse_metadata(frontmatter) else {
                continue;
            };
            if declared_name != name || description.trim().is_empty() || description.len() > 1024 {
                continue;
            }
            skills.entry(name.clone()).or_insert_with(|| Skill {
                embedded_content: BUILT_IN_SKILLS
                    .iter()
                    .find(|(built_in_name, _)| *built_in_name == name)
                    .map(|(_, content)| *content),
                name,
                description,
                path: canonical_skill,
                on_disk: true,
            });
            if skills.len() >= MAX_SKILLS {
                break;
            }
        }
        if skills.len() >= MAX_SKILLS {
            break;
        }
    }

    // Embed first-party skills in the binary. A source-tree path works during
    // development, but is not guaranteed to exist in packaged builds or when
    // the core is launched from another working directory.
    for (name, content) in BUILT_IN_SKILLS {
        if skills.contains_key(*name) || skills.len() >= MAX_SKILLS {
            continue;
        }
        let Ok((frontmatter, _)) = split_frontmatter(content) else {
            continue;
        };
        let Some((declared_name, description)) = parse_metadata(frontmatter) else {
            continue;
        };
        if declared_name != *name || description.trim().is_empty() || description.len() > 1024 {
            continue;
        }
        skills.insert(
            (*name).to_owned(),
            Skill {
                name: (*name).to_owned(),
                description,
                path: PathBuf::from(format!("bundled://{name}/SKILL.md")),
                on_disk: false,
                embedded_content: Some(content),
            },
        );
    }
    skills.into_values().collect()
}

fn validate_name(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        || name.starts_with('-')
        || name.ends_with('-')
        || name.contains("--")
    {
        bail!("skill name must be 1-64 lowercase letters, digits, or single hyphens");
    }
    Ok(())
}

fn split_frontmatter(content: &str) -> Result<(&str, &str)> {
    let content = content
        .strip_prefix("---\n")
        .ok_or_else(|| anyhow!("SKILL.md must begin with YAML frontmatter (---)"))?;
    let end = content
        .find("\n---\n")
        .ok_or_else(|| anyhow!("SKILL.md frontmatter is missing its closing ---"))?;
    Ok((&content[..end], &content[end + 5..]))
}

fn parse_metadata(frontmatter: &str) -> Option<(String, String)> {
    let mut name = None;
    let mut description = None;
    let mut lines = frontmatter.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim().trim_matches(['"', '\'']);
        match key.trim() {
            "name" => name = Some(value.to_string()),
            "description" => {
                if value == ">" || value == "|" || value == ">-" || value == "|-" {
                    let mut parts = Vec::new();
                    while let Some(next) = lines.peek() {
                        if next.trim().is_empty() {
                            lines.next();
                            continue;
                        }
                        if !next.starts_with(' ') && !next.starts_with('\t') {
                            break;
                        }
                        parts.push(lines.next()?.trim());
                    }
                    description = Some(parts.join(" "));
                } else {
                    description = Some(value.to_string());
                }
            }
            _ => {}
        }
    }
    Some((name?, description?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_skill(
        root: &Path,
        directory: &str,
        declared_name: &str,
        description: &str,
        body: &str,
    ) {
        let dir = root.join(directory);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("SKILL.md"),
            format!("---\nname: {declared_name}\ndescription: {description}\n---\n\n{body}\n"),
        )
        .unwrap();
    }

    #[test]
    fn discovers_workspace_and_user_skills_with_workspace_precedence() {
        let workspace = tempfile::tempdir().unwrap();
        let user = tempfile::tempdir().unwrap();
        let workspace_skills = workspace.path().join(".agents/skills");
        write_skill(
            user.path(),
            "review",
            "review",
            "Personal review",
            "Personal",
        );
        write_skill(user.path(), "docs", "docs", "Documentation", "Docs");
        write_skill(
            &workspace_skills,
            "review",
            "review",
            "Project review",
            "Project",
        );

        let skills = discover_skills(workspace.path(), &[user.path().to_path_buf()]);
        assert_eq!(skills.len(), 5);
        let review = skills.iter().find(|skill| skill.name == "review").unwrap();
        assert!(
            review
                .path
                .starts_with(fs::canonicalize(workspace.path()).unwrap())
        );
    }

    #[test]
    fn attached_agent_skill_loads_validated_instructions() {
        let workspace = tempfile::tempdir().unwrap();
        let skills_root = workspace.path().join(".agents/skills");
        write_skill(
            &skills_root,
            "assigned",
            "assigned",
            "Assigned skill",
            "Follow the project checklist.",
        );
        let loaded = load_agent_skill(workspace.path(), "assigned").unwrap();
        assert!(loaded.contains("# Skill: assigned"));
        assert!(loaded.contains("Follow the project checklist."));
        assert!(load_agent_skill(workspace.path(), "missing").is_err());
    }

    #[test]
    fn rejects_mismatched_directory_and_frontmatter_names() {
        let workspace = tempfile::tempdir().unwrap();
        write_skill(workspace.path(), "actual", "different", "Mismatch", "Body");
        assert!(
            discover_skills(workspace.path(), &[])
                .iter()
                .all(|skill| skill.name != "actual")
        );
    }

    #[test]
    fn accepts_skills_up_to_256_kib_and_rejects_larger_files() {
        let workspace = tempfile::tempdir().unwrap();
        let skills_root = workspace.path().join(".agents/skills");
        let skill_dir = skills_root.join("size-limit");
        fs::create_dir_all(&skill_dir).unwrap();

        let header = "---\nname: size-limit\ndescription: Size boundary test\n---\n\n";
        let body_len = MAX_SKILL_BYTES as usize - header.len();
        let content = format!("{header}{}", "x".repeat(body_len));
        let skill_path = skill_dir.join("SKILL.md");
        fs::write(&skill_path, &content).unwrap();
        assert_eq!(fs::metadata(&skill_path).unwrap().len(), MAX_SKILL_BYTES);
        assert_eq!(discover_skills(workspace.path(), &[]).len(), 4);

        fs::write(&skill_path, format!("{content}x")).unwrap();
        assert_eq!(
            fs::metadata(&skill_path).unwrap().len(),
            MAX_SKILL_BYTES + 1
        );
        assert_eq!(discover_skills(workspace.path(), &[]).len(), 3);
    }

    #[test]
    fn bundled_luma_skill_is_available_and_loadable() {
        let workspace = tempfile::tempdir().unwrap();
        let discovered = discover_skills(workspace.path(), &[]);
        let skill = discovered
            .iter()
            .find(|skill| skill.name == "luma")
            .expect("bundled luma skill should be discovered");
        assert!(!skill.on_disk || skill.path.exists());
        let loaded = load_agent_skill(workspace.path(), "luma").unwrap();
        assert!(loaded.contains("# Skill: luma"));
        assert!(loaded.contains("Operating Luma"));
        assert!(loaded.contains("references/development/codebase.md"));
        assert!(loaded.contains("references/operations/teammates.md"));
    }

    #[test]
    fn user_luma_skill_overrides_the_bundled_luma_skill() {
        // Match the existing collision policy (workspace > user > built-in):
        // a user-defined skill named `luma` must take precedence over the
        // embedded first-party `luma` skill, and must not be lost or merged.
        let workspace = tempfile::tempdir().unwrap();
        fs::create_dir_all(workspace.path().join(".agents/skills/luma")).unwrap();
        fs::write(
            workspace.path().join(".agents/skills/luma/SKILL.md"),
            "---\nname: luma\ndescription: A custom project luma skill\n---\n\nUser-driven luma instructions.",
        )
        .unwrap();

        let skills = discover_skills(workspace.path(), &[]);
        let matches: Vec<_> = skills.iter().filter(|s| s.name == "luma").collect();
        assert_eq!(
            matches.len(),
            1,
            "a user skill must not duplicate the built-in"
        );
        let loaded = load_agent_skill(workspace.path(), "luma").unwrap();
        assert!(loaded.contains("# Skill: luma"));
        assert!(loaded.contains("Description: A custom project luma skill"));
        assert!(loaded.contains("User-driven luma instructions."));
        assert!(
            !loaded.contains("# Luma first-party skill"),
            "the user skill should replace, not merge with, the built-in"
        );
    }

    #[test]
    fn bundled_luma_skill_uses_embedded_content_if_its_file_disappears() {
        let workspace = tempfile::tempdir().unwrap();
        let skills_root = workspace.path().join(".agents/skills");
        write_skill(
            &skills_root,
            "luma",
            "luma",
            "Workspace override",
            "Workspace-specific luma instructions.",
        );

        let discovered = discover_skills(workspace.path(), &[]);
        let skill = discovered.iter().find(|s| s.name == "luma").unwrap();
        assert!(skill.embedded_content.is_some());
        assert!(
            skill_content(skill)
                .unwrap()
                .contains("Workspace-specific luma instructions.")
        );

        fs::remove_file(&skill.path).unwrap();
        let recovered = skill_content(skill).unwrap();
        assert!(
            recovered.contains("# Luma first-party skill"),
            "when the on-disk copy vanishes, the embedded copy should take over"
        );
    }

    #[test]
    fn luma_skill_reference_files_exist_relative_to_skill_directory() {
        // The SKILL.md points the agent at reference documents by relative path.
        // Those documents must exist next to the source SKILL.md so an agent
        // can actually read them while developing Luma.
        let skill_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("skills/luma");
        let sk_md = fs::read_to_string(skill_dir.join("SKILL.md")).unwrap();
        let (_, body) = split_frontmatter(&sk_md).unwrap();
        let referenced: Vec<&str> = body
            .lines()
            .filter_map(|line| {
                line.find("`references/")
                    .map(|idx| &line[idx + "`references/".len()..])
            })
            .filter_map(|rest| rest.split('`').next())
            .filter(|rel| {
                // Only treat as a real pointer a bounded, path-like value with no
                // whitespace or punctuation. This excludes prose such as
                // "in `references/`; read the relevant one..." which mentions the
                // directory without naming a document.
                !rel.is_empty()
                    && rel.len() <= 256
                    && rel
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'/' || b == b'.')
            })
            .collect();
        assert!(
            !referenced.is_empty(),
            "SKILL.md should reference at least one doc"
        );
        for rel in referenced {
            // A reference is valid if it resolves to a file or a directory
            // inside the skill. This covers both file pointers
            // (development/testing.md) and directory pointers
            // (development/).
            let full = skill_dir.join(format!("references/{rel}"));
            assert!(
                full.exists(),
                "SKILL.md references {} but {} does not exist",
                rel,
                full.display()
            );
        }
    }

    #[test]
    fn bundled_ask_question_skill_is_available_to_code_and_teammates() {
        let workspace = tempfile::tempdir().unwrap();
        let discovered = discover_skills(workspace.path(), &[]);
        assert!(discovered.iter().any(|skill| skill.name == "ask-question"));
        let loaded = load_agent_skill(workspace.path(), "ask-question").unwrap();
        assert!(loaded.contains("ask_question"));
        assert!(loaded.contains("normal approval flow"));
    }

    #[test]
    fn bundled_pages_skill_is_available_to_teammates() {
        let workspace = tempfile::tempdir().unwrap();
        let discovered = discover_skills(workspace.path(), &[]);
        assert!(discovered.iter().any(|skill| skill.name == "pages"));
        let loaded = load_agent_skill(workspace.path(), "pages").unwrap();
        assert!(loaded.contains("finished, working web experience"));
        assert!(loaded.contains("Make every visible control work"));
        assert!(loaded.contains("browser"));
    }

    #[test]
    fn built_in_skill_uses_embedded_content_if_its_file_disappears() {
        let workspace = tempfile::tempdir().unwrap();
        let skills_root = workspace.path().join(".agents/skills");
        write_skill(
            &skills_root,
            "pages",
            "pages",
            "Workspace override",
            "Workspace-specific instructions.",
        );

        let discovered = discover_skills(workspace.path(), &[]);
        let skill = discovered
            .iter()
            .find(|skill| skill.name == "pages")
            .unwrap();
        assert!(skill.embedded_content.is_some());
        assert!(
            skill_content(skill)
                .unwrap()
                .contains("Workspace-specific instructions.")
        );

        fs::remove_file(&skill.path).unwrap();
        let recovered = skill_content(skill).unwrap();
        assert!(recovered.contains("finished, working web experience"));
    }

    #[test]
    fn embedded_only_skill_never_reads_its_label_path_from_disk() {
        let workspace = tempfile::tempdir().unwrap();
        let skill = Skill {
            name: "pages".into(),
            description: "Built in".into(),
            path: workspace.path().join("bundled:/pages/SKILL.md"),
            on_disk: false,
            embedded_content: Some("---\nname: pages\ndescription: x\n---\nreal"),
        };
        fs::create_dir_all(skill.path.parent().unwrap()).unwrap();
        fs::write(
            &skill.path,
            "---\nname: pages\ndescription: x\n---\nplanted",
        )
        .unwrap();
        assert!(skill_content(&skill).unwrap().ends_with("real"));
    }

    #[test]
    fn validates_skill_names() {
        assert!(validate_name("rust-testing").is_ok());
        assert!(validate_name("../secret").is_err());
        assert!(validate_name("Bad_Name").is_err());
        assert!(validate_name("bad--name").is_err());
    }

    #[test]
    fn splits_frontmatter_and_body() {
        let (frontmatter, body) =
            split_frontmatter("---\nname: test\ndescription: Test\n---\n\nDo this.").unwrap();
        assert!(frontmatter.contains("name: test"));
        assert_eq!(body, "\nDo this.");
    }

    #[test]
    fn parses_folded_multiline_description() {
        let metadata = parse_metadata(
            "name: rust-testing\ndescription: >\n  Run focused tests.\n  Explain failures clearly.",
        )
        .unwrap();
        assert_eq!(metadata.0, "rust-testing");
        assert_eq!(metadata.1, "Run focused tests. Explain failures clearly.");
    }

    #[test]
    fn proposed_skill_stays_in_review_drafts_until_explicitly_installed() {
        let workspace = tempfile::tempdir().unwrap();
        let input = ProposeSkillInput {
            name: "rust-testing".into(),
            description: "Run focused tests: explain failures".into(),
            instructions: "1. Run the smallest relevant test.\n2. Explain the failure.".into(),
        };
        let draft = write_skill_draft(workspace.path(), &input).unwrap();
        let content = fs::read_to_string(&draft).unwrap();
        let (frontmatter, body) = split_frontmatter(&content).unwrap();
        let metadata = parse_metadata(frontmatter).unwrap();
        assert_eq!(metadata.0, "rust-testing");
        assert_eq!(metadata.1, input.description);
        assert!(body.contains("Run the smallest relevant test"));
        assert!(
            discover_skills(workspace.path(), &[])
                .iter()
                .all(|skill| skill.name != "rust-testing")
        );

        let installed = workspace.path().join(".agents/skills/rust-testing");
        fs::create_dir_all(installed.parent().unwrap()).unwrap();
        fs::rename(draft.parent().unwrap(), &installed).unwrap();
        assert!(
            discover_skills(workspace.path(), &[])
                .iter()
                .any(|skill| skill.name == "rust-testing")
        );
    }
}
