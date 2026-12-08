#!/bin/sh
set -eu

APP="src-tauri/target/release/bundle/macos/Luma.app"
if [ ! -d "$APP" ]; then
  echo "Build the Tauri app first with npm run tauri:build." >&2
  exit 1
fi

# Tauri's default local build can leave only the Mach-O linker signature in
# place. Seal the complete app bundle for local use; preserve a configured
# Developer ID signature so the release can still be notarized.
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
  codesign --verify --deep --strict "$APP"
else
  codesign --force --deep --sign - "$APP"
  codesign --verify --deep --strict "$APP"
fi

VERSION="$(node -p "require('./package.json').version")"
ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then ARCH="aarch64"; fi
OUTPUT="src-tauri/target/release/bundle/dmg/Luma_${VERSION}_${ARCH}.dmg"
STAGING="$(mktemp -d)"
trap 'rm -rf "$STAGING"' EXIT

cp -R "$APP" "$STAGING/Luma.app"
ln -s /Applications "$STAGING/Applications"
mkdir -p "$(dirname "$OUTPUT")"
hdiutil create -volname Luma -srcfolder "$STAGING" -ov -format UDZO "$OUTPUT"
echo "Created $OUTPUT"
