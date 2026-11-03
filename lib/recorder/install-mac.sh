#!/bin/sh
# Installs the gateway's capture tools on the Mac into ~/.rag/bin. The gateway
# runs this over ssh with the sources already written beside it ($SRC):
#
#   RAG Screen Recorder.app   the host macOS grants Screen Recording to; built
#                             once and never again unless it is missing, so
#                             the grant survives gateway updates
#   rag-window-recorder       ScreenCaptureKit window recorder, rebuilt when
#                             its source changes
#   ffmpeg, ffprobe           the pinned static build ($SRC/ffmpeg.txt lists
#                             "<platform> <url> <sha256> <file in zip> <name>"),
#                             downloaded and checked when the version changes
#
# Prints GATEWAY_JSON:{...} with what it did.
set -u
SRC="$1"
BIN="$HOME/.rag/bin"
APP="$BIN/RAG Screen Recorder.app"
mkdir -p "$BIN"
built=""
problem=""

if [ ! -x "$APP/Contents/MacOS/rag-capture-host" ]; then
  mkdir -p "$APP/Contents/MacOS"
  cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.robloxagentgateway.screen-recorder</string>
  <key>CFBundleName</key><string>RAG Screen Recorder</string>
  <key>CFBundleDisplayName</key><string>RAG Screen Recorder</string>
  <key>CFBundleExecutable</key><string>rag-capture-host</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSUIElement</key><true/>
  <key>NSScreenCaptureUsageDescription</key><string>Roblox Agent Gateway records Roblox Studio playtest windows for agents.</string>
</dict></plist>
PLIST
  if clang -O2 -o "$APP/Contents/MacOS/rag-capture-host" "$SRC/mac-capture-host.c" 2>"$SRC/clang.log"; then
    codesign --force --sign - --identifier com.robloxagentgateway.screen-recorder "$APP" >/dev/null 2>&1
    built="$built host"
  else
    problem="clang failed: $(tail -3 "$SRC/clang.log" | tr '\n"\\' '   ')"
  fi
fi

want=$(shasum -a 256 "$SRC/mac-window-recorder.swift" | cut -d' ' -f1)
have=$(cat "$BIN/rag-window-recorder.sha256" 2>/dev/null || true)
if [ -z "$problem" ] && { [ ! -x "$BIN/rag-window-recorder" ] || [ "$want" != "$have" ]; }; then
  if swiftc -O -swift-version 5 -o "$BIN/rag-window-recorder.new" "$SRC/mac-window-recorder.swift" 2>"$SRC/swiftc.log"; then
    mv -f "$BIN/rag-window-recorder.new" "$BIN/rag-window-recorder"
    printf '%s' "$want" > "$BIN/rag-window-recorder.sha256"
    built="$built recorder"
  else
    problem="swiftc failed (install Xcode or its command line tools): $(grep -m3 error: "$SRC/swiftc.log" | tr '\n"\\' '   ')"
  fi
fi

# ffmpeg: optional for recording on the Mac (the hub crops and encodes), so a
# failed download is reported, not fatal.
case "$(uname -m)" in arm64) key=darwin-arm64 ;; *) key=darwin-x64 ;; esac
version=$(cat "$SRC/ffmpeg.version")
ffmpeg_state="$version"
if [ "$(cat "$BIN/ffmpeg.version" 2>/dev/null)" != "$version" ] || [ ! -x "$BIN/ffmpeg" ]; then
  T=$(mktemp -d /tmp/rag-ffmpeg.XXXXXX)
  ok=1
  while read -r plat url sha inside name; do
    [ "$plat" = "$key" ] || continue
    rm -rf "$T/x" "$T/a.zip"
    if ! curl -fsSL --max-time 300 -o "$T/a.zip" "$url"; then ok=0; ffmpeg_state="download failed: $url"; break; fi
    got=$(shasum -a 256 "$T/a.zip" | cut -d' ' -f1)
    if [ "$got" != "$sha" ]; then ok=0; ffmpeg_state="SHA-256 mismatch for $url"; break; fi
    if ! unzip -o -q "$T/a.zip" -d "$T/x" || [ ! -f "$T/x/$inside" ]; then ok=0; ffmpeg_state="could not unpack $url"; break; fi
    mv -f "$T/x/$inside" "$BIN/$name.new" && chmod 755 "$BIN/$name.new"
    codesign -v "$BIN/$name.new" >/dev/null 2>&1 || codesign --force --sign - "$BIN/$name.new" >/dev/null 2>&1
    mv -f "$BIN/$name.new" "$BIN/$name"
  done < "$SRC/ffmpeg.txt"
  rm -rf "$T"
  if [ "$ok" = 1 ]; then printf '%s' "$version" > "$BIN/ffmpeg.version"; built="$built ffmpeg"; fi
fi

rm -rf "$SRC"
esc() { printf '%s' "$1" | tr '"\\' "''"; }
if [ -n "$problem" ]; then
  printf 'GATEWAY_JSON:{"error":"%s","ffmpeg":"%s"}\n' "$(esc "$problem")" "$(esc "$ffmpeg_state")"
else
  printf 'GATEWAY_JSON:{"ok":true,"built":"%s","bin":"%s","ffmpeg":"%s"}\n' "$(echo $built)" "$(esc "$BIN")" "$(esc "$ffmpeg_state")"
fi
