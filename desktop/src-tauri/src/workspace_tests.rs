use super::*;
use std::fs;
use std::os::unix::fs::symlink;
use tempfile::TempDir;

/// A canonical workspace folder beside a canonical outside folder.
fn setup() -> (TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let base = temp.path().canonicalize().unwrap();
    let root = base.join("app");
    let outside = base.join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.txt"), "secret").unwrap();
    (temp, root, outside)
}

#[test]
fn refuses_absolute_and_parent_paths() {
    let (_temp, root, outside) = setup();
    let absolute = outside.join("secret.txt");
    assert_eq!(
        resolve(&root, absolute.to_str().unwrap()).unwrap_err(),
        "Invalid workspace path."
    );
    assert_eq!(
        resolve(&root, "../outside/secret.txt").unwrap_err(),
        "Workspace paths cannot escape the selected folder."
    );
    assert_eq!(
        resolve(&root, "a/../../outside/secret.txt").unwrap_err(),
        "Workspace paths cannot escape the selected folder."
    );
    fs::write(root.join("ok.txt"), "ok").unwrap();
    assert_eq!(
        resolve(&root, "sub/../ok.txt").unwrap(),
        root.join("ok.txt")
    );
}

#[test]
fn refuses_symlinked_file_and_parent_leaving_workspace() {
    let (_temp, root, outside) = setup();
    symlink(outside.join("secret.txt"), root.join("link.txt")).unwrap();
    symlink(&outside, root.join("linked-dir")).unwrap();
    let message = "Workspace symlinks cannot access files outside the selected folder.";
    assert_eq!(resolve(&root, "link.txt").unwrap_err(), message);
    assert_eq!(
        resolve(&root, "linked-dir/secret.txt").unwrap_err(),
        message
    );
    assert_eq!(read_file(&root, "link.txt").unwrap_err(), message);
}

#[test]
fn refuses_sibling_sharing_the_prefix() {
    let (_temp, root, _outside) = setup();
    let sibling = root.with_file_name("app-evil");
    fs::create_dir_all(&sibling).unwrap();
    fs::write(sibling.join("x.txt"), "evil").unwrap();
    assert_eq!(
        resolve(&root, "../app-evil/x.txt").unwrap_err(),
        "Workspace paths cannot escape the selected folder."
    );
    symlink(sibling.join("x.txt"), root.join("evil.txt")).unwrap();
    assert_eq!(
        resolve(&root, "evil.txt").unwrap_err(),
        "Workspace symlinks cannot access files outside the selected folder."
    );
}

#[test]
fn write_requires_an_existing_file() {
    let (_temp, root, outside) = setup();
    assert!(write_file(&root, "new.txt", "x").is_err());
    assert!(!root.join("new.txt").exists());
    fs::create_dir_all(root.join("folder")).unwrap();
    assert_eq!(
        write_file(&root, "folder", "x").unwrap_err(),
        "The selected path is not a file."
    );
    fs::write(root.join("a.txt"), "old").unwrap();
    write_file(&root, "a.txt", "new").unwrap();
    assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "new");

    symlink(outside.join("secret.txt"), root.join("link.txt")).unwrap();
    assert!(write_file(&root, "link.txt", "changed").is_err());
    assert_eq!(
        fs::read_to_string(outside.join("secret.txt")).unwrap(),
        "secret"
    );
}

#[test]
fn read_refuses_over_2_mib_and_binary() {
    let (_temp, root, _outside) = setup();
    fs::write(root.join("big.txt"), vec![b'a'; 2 * 1024 * 1024 + 1]).unwrap();
    fs::write(root.join("bin.dat"), b"ab\0cd").unwrap();
    fs::write(root.join("ok.txt"), "héllo").unwrap();
    fs::create_dir_all(root.join("folder")).unwrap();
    assert_eq!(
        read_file(&root, "big.txt").unwrap_err(),
        "Only files up to 2 MiB can be opened in the editor."
    );
    assert_eq!(
        read_file(&root, "folder").unwrap_err(),
        "Only files up to 2 MiB can be opened in the editor."
    );
    assert_eq!(
        read_file(&root, "bin.dat").unwrap_err(),
        "Binary files cannot be opened in the text editor."
    );
    assert_eq!(read_file(&root, "ok.txt").unwrap(), "héllo");
}

fn names(nodes: &[Node]) -> Vec<&str> {
    nodes.iter().map(Node::name).collect()
}

#[test]
fn tree_skips_ignored_hidden_and_symlinks() {
    let (_temp, root, outside) = setup();
    for folder in [
        ".git",
        "node_modules",
        "target",
        ".next",
        "dist",
        "build",
        ".venv",
        ".cache",
        ".github",
        ".agents",
        ".vscode",
        ".husky",
        ".devcontainer",
        "src",
    ] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    for file in [".DS_Store", ".env", "b.txt", "A.txt", "src/main.rs"] {
        fs::write(root.join(file), "x").unwrap();
    }
    symlink(&outside, root.join("linked")).unwrap();
    symlink(outside.join("secret.txt"), root.join("linked.txt")).unwrap();

    let nodes = tree(&root).unwrap();
    assert_eq!(
        names(&nodes),
        [
            ".agents",
            ".devcontainer",
            ".github",
            ".husky",
            ".vscode",
            "src",
            ".env",
            "A.txt",
            "b.txt"
        ]
    );
    let Node::Folder { path, children, .. } = &nodes[5] else {
        panic!("src should be a folder");
    };
    assert_eq!(path, "src");
    assert_eq!(names(children), ["main.rs"]);
    assert_eq!(children[0].path(), "src/main.rs");
}

#[test]
fn tree_stops_at_depth_8_and_2000_entries() {
    let (_temp, root, _outside) = setup();
    let mut deep = root.clone();
    for level in 0..11 {
        deep = deep.join(format!("d{level}"));
    }
    fs::create_dir_all(&deep).unwrap();
    let wide = root.join("wide");
    fs::create_dir_all(&wide).unwrap();
    for index in 0..2005 {
        fs::write(wide.join(format!("f{index:04}.txt")), "").unwrap();
    }

    let nodes = tree(&root).unwrap();
    let mut depth = 0;
    let mut level = &nodes;
    while let Some(Node::Folder { children, .. }) =
        level.iter().find(|node| node.name().starts_with('d'))
    {
        depth += 1;
        level = children;
    }
    // Folders at depths 0 through 8 are listed; the one at depth 8 is empty.
    assert_eq!(depth, 9);
    let Some(Node::Folder { children, .. }) = nodes.iter().find(|node| node.name() == "wide")
    else {
        panic!("wide should be listed");
    };
    assert_eq!(children.len(), 2000);
}

#[test]
fn attachments_enforce_limits() {
    let (_temp, root, outside) = setup();
    let file = |dir: &Path, name: &str, bytes: &[u8]| {
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        path
    };
    let small: Vec<PathBuf> = (0..9)
        .map(|i| file(&root, &format!("s{i}.txt"), b"x"))
        .collect();
    assert_eq!(
        read_attachments(&root, &small).unwrap_err(),
        "Attach at most 8 files at a time."
    );
    let big = file(&root, "big.txt", &vec![b'a'; 1024 * 1024 + 1]);
    assert_eq!(
        read_attachments(&root, &[big]).unwrap_err(),
        "Each attached file must be 1 MiB or smaller."
    );
    let megs: Vec<PathBuf> = (0..5)
        .map(|i| file(&root, &format!("m{i}.txt"), &vec![b'a'; 1024 * 1024]))
        .collect();
    assert_eq!(
        read_attachments(&root, &megs).unwrap_err(),
        "The total attachment size cannot exceed 4 MiB."
    );
    let binary = file(&root, "bin.dat", b"a\0b");
    assert_eq!(
        read_attachments(&root, &[binary]).unwrap_err(),
        "bin.dat is binary and cannot be attached as text."
    );
    let invalid = file(&root, "latin1.txt", &[0x66, 0xe9, 0x65]);
    assert_eq!(
        read_attachments(&root, &[invalid]).unwrap_err(),
        "latin1.txt is not valid UTF-8 text."
    );
    assert_eq!(
        read_attachments(&root, std::slice::from_ref(&root)).unwrap_err(),
        "Only files can be attached."
    );

    fs::create_dir_all(root.join("docs")).unwrap();
    let inside = file(&root, "docs/note.md", b"inside");
    let attached = read_attachments(&root, &[inside, outside.join("secret.txt")]).unwrap();
    assert_eq!(
        attached[0].name,
        Path::new("docs").join("note.md").to_string_lossy()
    );
    assert_eq!(attached[0].content, "inside");
    assert_eq!(attached[1].name, "secret.txt");
}

#[test]
fn startup_workspace_order() {
    let (_temp, root, outside) = setup();
    let desktop = outside.join("desktop-settings");
    fs::create_dir_all(&desktop).unwrap();
    let saved = outside.join("saved");
    fs::create_dir_all(&saved).unwrap();
    let home = outside.join("home");
    fs::create_dir_all(&home).unwrap();
    let start = |env: Option<&Path>, packaged: bool, cwd: &Path| {
        startup_workspace(&Startup {
            env: env.map(Path::to_path_buf),
            desktop_dir: desktop.clone(),
            packaged,
            installed: home.clone(),
            cwd: cwd.to_path_buf(),
        })
    };

    // Nothing saved: packaged apps use the installer's choice, development the launch folder.
    assert_eq!(start(None, true, &root), home);
    assert_eq!(start(None, false, &root), root);

    // Launched from desktop/ inside the repository: use the repository.
    let repo = outside.join("repo");
    fs::create_dir_all(repo.join("desktop")).unwrap();
    fs::write(repo.join("Cargo.toml"), "").unwrap();
    assert_eq!(start(None, false, &repo.join("desktop")), repo);
    // `tauri dev` runs the app from desktop/src-tauri.
    fs::create_dir_all(repo.join("desktop/src-tauri")).unwrap();
    assert_eq!(start(None, false, &repo.join("desktop/src-tauri")), repo);

    // A saved workspace wins over both; LUMA_WORKSPACE wins over it.
    fs::write(
        desktop.join("workspace.json"),
        format!("{{\"path\":{:?}}}", saved.to_str().unwrap()),
    )
    .unwrap();
    assert_eq!(start(None, true, &root), saved);
    assert_eq!(start(None, false, &root), saved);
    assert_eq!(start(Some(&root), true, &outside), root);

    // A saved workspace that no longer exists falls back.
    fs::remove_dir_all(&saved).unwrap();
    assert_eq!(start(None, true, &root), home);
}
