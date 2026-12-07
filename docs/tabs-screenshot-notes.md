# Tabs load and screenshot notes

## Behavior

- `tabs load <window:tab>` reloads a discarded tab without activating it. `--wait` waits for `status: complete`; `--timeout` defaults to `30s` and fails loudly if loading does not finish.
- `tabs screenshot <window:tab> --enable --out <file.png>` is an opt-in fallback. It calls `tabs.warmup(tabId)` when available, then `tabs.captureTab(tabId, {format: "png"})`, sends base64 PNG bytes over the existing message path, validates/decodes them in Go, and writes the file. It does not activate the tab. Prefer `tabs images` for asset bytes; see `docs/tabs-images-notes.md` for the warrant, gate, and warmup/capture footprint. `<all_urls>` is required by Firefox's `tabs.captureTab()` API ([Mozilla documentation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/captureTab)).
- On Firefox 161.0.1, background capture returned the requested inactive tab's own rendered page. The E2E fixture used different top-left page colors for the active (`#f5f7fa`) and background (`#162447`) pages; both PNGs decoded, were nonblank, and matched their respective colors at 1366x682. The final `tabs get` check confirmed the background tab remained inactive.
- A discarded tab must be loaded before content or screenshot capture. Video capture remains a follow-up.

## Verification

- `go test ./...` from `cli`: passed.
- `npm install --prefix /var/home/ben/worktrees/mozeidon-tabs-screenshot/firefox-addon --no-audit --no-fund`: passed.
- `npm run test --prefix /var/home/ben/worktrees/mozeidon-tabs-screenshot/firefox-addon`: passed, 11 tests.
- `npm run build --prefix /var/home/ben/worktrees/mozeidon-tabs-screenshot/firefox-addon`: passed and packaged the 4.3 XPI at `firefox-addon/dist/mozeidon-firefox-4.3.xpi`.
- `TMPDIR=/tmp/bx-worker/2026-12-05-mozeidon-screenshot-2 MOZEIDON_NATIVE_APP=/home/linuxbrew/.linuxbrew/bin/mozeidon-native-app /var/home/ben/worktrees/mozeidon-tabs-screenshot/firefox-addon/e2e/tabs-load-screenshot-e2e.sh` from the repository root: passed with isolated HOME/XDG/profile and official Linux Firefox 161.0.1. It created and discarded background tab `1:2`, loaded it (`discarded:false`, `status:complete`, `active:false`), read the fixture text, captured active and background PNGs, checked both PNGs and their distinct fixture colors, and confirmed the background tab stayed inactive.
- E2E profile lookup now runs `profiles get` before each tabs CLI call, selects the newest Firefox registration by `registeredAt`, and retries for up to 15 seconds during reconnect. The original pinned-ID run failed because the record had changed. In the first freshness-wrapper attempt, an immediate `profiles get` after the discarded-tab content error returned no active Firefox record. With the reconnect wait, the next E2E passed; its startup profile ID was `35290217-3d0e-46c1-98c0-dbd6268266e4` and the fresh ID before `tabs load` was `8d29abe2-666e-4fae-9b9e-50f59732f45a`. The color-check rerun also showed startup ID `79b155d5-46b2-464b-b228-bf6535115f23` changing to `35011ea0-5bc8-4e28-9ff5-1bf2bfddf38b` before load. Track host/profile registration churn after a discarded-tab content error as a bug to investigate. `getTabContent` catches the error and sends an error response plus end marker; it does not explicitly close the port.

## Artifact

- 4.3 XPI: `firefox-addon/dist/mozeidon-firefox-4.3.xpi`
- SHA-256: `da5e9f9d51b8033e0b4b5fd52567c572ab75daac4fcd11ca5cd791f01df96845`
