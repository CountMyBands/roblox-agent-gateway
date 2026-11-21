#!/bin/sh
# Builds the Mac tool the Roblox Agent Gateway app carries in
# Contents/MacOS (package.json build.mac.extraFiles):
#
#   rag-mac-control       permissions, window lookups, the focus guard
#
# It is signed with the app (electron/mac/sign-app.sh signs the whole
# bundle), and the app runs it as its own child, so macOS attributes
# everything it does to "Roblox Agent Gateway".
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
swiftc -O -swift-version 5 -target "$TARGET" -o "$OUT/rag-mac-control" "$HERE/mac-control.swift"
echo "built rag-mac-control ($TARGET) in $OUT"
