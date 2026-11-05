#!/bin/sh
# Builds the Mac tools the Roblox Agent Gateway app carries in
# Contents/MacOS (package.json build.mac.extraFiles):
#
#   rag-window-recorder   ScreenCaptureKit window recorder (video recordings)
#   rag-mac-control       permissions, window lookups, mouse and keyboard input
#
# They are signed with the app (electron/mac/sign-app.sh signs the whole
# bundle), and the app runs them as its own children, so macOS attributes
# everything they do to "Roblox Agent Gateway".
#
#   sh lib/recorder/build-mac-tools.sh [out dir]     (default bin/mac-tools)
#
# Needs swiftc (Xcode or its command line tools). The release workflow runs
# it before electron-builder; so does npm run install:device on a Mac.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
OUT="${1:-$HERE/../../bin/mac-tools}"
ARCH="${RAG_MAC_ARCH:-$(uname -m)}"
TARGET="$ARCH-apple-macos14.0"
mkdir -p "$OUT"
swiftc -O -swift-version 5 -target "$TARGET" -o "$OUT/rag-window-recorder" "$HERE/mac-window-recorder.swift"
swiftc -O -swift-version 5 -target "$TARGET" -o "$OUT/rag-mac-control" "$HERE/mac-control.swift"
echo "built rag-window-recorder and rag-mac-control ($TARGET) in $OUT"
