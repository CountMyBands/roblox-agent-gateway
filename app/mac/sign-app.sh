#!/bin/sh
# Signs the Roblox Agent Gateway app bundle with this Mac's own signing
# identity, so macOS's privacy permissions (Screen & System Audio Recording,
# Accessibility) stay granted across updates.
#
# Releases are only ad-hoc signed, and an ad-hoc app's designated requirement
# is its exact code hash: every update would look like a new app to macOS, and
# the switches in System Settings would stay on but stop working. Signed here,
# the requirement is 'identifier "com.robloxagentgateway.app" and certificate
# leaf = H"<this identity>"', the same for every version.
#
# The identity is a self-signed code-signing certificate made the first time,
# kept in its own keychain in the signing folder (the app's data folder,
# "signing"), with a random password beside it, readable by this user only.
# It is good for nothing but this Mac's own trust in this app.
#
#   sh sign-app.sh <app bundle> <signing folder>
#
# Prints GATEWAY_JSON:{...}. app/macSigning.js runs it at startup (when
# the app is not signed this way yet), and the updater after each swap.
set -u
B="$1"
D="$2"
KC="$D/rag-signing.keychain-db"
PWF="$D/keychain-password"
IDF="$D/identity.sha1"
CN="Roblox Agent Gateway Local Signing"
umask 077
mkdir -p "$D"

esc() { printf '%s' "$1" | tr '"\\\n' "'' "; }
fail() { printf 'GATEWAY_JSON:{"ok":false,"error":"%s"}\n' "$(esc "$1")"; exit 1; }
[ -d "$B/Contents" ] || fail "not an app bundle: $B"
# A release signed with a Developer ID (scripts/release-build-mac.sh) keeps its grants across updates as it is, and
# re-signing it would drop Apple's notarization: it is left alone.
dr=$(codesign -d -r- "$B" 2>&1 | sed -n 's/^designated => //p')
case "$dr" in
  *"anchor apple generic"*"certificate leaf[subject.OU]"*)
    printf 'GATEWAY_JSON:{"ok":true,"developerId":true,"requirement":"%s"}\n' "$(esc "$dr")"; exit 0 ;;
esac

if [ ! -s "$IDF" ] || [ ! -f "$KC" ] || [ ! -s "$PWF" ]; then
  rm -f "$KC" "$IDF"
  openssl rand -hex 24 > "$PWF" || fail "openssl rand failed"
  T=$(mktemp -d "${TMPDIR:-/tmp}/rag-sign.XXXXXX") || fail "mktemp failed"
  cat > "$T/req.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $CN
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/key.pem" -out "$T/cert.pem" -days 7300 -config "$T/req.cnf" >/dev/null 2>&1 || { rm -rf "$T"; fail "openssl could not make the certificate"; }
  openssl pkcs12 -export -inkey "$T/key.pem" -in "$T/cert.pem" -out "$T/id.p12" -passout pass:rag -name "$CN" >/dev/null 2>&1 || { rm -rf "$T"; fail "openssl could not pack the identity"; }
  security create-keychain -p "$(cat "$PWF")" "$KC" >/dev/null 2>&1 || { rm -rf "$T"; fail "security create-keychain failed"; }
  # No auto-lock; the keychain is unlocked again before every use anyway.
  security set-keychain-settings "$KC"
  security unlock-keychain -p "$(cat "$PWF")" "$KC"
  security import "$T/id.p12" -k "$KC" -P rag -T /usr/bin/codesign >/dev/null 2>&1 || { rm -rf "$T"; fail "security import failed"; }
  # Lets codesign use the key without a password dialog.
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$(cat "$PWF")" "$KC" >/dev/null 2>&1 || { rm -rf "$T"; fail "security set-key-partition-list failed"; }
  openssl x509 -in "$T/cert.pem" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g' > "$IDF"
  rm -rf "$T"
fi
H=$(cat "$IDF")

security unlock-keychain -p "$(cat "$PWF")" "$KC" || fail "could not unlock $KC"
# codesign only finds identities in the user's keychain search list, so the
# keychain is on it just while signing; the list is put back as it was.
LIST=$(security list-keychains -d user | sed 's/^[[:space:]]*//' | grep -vF "$KC" | tr '\n' ' ')
eval "set -- $LIST"
security list-keychains -d user -s "$@" "$KC"
codesign --force --deep --keychain "$KC" --sign "$H" "$B" > "$D/codesign.log" 2>&1
rc=$?
eval "set -- $LIST"
security list-keychains -d user -s "$@"
[ "$rc" = 0 ] || fail "codesign failed: $(tail -3 "$D/codesign.log")"
codesign --verify --deep --strict "$B" > "$D/codesign.log" 2>&1 || fail "the signed app does not verify: $(tail -3 "$D/codesign.log")"
req=$(codesign -d -r- "$B" 2>&1 | sed -n 's/^designated => //p')
printf 'GATEWAY_JSON:{"ok":true,"identity":"%s","requirement":"%s"}\n' "$H" "$(esc "$req")"
