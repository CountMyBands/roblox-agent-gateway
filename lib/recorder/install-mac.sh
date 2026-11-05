#!/bin/sh
# Installs what a Mac needs in ~/.rag/bin beside the Roblox Agent Gateway app.
# The gateway runs this over ssh with its inputs already written beside it
# ($SRC). Nothing here touches the screen: recording, screenshots and input
# run inside the app (electron/mac-access.cjs), which carries its own tools.
#
#   ffmpeg, ffprobe   the pinned static build ($SRC/ffmpeg.txt lists
#                     "<platform> <url> <sha256> <file in zip> <name>"),
#                     downloaded and checked when the version changes
#
# It also retires what the gateway used before the app did the recording:
# "RAG Screen Recorder.app" (a separate app holding its own Screen Recording
# grant) and the rag-window-recorder that was built here.
#
# Prints GATEWAY_JSON:{...} with what it did.
set -u
SRC="$1"
BIN="$HOME/.rag/bin"
mkdir -p "$BIN"
built=""

retired=""
for old in "$BIN/RAG Screen Recorder.app" "$BIN/rag-window-recorder" "$BIN/rag-window-recorder.sha256"; do
  if [ -e "$old" ]; then rm -rf "$old" && retired="$retired $(basename "$old")"; fi
done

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
printf 'GATEWAY_JSON:{"ok":true,"built":"%s","retired":"%s","bin":"%s","ffmpeg":"%s"}\n' "$(echo $built)" "$(esc "$(echo $retired)")" "$(esc "$BIN")" "$(esc "$ffmpeg_state")"
