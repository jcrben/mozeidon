# Testing the Firefox addon

The addon talks to the native messaging host, so testing it needs a running Firefox with
the addon loaded and the host registered. To avoid polluting your real browser profile —
or leaving stray test profiles behind — test in an **ephemeral profile**.

## Quick approach — `web-ext`

[Mozilla's `web-ext`](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/)
creates and destroys its own temporary profile and loads the addon as a temporary extension:

```bash
cd firefox-addon
npm install && npm run build       # produces the built artifact
web-ext run --source-dir=dist      # temp profile, auto-removed on exit
```

## Manual approach — disposable profile

```bash
TMP=$(mktemp -d)
firefox --no-remote --profile "$TMP"
#   then either: about:debugging → "This Firefox" → Load Temporary Add-on (pick the xpi),
#   or seed the xpi into "$TMP/extensions/" before launch and set
#   extensions.autoDisableScopes=0 so it auto-enables.
rm -rf "$TMP"                       # teardown
```

The native messaging host is registered globally per user
(`~/.mozilla/native-messaging-hosts/<host>.json` on Linux), so a throwaway profile reaches
it with no extra setup.

## Rules of thumb — keep test profiles junk-free

- **Ephemeral** — use a temp profile and delete it; don't create persistent named profiles.
- **Never sign a test profile into Firefox Sync** — it pulls down your real bookmarks/logins
  and entangles your account.
- **Never "Set as default browser"** for a test profile — on Linux this can generate stray
  `.desktop` handler files that linger.

## Hermetic `tabs content` end-to-end test

From the repository root, run `firefox-addon/e2e/tabs-content-e2e.sh` with `TMPDIR` set to
scratch storage and `MOZEIDON_NATIVE_APP` set to an absolute path for a scratch copy of the
installed native messaging host. The native messaging host is separate
from this repository and this feature does not change it. Copy the installed executable to
scratch before running the script; it writes a new manifest under the script's scratch `HOME`,
so it never registers or edits the live manifest. For example:

```bash
MOZEIDON_NATIVE_APP=/scratch/mozeidon-native-app ./firefox-addon/e2e/tabs-content-e2e.sh
```

The script builds the CLI from this checkout, downloads the current official Mozilla Linux
Firefox tarball, installs `web-ext` into scratch, and temporarily loads the contents of the
built `firefox-addon/dist/mozeidon-firefox-4.4.xpi`. Firefox runs headless with a temporary
profile and a scratch `HOME`, `XDG_CONFIG_HOME`, and `XDG_RUNTIME_DIR`. The only page served
is `firefox-addon/e2e/tabs-content.html`, bound to `127.0.0.1`.

The built manifest also declares the Firefox `procInfo` experiment used by the separate
process-map command. Firefox Release rejects unsigned temporary add-ons that declare
`experiment_apis`, so the recipe removes only that declaration from its disposable unpacked
copy of the built XPI. The tabs-content command uses the standard tabs API and does not call
`procInfo`; the add-on code, permissions, and native-messaging ID remain from the built XPI.

Before launch, the script records only the live profile-record filenames and `/tmp/*.sock`
names. Before invoking the CLI, it requires exactly one native-host profile record under the
scratch `XDG_CONFIG_HOME`, reads its `profileId` and `ipcName`, and requires exactly one new
socket whose name matches that `ipcName`. It passes that `profileId` explicitly to both CLI
calls. It also verifies that the live profile-record filenames are unchanged after Firefox
starts and after the CLI calls. This binds the CLI to the scratch Firefox instance even though
the IPC socket itself is in `/tmp`. The script terminates the Firefox and fixture-server
process groups, removes its newly created IPC socket if the host leaves it behind, and removes
its scratch tree on exit.
