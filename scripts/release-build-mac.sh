#!/bin/sh
# Builds the Mac app zip for a release, on a Mac, run by its app for the hub (scripts/release.mjs,
# src/devices/releaseHost.js). The app unpacks the commit the hub sends into this folder's src/ and runs this from there:
#
#   sh scripts/release-build-mac.sh <version> <commit> <cache folder>
#
# Background only: no window, no keyboard or mouse, and `nice` so the person working on the Mac
# keeps a responsive machine. node_modules stays in src/ between builds (npm ci only when
# package-lock.json changed) and the Swift helper is rebuilt only when its source changed, so a
# usual build is electron-builder, a signature and a zip. A Mac with a Developer ID Application identity
# (and a notarization key) signs, notarizes and staples the release (see "Developer ID" below); else it
# stays ad-hoc signed and each Mac re-signs it with its own identity when it installs it
# (app/mac/sign-app.sh), so its privacy permissions last.
#
# Prints RELEASE_SHA256:<hex> and RELEASE_ZIP:<path> on success.
set -eu
V="$1"
SHA="$2"
CACHE="$3"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
# caffeinate -i: the Mac does not idle-sleep mid-build (it ends with this script).
caffeinate -i -w $$ >/dev/null 2>&1 &
NICE="nice -n 10"
mkdir -p "$CACHE/mac-tools" "$CACHE/out"

lock=$(shasum -a 256 package-lock.json | cut -c1-64)
if [ ! -d node_modules ] || [ "$(cat "$CACHE/lock.sha256" 2>/dev/null || true)" != "$lock" ]; then
  echo "[mac] npm ci (package-lock.json changed)"
  rm -f "$CACHE/lock.sha256"
  $NICE npm ci --no-audit --no-fund --loglevel=error
  echo "$lock" > "$CACHE/lock.sha256"
fi
want=$(node -p "require('./node_modules/electron/package.json').version")
have=$(cat node_modules/electron/dist/version 2>/dev/null || true)
if [ "$want" != "$have" ]; then
  echo "[mac] fetching Electron $want"
  npx install-electron || ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npx install-electron
fi

# The permissions/focus-guard tool the app carries in Contents/MacOS, cached by its source.
tools=$(cat app/mac/build-mac-tools.sh app/mac/*.swift | shasum -a 256 | cut -c1-64)
if [ ! -x "$CACHE/mac-tools/$tools/rag-mac-control" ]; then
  echo "[mac] building rag-mac-control"
  rm -rf "$CACHE/mac-tools"/*
  $NICE sh app/mac/build-mac-tools.sh "$CACHE/mac-tools/$tools"
fi
rm -rf bin/mac-tools
mkdir -p bin
cp -R "$CACHE/mac-tools/$tools" bin/mac-tools

# Stock Rojo, pinned and checked (scripts/fetch-rojo.mjs), for Contents/Resources/rojo: a Mac hub or a
# Mac that hosts projects needs no Rojo installed. The zip stays in the cache folder.
rm -rf bin/rojo
node scripts/fetch-rojo.mjs macos-aarch64 bin/rojo "$CACHE/rojo"
# Lune, pinned and checked (scripts/fetch-lune.mjs), for Contents/Resources/lune: publish_place merges with it on a hub.
rm -rf bin/lune
node scripts/fetch-lune.mjs macos-aarch64 bin/lune "$CACHE/lune"

# Developer ID: when this Mac's keychains hold a "Developer ID Application" identity, the app is
# signed with it (hardened runtime) and, with an App Store Connect API key in $CACHE/signing (notary.json
# {"keyId", "issuer"} beside AuthKey_<keyId>.p8, readable by this user only), notarized by Apple and stapled: a download
# opens with no Gatekeeper prompt, and macOS keeps its privacy grants across updates by the team, so the Macs that
# install it leave it as it is (app/macSigning.js). Without one it stays ad-hoc, as before, and each Mac re-signs it.
SIGNING="$CACHE/signing"
DEVID=$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"Developer ID Application: \(.*\)"$/\1/p' | head -1)
NOTARIZE=false
if [ -n "$DEVID" ]; then
  if [ -f "$SIGNING/notary.json" ]; then
    APPLE_API_KEY_ID=$(node -p "require(process.argv[1]).keyId" "$SIGNING/notary.json")
    APPLE_API_ISSUER=$(node -p "require(process.argv[1]).issuer" "$SIGNING/notary.json")
    APPLE_API_KEY="$SIGNING/AuthKey_$APPLE_API_KEY_ID.p8"
    [ -f "$APPLE_API_KEY" ] || { echo "[mac] $SIGNING/notary.json names key $APPLE_API_KEY_ID, but $APPLE_API_KEY is missing" >&2; exit 1; }
    export APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
    NOTARIZE=true
    echo "[mac] signing with Developer ID Application: $DEVID; Apple notarizes it (key $APPLE_API_KEY_ID)"
  else
    echo "[mac] signing with Developer ID Application: $DEVID, NOT notarized: no $SIGNING/notary.json (Gatekeeper will still ask on a downloaded copy)"
  fi
else
  echo "[mac] no Developer ID Application identity on this Mac: ad-hoc signed; each Mac signs it with its own identity"
fi

rm -rf dist
build() {
  set -- --mac dir --arm64 --publish never \
    "-c.extraMetadata.version=$V" "-c.extraMetadata.buildCommit=$SHA" "-c.extraMetadata.buildDirty=false" \
    "-c.electronDist=node_modules/electron/dist"
  # app/mac/entitlements.plist: the hardened runtime's exceptions for the app and every helper: V8 compiles JavaScript
  # at run time (allow-jit, allow-unsigned-executable-memory), and the app loads the bundled Rojo and native Node
  # modules (disable-library-validation). No comments in that file: codesign's parser (AMFIUnserializeXML) refuses them.
  if [ -n "$DEVID" ]; then
    set -- "$@" "-c.mac.identity=$DEVID" -c.mac.hardenedRuntime=true "-c.mac.notarize=$NOTARIZE" \
      -c.mac.entitlements=app/mac/entitlements.plist -c.mac.entitlementsInherit=app/mac/entitlements.plist
  fi
  $NICE npx electron-builder "$@"
}
build || ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ build
APP="dist/mac-arm64/Roblox Agent Gateway.app"
[ -d "$APP" ] || { echo "[mac] electron-builder made no app" >&2; exit 1; }
# The version macOS reports for the app (app.getVersion) must be the release's, or devices would install it again and again.
got=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist")
[ "$got" = "$V" ] || { echo "[mac] the app says it is $got, not $V" >&2; exit 1; }
[ -x "$APP/Contents/Resources/rojo/rojo" ] || { echo "[mac] the app has no bundled Rojo" >&2; exit 1; }
[ -x "$APP/Contents/Resources/lune/lune" ] || { echo "[mac] the app has no bundled Lune" >&2; exit 1; }
if [ -n "$DEVID" ]; then
  codesign --verify --deep --strict "$APP" || { echo "[mac] the Developer ID signature does not verify" >&2; exit 1; }
  if [ "$NOTARIZE" = true ]; then
    xcrun stapler validate "$APP" || { echo "[mac] the app has no notarization ticket stapled" >&2; exit 1; }
    spctl --assess --type execute --verbose=2 "$APP" 2>&1 | sed 's/^/[mac] gatekeeper: /'
  fi
else
  # Ad-hoc, as CI did: a valid bundle on Apple silicon until the Mac that installs it re-signs it.
  codesign --force --deep --sign - "$APP"
fi
ZIP="$CACHE/out/RAG-$V-darwin-arm64.zip"
rm -f "$CACHE/out"/RAG-*-darwin-arm64.zip
$NICE ditto -c -k --keepParent "$APP" "$ZIP"
echo "RELEASE_SHA256:$(shasum -a 256 "$ZIP" | cut -c1-64)"
echo "RELEASE_ZIP:$ZIP"
