# Tauri desktop app

The Tauri shell uses the same React renderer and Rust Core as the Electron desktop app. Its native layer owns window lifecycle, menus, workspace file access, PTY sessions, notifications, Skills storage, gateway diagnostics, and Core process management.

## Development

From `desktop/`:

```sh
npm install
npm run tauri:dev
```

The Tauri dev hook builds the Rust Core release executable first, then starts the Vite renderer. The release profile is intentional: it also provides the exact Core resource path used by the production bundle.

## Build and package

```sh
npm run tauri:build
```

The build hook:

1. Builds `luma-core` with the TUI feature disabled.
2. Builds the Tauri-specific renderer into `dist-tauri/`.
3. Builds the native Tauri application and embeds the Core executable in the app's resource directory.

On macOS, the platform config creates `Luma.app`. Create a drag-to-Applications disk image with:

```sh
npm run tauri:dmg
```

The DMG step verifies the app bundle signature. Local builds without
`APPLE_SIGNING_IDENTITY` are ad-hoc signed so the bundle has a valid resource
seal; this is suitable for local testing, not Gatekeeper distribution.

For the `install.sh` / `install.ps1` bundle, build the app for this machine
with a given Core:

```sh
LUMA_CORE_BINARY=/absolute/path/to/luma-core npm run tauri:package -- --platform darwin --arch arm64
```

It writes `out/Luma-<platform>-<arch>/` (`Luma.app` on macOS, the `Luma` or
`Luma.exe` executable elsewhere), which `scripts/package-bundle.py` turns into
the release tarball. The bundle lists the `tauri-desktop` component, so the
installers check for WebKitGTK 4.1 (Linux) and Microsoft Edge WebView2
(Windows), and `luma-core doctor` reports either one missing.

The Windows config bundles the matching `luma-core.exe` and creates MSI and NSIS installers. Linux uses the base `all` bundle targets (AppImage, DEB and RPM). Build each platform on its native runner; cross-compiling WebView and installer dependencies is not supported by this setup.

## Distribution

Local builds are not Developer ID signed or notarized automatically. Before
distributing a macOS build outside development, configure an Apple Developer ID
signing identity (`APPLE_SIGNING_IDENTITY`) and notarization credentials in the
build environment. Windows release signing is likewise a separate release-pipeline step.

## Moving from the Electron app

On first start the app imports the Electron app's saved interface settings
(the `luma.*` values in its `localStorage`: projects, pinned and renamed chats,
theme). It reads a copy of Electron's store in the shared `Luma` data folder,
never changes it, keeps any value this app already saved, and records an
`electron-settings-imported` marker there once the values are written.

