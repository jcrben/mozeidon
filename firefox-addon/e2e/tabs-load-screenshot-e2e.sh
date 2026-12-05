#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$PWD
if [[ ! -f "$REPO_ROOT/firefox-addon/manifest.json" ]]; then
  echo "Run this script from the repository root." >&2
  exit 2
fi

: "${TMPDIR:?Set TMPDIR to an isolated scratch directory}"
: "${MOZEIDON_NATIVE_APP:?Set MOZEIDON_NATIVE_APP to a scratch native host executable}"
if [[ "$TMPDIR" == "/tmp" || "$TMPDIR" == "/tmp/" ]]; then
  echo "TMPDIR must be a dedicated scratch directory, not /tmp itself." >&2
  exit 2
fi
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

SCRATCH_DIR="$TMPDIR/mozeidon-tabs-load-screenshot-e2e-$$"
mkdir -m 700 "$SCRATCH_DIR"
NATIVE_APP="$SCRATCH_DIR/mozeidon-native-app"
cp "$MOZEIDON_NATIVE_APP" "$NATIVE_APP"
E2E_HOME="$SCRATCH_DIR/home"
E2E_CONFIG_HOME="$SCRATCH_DIR/config"
E2E_RUNTIME_DIR="$SCRATCH_DIR/runtime"
mkdir -m 700 -p "$E2E_HOME" "$E2E_CONFIG_HOME" "$E2E_RUNTIME_DIR"
WEB_EXT_PID=
HTTP_PID=
TEST_SOCKET_PATH=

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ "$status" -ne 0 && -f "$SCRATCH_DIR/profile-selections.log" ]]; then
    cat "$SCRATCH_DIR/profile-selections.log" >&2
  fi
  if [[ -n "$WEB_EXT_PID" ]]; then
    kill -TERM -- "-$WEB_EXT_PID" 2>/dev/null || true
    wait "$WEB_EXT_PID" 2>/dev/null || true
  fi
  if [[ -n "$HTTP_PID" ]]; then
    kill -TERM -- "-$HTTP_PID" 2>/dev/null || true
    wait "$HTTP_PID" 2>/dev/null || true
  fi
  if [[ -n "$TEST_SOCKET_PATH" && -S "$TEST_SOCKET_PATH" ]]; then
    rm -f "$TEST_SOCKET_PATH"
  fi
  rm -rf "$SCRATCH_DIR"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

GOFLAGS=-mod=readonly GOPROXY=off GOSUMDB=off GOCACHE="$SCRATCH_DIR/go-cache" go -C "$REPO_ROOT/cli" build -o "$SCRATCH_DIR/mozeidon" .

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
unzip -q "$REPO_ROOT/firefox-addon/dist/mozeidon-firefox-4.3.xpi" -d "$ADDON_DIR"
if jq -e 'has("experiment_apis")' "$ADDON_DIR/manifest.json" >/dev/null; then
  jq 'del(.experiment_apis)' "$ADDON_DIR/manifest.json" > "$ADDON_DIR/manifest.json.tmp"
  mv "$ADDON_DIR/manifest.json.tmp" "$ADDON_DIR/manifest.json"
  printf 'Scratch manifest: removed experiment_apis, unused by tabs load/content/screenshot.\n'
fi
cp "$REPO_ROOT/firefox-addon/e2e/discard-fixture-tab.js" "$ADDON_DIR/e2e-discard-fixture-tab.js"
jq '.background.scripts += ["e2e-discard-fixture-tab.js"]' "$ADDON_DIR/manifest.json" > "$ADDON_DIR/manifest.json.tmp"
mv "$ADDON_DIR/manifest.json.tmp" "$ADDON_DIR/manifest.json"

mkdir -m 700 -p "$E2E_HOME/.mozilla/native-messaging-hosts"
jq -n --arg path "$NATIVE_APP" '{name:"mozeidon",description:"Scratch native messaging host for tabs load/screenshot E2E",path:$path,type:"stdio",allowed_extensions:["mozeidon-addon@egovelox.com"]}' > "$E2E_HOME/.mozilla/native-messaging-hosts/mozeidon.json"
jq -e --arg path "$NATIVE_APP" '.name == "mozeidon" and .path == $path and .allowed_extensions == ["mozeidon-addon@egovelox.com"]' "$E2E_HOME/.mozilla/native-messaging-hosts/mozeidon.json" >/dev/null

PORT=$((40000 + $$ % 20000))
PAGE_URL="http://127.0.0.1:$PORT/tabs-screenshot.html"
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

HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" setsid "$SCRATCH_DIR/web-ext/node_modules/.bin/web-ext" run \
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

PROFILE_DIR="$E2E_CONFIG_HOME/mozeidon_profiles"
for attempt in {1..60}; do
  if [[ -d "$PROFILE_DIR" ]]; then
    find "$PROFILE_DIR" -maxdepth 1 -type f -name '*.json' -print > "$SCRATCH_DIR/profile-records.txt"
  else
    : > "$SCRATCH_DIR/profile-records.txt"
  fi
  wc -l < "$SCRATCH_DIR/profile-records.txt" > "$SCRATCH_DIR/profile-record-count.txt"
  read -r profile_record_count < "$SCRATCH_DIR/profile-record-count.txt"
  if [[ "$profile_record_count" -eq 1 ]]; then
    break
  fi
  sleep 1
done
if [[ "$profile_record_count" -ne 1 ]]; then
  cat "$SCRATCH_DIR/web-ext.log" >&2
  echo "Expected exactly one scratch profile record." >&2
  exit 1
fi

read -r PROFILE_RECORD < "$SCRATCH_DIR/profile-records.txt"
jq -r '.profileId' "$PROFILE_RECORD" > "$SCRATCH_DIR/profile-id.txt"
jq -r '.ipcName' "$PROFILE_RECORD" > "$SCRATCH_DIR/ipc-name.txt"
read -r PROFILE_ID < "$SCRATCH_DIR/profile-id.txt"
read -r IPC_NAME < "$SCRATCH_DIR/ipc-name.txt"
IPC_SOCKET="/tmp/$IPC_NAME.sock"
if [[ -z "$PROFILE_ID" || -z "$IPC_NAME" || ! -S "$IPC_SOCKET" ]]; then
  echo "Scratch profile record or its IPC socket is missing." >&2
  exit 1
fi
TEST_SOCKET_PATH=$IPC_SOCKET
printf 'Isolation proof: HOME=%s\nXDG_CONFIG_HOME=%s\nprofileId=%s\nipcName=%s\nsocket=%s\n' \
  "$E2E_HOME" "$E2E_CONFIG_HOME" "$PROFILE_ID" "$IPC_NAME" "$IPC_SOCKET"

run_cli() {
  local profiles_json="$SCRATCH_DIR/profiles.json"
  local firefox_profiles_json="$SCRATCH_DIR/firefox-profiles.json"
  local selected_profile_id="$SCRATCH_DIR/selected-profile-id.txt"
  local selected_registered_at="$SCRATCH_DIR/selected-registered-at.txt"
  local profile_id
  local registered_at
  local resolved=false

  for attempt in {1..15}; do
    if ! "$SCRATCH_DIR/mozeidon" profiles get > "$profiles_json"; then
      echo "Could not refresh profiles before CLI operation: $*" >&2
      return 1
    fi
    jq -c '[.data[] | select((.browserName // "" | ascii_downcase) == "firefox")] | sort_by(.registeredAt)' "$profiles_json" > "$firefox_profiles_json"
    jq -r '.[] | "available profileId=\(.profileId) registeredAt=\(.registeredAt) pid=\(.pid) ipcName=\(.ipcName)"' "$firefox_profiles_json" >> "$SCRATCH_DIR/profile-selections.log"
    if jq -er 'last | .profileId' "$firefox_profiles_json" > "$selected_profile_id"; then
      jq -er 'last | .registeredAt' "$firefox_profiles_json" > "$selected_registered_at"
      resolved=true
      break
    fi
    printf 'No active Firefox registration on attempt %s for: %s\n' "$attempt" "$*" >> "$SCRATCH_DIR/profile-selections.log"
    cat "$profiles_json" >> "$SCRATCH_DIR/profile-selections.log"
    sleep 1
  done
  if [[ "$resolved" != true ]]; then
    echo "No active Firefox profile was returned by profiles get after 15 seconds before CLI operation: $*" >&2
    return 1
  fi
  read -r profile_id < "$selected_profile_id"
  read -r registered_at < "$selected_registered_at"
  printf 'selected command=%s profileId=%s registeredAt=%s\n' "$*" "$profile_id" "$registered_at" >> "$SCRATCH_DIR/profile-selections.log"
  printf 'CLI profile: command=%s profileId=%s registeredAt=%s\n' "$*" "$profile_id" "$registered_at" >&2
  "$SCRATCH_DIR/mozeidon" --profile-id "$profile_id" "$@"
}

TABS_JSON="$SCRATCH_DIR/tabs.json"
for attempt in {1..60}; do
  if HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs get --with-windows > "$TABS_JSON" 2>/dev/null && jq -e --arg url "$PAGE_URL" '[.data[] | select(.url == $url)] | length == 1' "$TABS_JSON" >/dev/null; then
    break
  fi
  sleep 1
done
if ! jq -e --arg url "$PAGE_URL" '[.data[] | select(.url == $url)] | length == 1' "$TABS_JSON" >/dev/null; then
  cat "$TABS_JSON" >&2
  cat "$SCRATCH_DIR/web-ext.log" >&2
  echo "Firefox did not report the local fixture tab." >&2
  exit 1
fi
jq -r --arg url "$PAGE_URL" '.data[] | select(.url == $url) | "\(.windowId):\(.id)"' "$TABS_JSON" > "$SCRATCH_DIR/active-window-tab.txt"
read -r ACTIVE_WINDOW_TAB < "$SCRATCH_DIR/active-window-tab.txt"
jq -r --arg url "$PAGE_URL" '.data[] | select(.url == $url) | .id' "$TABS_JSON" > "$SCRATCH_DIR/active-tab-id.txt"
read -r ACTIVE_TAB_ID < "$SCRATCH_DIR/active-tab-id.txt"
jq -r --arg url "$PAGE_URL" '.data[] | select(.url | startswith($url + "?background=1")) | "\(.windowId):\(.id)"' "$TABS_JSON" > "$SCRATCH_DIR/background-window-tab.txt"

for attempt in {1..60}; do
  if [[ -s "$SCRATCH_DIR/background-window-tab.txt" ]]; then
    break
  fi
  HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs get --with-windows > "$TABS_JSON" 2>/dev/null || true
  jq -r --arg url "$PAGE_URL" '.data[] | select(.url | startswith($url + "?background=1")) | "\(.windowId):\(.id)"' "$TABS_JSON" > "$SCRATCH_DIR/background-window-tab.txt"
  sleep 1
done
if [[ ! -s "$SCRATCH_DIR/background-window-tab.txt" ]]; then
  cat "$SCRATCH_DIR/web-ext.log" >&2
  echo "The test helper did not create the background fixture tab." >&2
  exit 1
fi
read -r BACKGROUND_WINDOW_TAB < "$SCRATCH_DIR/background-window-tab.txt"

DISCARDED=false
for attempt in {1..60}; do
  if HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs content "$BACKGROUND_WINDOW_TAB" --format text > "$SCRATCH_DIR/discard-check.json" 2>/dev/null; then
    sleep 1
    continue
  fi
  jq -r '.error // ""' "$SCRATCH_DIR/discard-check.json" > "$SCRATCH_DIR/discard-error.txt"
  read -r DISCARD_ERROR < "$SCRATCH_DIR/discard-error.txt"
  if [[ "$DISCARD_ERROR" == *"discarded or unloaded tab"* ]]; then
    DISCARDED=true
    break
  fi
  cat "$SCRATCH_DIR/discard-check.json" >&2
  echo "Background fixture failed before reaching discarded state." >&2
  exit 1
done
if [[ "$DISCARDED" != true ]]; then
  echo "The background fixture was not discarded within 60 seconds." >&2
  exit 1
fi
printf 'Discarded background tab: %s\n' "$BACKGROUND_WINDOW_TAB"

if ! HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs load "$BACKGROUND_WINDOW_TAB" --wait --timeout 30s > "$SCRATCH_DIR/load.json"; then
  cat "$SCRATCH_DIR/load.json" >&2
  cat "$SCRATCH_DIR/web-ext.log" >&2
  exit 1
fi
printf 'Load result: '
cat "$SCRATCH_DIR/load.json"
if ! jq -e '.discarded == false and .status == "complete" and .active == false' "$SCRATCH_DIR/load.json" >/dev/null; then
  echo "Loaded tab was discarded again, incomplete, or activated." >&2
  exit 1
fi
HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs content "$BACKGROUND_WINDOW_TAB" --format text > "$SCRATCH_DIR/content.json"
jq -e '.text | contains("Rendered page content for active and inactive tab captures.")' "$SCRATCH_DIR/content.json" >/dev/null

HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs screenshot "$ACTIVE_WINDOW_TAB" --out "$SCRATCH_DIR/active.png"
HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs screenshot "$BACKGROUND_WINDOW_TAB" --out "$SCRATCH_DIR/background.png"
GOFLAGS=-mod=readonly GOPROXY=off GOSUMDB=off GOCACHE="$SCRATCH_DIR/go-cache" go run "$REPO_ROOT/firefox-addon/e2e/check-png.go" "$SCRATCH_DIR/active.png" f5f7fa
GOFLAGS=-mod=readonly GOPROXY=off GOSUMDB=off GOCACHE="$SCRATCH_DIR/go-cache" go run "$REPO_ROOT/firefox-addon/e2e/check-png.go" "$SCRATCH_DIR/background.png" 162447

HOME="$E2E_HOME" XDG_CONFIG_HOME="$E2E_CONFIG_HOME" XDG_RUNTIME_DIR="$E2E_RUNTIME_DIR" run_cli tabs get --with-windows > "$TABS_JSON"
jq -e --argjson id "$ACTIVE_TAB_ID" '[.data[] | select(.id == $id and .active == true)] | length == 1' "$TABS_JSON" >/dev/null
jq -e --argjson id "${BACKGROUND_WINDOW_TAB##*:}" '[.data[] | select(.id == $id and .active == false)] | length == 1' "$TABS_JSON" >/dev/null
printf 'E2E passed: discarded tab loaded in the background, content read, active/background PNGs decoded and nonblank, and neither tab was activated by capture.\n'
