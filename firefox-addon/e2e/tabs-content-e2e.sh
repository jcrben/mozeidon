#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$PWD
if [[ ! -f "$REPO_ROOT/firefox-addon/manifest.json" ]]; then
  echo "Run this script from the repository root." >&2
  exit 2
fi

: "${TMPDIR:?Set TMPDIR to a scratch directory}"
: "${HOME:?Set HOME so the live profile-record names can be baselined}"
: "${MOZEIDON_NATIVE_APP:?Set MOZEIDON_NATIVE_APP to the native host built for this branch}"
LIVE_CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
if [[ "$MOZEIDON_NATIVE_APP" != /* || ! -x "$MOZEIDON_NATIVE_APP" ]]; then
  echo "MOZEIDON_NATIVE_APP must be an absolute path to an executable." >&2
  exit 2
fi

for tool in curl go jq npm python3 setsid tar unzip; do
  command -v "$tool" >/dev/null || {
    echo "Required command not found: $tool" >&2
    exit 2
  }
done

SCRATCH_DIR="$TMPDIR/mozeidon-tabs-content-e2e-$$"
mkdir -m 700 "$SCRATCH_DIR"
WEB_EXT_PID=
HTTP_PID=
TEST_SOCKET_PATH=

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$WEB_EXT_PID" ]]; then
    kill -TERM -- "-$WEB_EXT_PID" 2>/dev/null || true
    wait "$WEB_EXT_PID" 2>/dev/null || true
  fi
  if [[ -n "$HTTP_PID" ]]; then
    kill -TERM -- "-$HTTP_PID" 2>/dev/null || true
    wait "$HTTP_PID" 2>/dev/null || true
  fi
  if [[ -n "$TEST_SOCKET_PATH" && -S "$TEST_SOCKET_PATH" ]]; then
    rm -r "$TEST_SOCKET_PATH"
  fi
  rm -r "$SCRATCH_DIR"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

HOME="$SCRATCH_DIR/home"
XDG_CONFIG_HOME="$SCRATCH_DIR/config"
XDG_RUNTIME_DIR="$SCRATCH_DIR/runtime"
TMPDIR="$SCRATCH_DIR"
GOCACHE="$SCRATCH_DIR/go-cache"
export HOME XDG_CONFIG_HOME XDG_RUNTIME_DIR TMPDIR GOCACHE
mkdir -m 700 -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_RUNTIME_DIR"

if [[ -d "$LIVE_CONFIG_HOME/mozeidon_profiles" ]]; then
  find "$LIVE_CONFIG_HOME/mozeidon_profiles" -maxdepth 1 -type f -name '*.json' -printf '%f\n' | sort > "$SCRATCH_DIR/live-profile-record-names-before.txt"
else
  : > "$SCRATCH_DIR/live-profile-record-names-before.txt"
fi
find /tmp -maxdepth 1 -type s -name '*.sock' -printf '%f\n' | sort > "$SCRATCH_DIR/socket-names-before.txt"
printf 'Live profile-record filenames before launch:\n'
cat "$SCRATCH_DIR/live-profile-record-names-before.txt"
printf 'Socket names before launch:\n'
cat "$SCRATCH_DIR/socket-names-before.txt"

HOST_MANIFEST_DIR="$HOME/.mozilla/native-messaging-hosts"
mkdir -m 700 -p "$HOST_MANIFEST_DIR"
jq -n --arg path "$MOZEIDON_NATIVE_APP" '{name:"mozeidon",description:"Scratch native messaging host for tabs-content E2E",path:$path,type:"stdio",allowed_extensions:["mozeidon-addon@egovelox.com"]}' > "$HOST_MANIFEST_DIR/mozeidon.json"
jq -e --arg path "$MOZEIDON_NATIVE_APP" '.name == "mozeidon" and .path == $path and .allowed_extensions == ["mozeidon-addon@egovelox.com"]' "$HOST_MANIFEST_DIR/mozeidon.json" >/dev/null

GOFLAGS=-mod=readonly GOPROXY=off GOSUMDB=off go -C "$REPO_ROOT/cli" build -o "$SCRATCH_DIR/mozeidon" .

FIREFOX_URL='https://download.mozilla.org/?product=firefox-latest&os=linux64&lang=en-US'
printf 'Firefox download URL: %s\n' "$FIREFOX_URL"
curl --fail --location --silent --show-error --output "$SCRATCH_DIR/firefox.tarball" --write-out '%{url_effective}\n' "$FIREFOX_URL" > "$SCRATCH_DIR/firefox-resolved-url.txt"
printf 'Firefox resolved URL: '
cat "$SCRATCH_DIR/firefox-resolved-url.txt"
tar -xJf "$SCRATCH_DIR/firefox.tarball" -C "$SCRATCH_DIR"
FIREFOX_BIN="$SCRATCH_DIR/firefox/firefox"
awk -F= '$1 == "Version" { print $2 }' "$SCRATCH_DIR/firefox/application.ini" > "$SCRATCH_DIR/firefox-version.txt"
read -r FIREFOX_VERSION < "$SCRATCH_DIR/firefox-version.txt"
printf 'Firefox version: %s\n' "$FIREFOX_VERSION"

npm install --prefix "$SCRATCH_DIR/web-ext" --no-audit --no-fund web-ext@10
ADDON_DIR="$SCRATCH_DIR/addon"
mkdir "$ADDON_DIR"
unzip -q "$REPO_ROOT/firefox-addon/dist/mozeidon-firefox-4.1.xpi" -d "$ADDON_DIR"
if jq -e 'has("experiment_apis")' "$ADDON_DIR/manifest.json" >/dev/null; then
  jq 'del(.experiment_apis)' "$ADDON_DIR/manifest.json" > "$ADDON_DIR/manifest.json.tmp"
  mv "$ADDON_DIR/manifest.json.tmp" "$ADDON_DIR/manifest.json"
  printf 'Scratch test manifest: removed the experiment_apis declaration; tabs content does not use procInfo.\n'
fi

PORT=$((40000 + $$ % 20000))
PAGE_URL="http://127.0.0.1:$PORT/tabs-content.html"
setsid python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$REPO_ROOT/firefox-addon/e2e" > "$SCRATCH_DIR/http.log" 2>&1 &
HTTP_PID=$!
for attempt in {1..20}; do
  if curl --fail --silent "$PAGE_URL" >/dev/null; then
    break
  fi
  sleep 1
done
if ! curl --fail --silent "$PAGE_URL" >/dev/null; then
  echo "The loopback fixture server did not start." >&2
  exit 1
fi
setsid "$SCRATCH_DIR/web-ext/node_modules/.bin/web-ext" run \
  --source-dir "$ADDON_DIR" \
  --firefox "$FIREFOX_BIN" \
  --firefox-profile "$SCRATCH_DIR/firefox-profile" \
  --profile-create-if-missing \
  --start-url "$PAGE_URL" \
  --no-reload \
  --no-input \
  --arg=-headless \
  --arg=-no-remote \
  --pref app.update.enabled=false \
  --pref extensions.update.enabled=false \
  --pref browser.shell.checkDefaultBrowser=false \
  --pref datareporting.healthreport.uploadEnabled=false \
  --pref datareporting.policy.dataSubmissionEnabled=false \
  --pref toolkit.telemetry.enabled=false \
  --pref app.normandy.enabled=false \
  --pref browser.safebrowsing.malware.enabled=false \
  --pref browser.safebrowsing.phishing.enabled=false \
  --pref browser.safebrowsing.downloads.enabled=false \
  --pref network.captive-portal-service.enabled=false \
  --pref network.connectivity-service.enabled=false \
  > "$SCRATCH_DIR/web-ext.log" 2>&1 &
WEB_EXT_PID=$!

PROFILE_DIR="$XDG_CONFIG_HOME/mozeidon_profiles"
for attempt in {1..60}; do
  shopt -s nullglob
  profile_records=("$PROFILE_DIR"/*.json)
  shopt -u nullglob
  if [[ ${#profile_records[@]} -eq 1 ]]; then
    break
  fi
  sleep 1
done

if [[ ${#profile_records[@]} -ne 1 ]]; then
  cat "$SCRATCH_DIR/web-ext.log" >&2
  echo "Expected one profile record under the scratch XDG_CONFIG_HOME." >&2
  exit 1
fi

if [[ -d "$LIVE_CONFIG_HOME/mozeidon_profiles" ]]; then
  find "$LIVE_CONFIG_HOME/mozeidon_profiles" -maxdepth 1 -type f -name '*.json' -printf '%f\n' | sort > "$SCRATCH_DIR/live-profile-record-names-after-launch.txt"
else
  : > "$SCRATCH_DIR/live-profile-record-names-after-launch.txt"
fi
if ! cmp -s "$SCRATCH_DIR/live-profile-record-names-before.txt" "$SCRATCH_DIR/live-profile-record-names-after-launch.txt"; then
  echo "Live profile-record filenames changed while the scratch Firefox was starting; stopping before CLI invocation." >&2
  exit 1
fi

jq -r '.profileId' "${profile_records[0]}" > "$SCRATCH_DIR/profile-id.txt"
jq -r '.ipcName' "${profile_records[0]}" > "$SCRATCH_DIR/ipc-name.txt"
read -r PROFILE_ID < "$SCRATCH_DIR/profile-id.txt"
read -r IPC_NAME < "$SCRATCH_DIR/ipc-name.txt"
IPC_SOCKET="/tmp/$IPC_NAME.sock"
if [[ -z "$PROFILE_ID" || -z "$IPC_NAME" || ! -S "$IPC_SOCKET" ]]; then
  echo "Scratch profile record or its IPC socket is missing." >&2
  exit 1
fi
find /tmp -maxdepth 1 -type s -name '*.sock' -printf '%f\n' | sort > "$SCRATCH_DIR/socket-names-after.txt"
comm -13 "$SCRATCH_DIR/socket-names-before.txt" "$SCRATCH_DIR/socket-names-after.txt" > "$SCRATCH_DIR/new-socket-names.txt"
mapfile -t new_socket_names < "$SCRATCH_DIR/new-socket-names.txt"
if [[ ${#new_socket_names[@]} -ne 1 || "${new_socket_names[0]}" != "$IPC_NAME.sock" ]]; then
  printf 'Expected exactly one new socket matching scratch ipcName %s; found:\n' "$IPC_NAME" >&2
  cat "$SCRATCH_DIR/new-socket-names.txt" >&2
  exit 1
fi
TEST_SOCKET_PATH="$IPC_SOCKET"

printf 'Isolation proof: HOME=%s\nXDG_CONFIG_HOME=%s\nprofileId=%s\nipcName=%s\nsocket=%s\n' \
  "$HOME" "$XDG_CONFIG_HOME" "$PROFILE_ID" "$IPC_NAME" "$IPC_SOCKET"
printf 'The CLI will use only this scratch profile via --profile-id.\n'

if ! "$SCRATCH_DIR/mozeidon" --profile-id "$PROFILE_ID" tabs get --with-windows > "$SCRATCH_DIR/tabs.json"; then
  cat "$SCRATCH_DIR/tabs.json" >&2
  cat "$SCRATCH_DIR/web-ext.log" >&2
  echo "The scratch CLI could not query the scratch Firefox instance." >&2
  exit 1
fi
if ! jq -e --arg url "$PAGE_URL" '[.data[] | select(.url == $url)] | length == 1' "$SCRATCH_DIR/tabs.json" >/dev/null; then
  cat "$SCRATCH_DIR/tabs.json" >&2
  cat "$SCRATCH_DIR/web-ext.log" >&2
  echo "The scratch Firefox has not reported the local fixture tab." >&2
  exit 1
fi
jq -r --arg url "$PAGE_URL" '.data[] | select(.url == $url) | "\(.windowId):\(.id)"' "$SCRATCH_DIR/tabs.json" > "$SCRATCH_DIR/window-tab.txt"
read -r WINDOW_TAB < "$SCRATCH_DIR/window-tab.txt"
"$SCRATCH_DIR/mozeidon" --profile-id "$PROFILE_ID" tabs content "$WINDOW_TAB" --format text

if [[ -d "$LIVE_CONFIG_HOME/mozeidon_profiles" ]]; then
  find "$LIVE_CONFIG_HOME/mozeidon_profiles" -maxdepth 1 -type f -name '*.json' -printf '%f\n' | sort > "$SCRATCH_DIR/live-profile-record-names-after-cli.txt"
else
  : > "$SCRATCH_DIR/live-profile-record-names-after-cli.txt"
fi
if ! cmp -s "$SCRATCH_DIR/live-profile-record-names-before.txt" "$SCRATCH_DIR/live-profile-record-names-after-cli.txt"; then
  echo "Live profile-record filenames changed during the scratch CLI calls." >&2
  exit 1
fi
