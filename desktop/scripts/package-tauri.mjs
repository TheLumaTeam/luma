#!/usr/bin/env node
// Builds the Tauri desktop app for the installer bundle and writes it to
// desktop/out/Luma-<platform>-<arch>/, the layout scripts/package-bundle.py
// reads: Luma.app on macOS, the Luma or Luma.exe executable elsewhere.
//
//   LUMA_CORE_BINARY=/abs/luma-core node scripts/package-tauri.mjs --platform darwin --arch arm64
//
// Exits non-zero when the build fails or its output is incomplete.

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repository = path.resolve(desktop, "..");

function fail(message) {
  console.error(`package-tauri: ${message}`);
  process.exit(1);
}

function option(name, allowed) {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (!allowed.includes(value)) fail(`--${name} must be one of ${allowed.join(", ")}`);
  return value;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32", ...options });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} ${args.join(" ")} exited with ${result.status ?? result.signal}`);
}

const platform = option("platform", ["darwin", "linux", "win32"]);
const arch = option("arch", ["arm64", "x64"]);
if (platform !== process.platform) fail(`build ${platform} on a ${platform} machine; this one is ${process.platform}`);
const hostArch = process.arch === "arm64" ? "arm64" : "x64";
if (arch !== hostArch) fail(`build ${arch} on a ${arch} machine; this one is ${hostArch}`);

const coreName = platform === "win32" ? "luma-core.exe" : "luma-core";
const core = process.env.LUMA_CORE_BINARY;
if (!core || !path.isAbsolute(core)) fail("LUMA_CORE_BINARY must be the absolute path of the Core to bundle");
if (!existsSync(core) || !statSync(core).isFile()) fail(`LUMA_CORE_BINARY is not a file: ${core}`);

// tauri.conf.json bundles the Core from the repository's release directory.
const bundledCore = path.join(repository, "target", "release", coreName);
if (path.resolve(core) !== bundledCore) {
  mkdirSync(path.dirname(bundledCore), { recursive: true });
  copyFileSync(core, bundledCore);
}

// The Core is already built: build only the renderer before the shell.
// A file, because the Windows shell would mangle inline JSON.
const config = path.join(mkdtempSync(path.join(tmpdir(), "luma-tauri-")), "package.json");
writeFileSync(config, JSON.stringify({ build: { beforeBuildCommand: "npm run tauri:renderer:build" } }));
const bundles = platform === "darwin" ? ["--bundles", "app"] : ["--no-bundle"];
run("npx", ["tauri", "build", "--config", config, ...bundles], {
  cwd: desktop,
  env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--max-old-space-size=4096" },
});

const release = path.join(desktop, "src-tauri", "target", "release");
const output = path.join(desktop, "out", `Luma-${platform}-${arch}`);
// A previous package of the same target is replaced, as electron-forge did.
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

if (platform === "darwin") {
  const built = path.join(release, "bundle", "macos", "Luma.app");
  const executable = path.join(built, "Contents", "MacOS", "Luma");
  if (!existsSync(executable)) fail(`the build has no app executable at ${executable}`);
  if (!existsSync(path.join(built, "Contents", "Resources", coreName))) fail("the app does not bundle Luma Core");
  // Seal the whole bundle. A configured Developer ID signature is kept so the
  // release can be notarized; otherwise sign ad hoc for local use.
  if (!process.env.APPLE_SIGNING_IDENTITY) run("codesign", ["--force", "--deep", "--sign", "-", built]);
  run("codesign", ["--verify", "--deep", "--strict", built]);
  // ditto keeps the links inside frameworks, which the signature covers.
  run("ditto", [built, path.join(output, "Luma.app")]);
} else {
  const name = platform === "win32" ? "Luma.exe" : "Luma";
  const executable = path.join(release, name);
  if (!existsSync(executable)) fail(`the build has no executable at ${executable}`);
  cpSync(executable, path.join(output, name));
  // Windows reads resources beside the executable. Installed apps use the
  // installer's Core, but a copy keeps the app usable on its own.
  if (platform === "win32") copyFileSync(bundledCore, path.join(output, coreName));
}

console.log(`Packaged ${output}`);
