# Architecture

`dsh-update-checker` is a DeepSeek Harness desktop plugin with two halves:

- **Host** (`index.js` plus `lib/`) runs in the desktop process. It reads the update feed, downloads and verifies installers, runs git for alpha sources, and owns the durable state.
- **Client** (`client.js`) runs in the renderer. It registers two rows under **Settings → General**, two overlay cards, and calls the host over the typert gateway.

The client is a single file loaded by `window.__ModuleLoader__.load`. It cannot import relative modules, so all UI strings, styles, and components stay inside its factory. The host is split into modules because `index.js` is imported by the plugin loader as a normal ESM entry.

## Module graph

```
index.js
├── lib/service.js        dispatch endpoints
│   ├── lib/view.js       public snapshot
│   │   ├── lib/desktop.js
│   │   ├── lib/state.js
│   │   ├── lib/settings.js
│   │   ├── lib/alpha.js  build prompt
│   │   └── lib/time.js
│   ├── lib/update.js     update flow
│   │   ├── lib/installer.js
│   │   │   ├── lib/http.js
│   │   │   └── lib/feed.js
│   │   └── lib/settings.js
│   ├── lib/alpha-run.js  alpha flow
│   │   ├── lib/git.js
│   │   └── lib/alpha.js
│   └── lib/settings.js
├── lib/tool.js           dsh_update_check
├── lib/update.js         automatic update check
└── lib/alpha-run.js      automatic alpha check, settle
```

Every module below `view` is a leaf or depends only on leaves. There are no cycles: `view` reads state and settings but never starts a flow; `update` and `alpha-run` call `view` to publish, never the other way around.

`lib/typert.host.js` is separate: the typert loader imports it directly with a file URL, so it must stay free of bare-package imports. It only declares the argument and result codecs.

## Update flow

1. `service.status()` is polled by the client (`5 s`, or `400 ms` during a transfer). It calls `considerAuto()`, `considerAlphaAuto()`, `settleAlpha()`, then `publish()`.
2. `considerAuto()` reads the packaged desktop facts. The row is applicable only when `process.platform === 'win32'`, `resources/app.asar/package.json` exists, `resources/app-update.yml` carries an HTTPS feed URL, and the selected channel is `nightly`. The selected channel comes from `%APPDATA%/@deepseek-ai/dsh-desktop/desktop/settings.json` (`updates.channel`), falling back to `dshDesktopUpdateChannel` in the manifest.
3. `doCheck()` builds the channel document URL (`nightly.yml`, `stable.yml`, or `latest.yml`), fetches it with a 20 s deadline, parses it with the dependency-free reader in `lib/feed.js`, and selects the `.exe` entry.
4. `selectRelease()` resolves the relative installer URL and refuses a URL that is not HTTPS or not on the feed host. The version is compared with `isNewerVersion()`; `stagingPercentage` is copied into the snapshot and otherwise ignored.
5. A newer version sets `phase: 'available'` and `prompt: true` unless that version was dismissed. A manual check reopens a dismissed prompt.
6. `service.update({version})` re-reads the feed, refuses a changed version (`busy`), and calls `downloadVerified()`:
   - write to `installer.exe.partial` with `flags: 'wx'`;
   - enforce the feed size or a 2 GiB ceiling;
   - compute SHA-512 while streaming and compare it with the feed;
   - run `Get-AuthenticodeSignature` through PowerShell and require `Status: Valid` with `DeepSeek` in the signer subject;
   - delete the previous installer and rename the partial file.
7. `armInstaller()` starts a detached PowerShell waiter with the installer path and install directory in its environment. The waiter polls for the `DeepSeek Harness` process, waits 30 minutes at most, then runs the installer with `--updated /S --force-run /D=<installDir>`. Its pid is written to `state.json` as the hand-off.
8. `publish()` exposes `handoff: {version, waiting}`. Once the installed version is no longer older than the hand-off version, it clears the marker, optionally deletes `installer.exe`, and the row returns to normal.

The installer path never crosses the wire. The client sees only the version, size, release date, staging percentage, progress counters, and error codes.

## Alpha flow

1. `service.alphaCheck()` runs `git ls-remote --tags` against `https://github.com/deepseek-ai/deepseek-harness.git` (30 s deadline, no credential prompt), parses the refs, drops peeled `^{}` entries, and selects the highest `-alpha.N` version with semantic-version precedence.
2. A newer alpha sets `phase: 'available'` and `prompt: true` when monitoring is enabled and the version was not dismissed.
3. `service.alphaStart({version})` validates that the confirmation is still current, that the configured path passes `checkSourcePath()` (absolute, not a drive root, outside the install directory and the plugin data directory), and that git is available.
4. `syncAlphaSource()` handles three directory states: missing or empty → `git clone`; non-empty → `rev-parse --show-toplevel` must equal the configured directory, `remote get-url origin` must name the upstream repository, then `git fetch --tags --prune`. It checks out the exact tag detached, verifies `HEAD` equals the tag commit, and updates submodules when `.gitmodules` exists.
5. `workspaceRegistry.create(path, "deepseek-harness <version>")` registers the folder as a workspace. `buildBuildPrompt()` produces the prompt; `state.json` records both the hand-off (`workspaceId`, `at`) and the source (`version`, `tag`, `path`, `at`).
6. The client sees `phase: 'ready'` with `workspaceId` and `promptText`, calls `uiWorkspace.connectWorkspace()` (up to four attempts), then `uiWorkspace.startSession(workspaceId, { prompt, whenDraftExists: 'replace' })`, and finally `alphaConsume()` so polling stops offering the prompt.
7. `settleAlpha()` runs two seconds after activation and on every status call. When the installed version equals the recorded version, it clears the hand-off. If `deleteSource` is set, it purges the checkout first: `checkSourcePath`, confirm the work tree and remote through git, `git clean -xdf`, `git reset --hard`, then delete the directory. Any mismatch is refused and reported as a `cleanup` error.

The plugin never runs a build. Toolchain setup, packaging, signing, and installing the resulting installer belong to the session, following the repository's own documentation.

## Endpoints

`client.js` mounts one remote service and calls these methods:

| Endpoint | Purpose |
| --- | --- |
| `status` | Snapshot; may start the automatic update and alpha checks and settle a finished hand-off. |
| `check` | Update check; `{manual: true}` reopens a skipped version. |
| `setCadence` | `launch`, `daily`, or `off`. |
| `dismiss` | Stop offering a version. |
| `later` | Close the prompt without dismissing. |
| `ask` | Reopen the confirmation without downloading. |
| `update` | Download, verify, and arm the installer for the confirmed version. |
| `alphaStatus` | Snapshot; may start the automatic alpha check and settle cleanup. |
| `alphaCheck` | Tag check; `{manual: true}` reopens a skipped version. |
| `alphaConfig` | Save the switch, source path, retention, and toolchain hints. |
| `alphaStart` | Clone/fetch the tag, register the workspace, prepare the prompt. |
| `alphaAsk` | Reopen the alpha confirmation. |
| `alphaLater` | Close the alpha prompt. |
| `alphaDismiss` | Stop offering an alpha version. |
| `alphaConsume` | Confirm the client placed the prompt in a session. |

Every method returns the same public snapshot shape. Errors are `{ code, detail }` with a code the client translates (`feed`, `parse`, `download`, `hash`, `signature`, `install`, `busy`, `config`, `git`, `path`, `clone`, `sync`, `cleanup`, `alpha`).

## Durable state

`%LOCALAPPDATA%\dsh-update-checker\state.json`:

```json
{
  "lastCheckedAt": "2026-12-08T01:00:00.000Z",
  "dismissedVersion": "0.2.3",
  "handoff": { "version": "0.2.3", "pid": 1234, "at": "…", "log": "…" },
  "alpha": {
    "lastCheckedAt": null,
    "dismissedVersion": null,
    "latest": { "version": "0.2.3-alpha.2", "tag": "dsh-v0.2.3-alpha.2" },
    "handoff": { "version": "…", "tag": "…", "path": "…", "workspaceId": "…", "at": "…" },
    "source": { "version": "…", "tag": "…", "path": "…", "at": "…" }
  }
}
```

`readState()` treats a missing, unreadable, or malformed file as empty. `writeState()` writes a pid-suffixed temporary file and renames it. The file is small; there is no lock, and the desktop normally has a single process touching it.

The installer, its partial file, and the waiter log live beside `state.json`.

## Invariants

- Staged rollout never hides a build: `stagingPercentage` is reported, not applied.
- Download and install require a click in Settings; the agent tool cannot start either.
- Alpha builds require a click too; the agent tool cannot start a clone.
- A source directory is only touched after `checkSourcePath()` and, for cleanup or reuse, after git confirms the work tree and the upstream remote.
- The client half stays a single file; moving UI strings to `locale/*.json` would require a client build step.
- `lib/typert.host.js` stays dependency-free; the loader imports it directly.

## Tests

`npm test` runs `node --test` with `test/support/register.mjs`, which redirects the three desktop packages to stubs:

- `test/feed.test.js` — feed parsing, channel URLs, URL guards, release selection, version precedence.
- `test/alpha.test.js` — tag parsing and selection, repository matching, source-path guards, prompt shaping.
- `test/support.test.js` — error mapping, time checks, digest comparison, tool report.
- `test/load.test.js` — imports the real `index.js`, checks the export contract, calls `apply()` with a fake context, and exercises `status`, `check`, and a failing `setCadence` write.

The host modules outside `index.js` have no bare imports, so they can be imported by Node directly. Only `index.js` needs the stub hook.
