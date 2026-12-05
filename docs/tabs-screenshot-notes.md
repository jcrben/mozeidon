# Tabs load and screenshot notes

## Current implementation

- `tabs load <window:tab>` asks Firefox to reload only a discarded tab and does not set it active. `--wait` waits for `status: complete`; `--timeout` defaults to `30s` and reports a timeout as an error. Go/add-on unit tests pass, but the Firefox E2E has not reached the load handler, so real Firefox loading behavior is **UNVERIFIED**.
- `tabs screenshot <window:tab> --out <file.png>` calls Firefox `tabs.captureTab(tabId, {format: "png"})`, sends the PNG's base64 bytes over the existing message path, and writes only after Go decodes the PNG. Uniform images and invalid PNGs fail with an error. Firefox's API documentation requires `<all_urls>` for `tabs.captureTab()` ([Mozilla documentation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/captureTab)).
- Active-tab and background-tab screenshot output, including whether Firefox returns a useful image for an inactive tab, is **UNVERIFIED**. The E2E stopped before either screenshot call. No fallback activates the tab.

## Verification recorded so far

- `go test ./...` from `cli`: passed.
- `npm install --prefix /var/home/ben/worktrees/mozeidon-tabs-screenshot/firefox-addon --no-audit --no-fund`: passed.
- `npm run test --prefix /var/home/ben/worktrees/mozeidon-tabs-screenshot/firefox-addon`: passed, 11 tests.
- `npm run build --prefix /var/home/ben/worktrees/mozeidon-tabs-screenshot/firefox-addon`: passed.
- The 4.3 XPI was packaged at `firefox-addon/dist/mozeidon-firefox-4.3.xpi`; its SHA-256 has not yet been recorded.
- E2E command: `MOZEIDON_NATIVE_APP=/home/linuxbrew/.linuxbrew/bin/mozeidon-native-app firefox-addon/e2e/tabs-load-screenshot-e2e.sh`. It downloaded the official Linux tarball resolving to Firefox 161.0.1, ran in a scratch HOME/XDG/profile, and created/discarded inactive fixture tab `1:2`. The CLI content check confirmed the tab was discarded. The next CLI command failed with `No profileId or profileAlias in mozeidon_profiles directory matching with received value : 0e880f6a-ca19-42ad-9e60-cc67bf0ef9f3`, before the `tabs load` add-on handler ran. Root cause is **UNVERIFIED**.

## Next step

Diagnose why the scratch profile record is unavailable after the expected discarded-tab content error, then rerun the full E2E through load, content, and active/background PNG validation. Video capture remains a later follow-up.
