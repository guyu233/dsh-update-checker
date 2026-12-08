# Architecture

`dsh-update-checker` is a DeepSeek Harness desktop plugin with two halves:

- **Host** (`index.js` plus `lib/`) runs in the desktop process. It reads the update feed, downloads and verifies installers, reads tag lists for alpha/rc discovery, and owns the durable state.
- **Client** (`client.js`) runs in the renderer. It registers two rows under **Settings → General**, two overlay cards, and calls the host over the typert gateway.

The client is a single file loaded by `window.__ModuleLoader__.load`. It cannot import relative modules, so all UI strings, styles, and components stay inside its factory. The host is split into modules because `index.js` is imported by the plugin loader as a normal ESM entry.

## Module graph

The host is nine files under `lib/`, grouped by domain. `index.js` wires them together and owns the only timers.

```
index.js
├── lib/core.js          constants · error shape · time · paths · runtime
├── lib/config.js        proxy · settings · cached state · cached desktop facts
├── lib/versions.js      feed · version comparison · alpha/rc release helpers
├── lib/network.js       Electron session fetch · git
├── lib/installer.js     download · size/digest · Authenticode · detached waiter
├── lib/flows.js         stable update · alpha/rc discovery, download, settle
├── lib/view.js          public snapshot
└── lib/api.js           report · dsh_update_check · dispatch service
```

`core`, `config`, `versions`, `network`, and `view` do not start flows. `flows` calls `installer` and `network`, then `view` to publish; `api` calls `flows` and `view`. There are no cycles.

`lib/typert.host.js` is separate: the typert loader imports it directly with a file URL, so it must stay free of bare-package imports. It only declares the argument and result codecs.

## Runtime cost

The client polls `status` and `alphaStatus`; both are read-only snapshots. The host does not start a check or settle a hand-off from a status call.

- `index.js` schedules the launch checks, one 30-minute interval for cadence and pre-release checks, and one 2-second timeout plus 30-second interval to settle a hand-off. The settle timer always calls `settleAlpha()`, which is cheap when there is no hand-off; this avoids a stalled timer when the installed version catches up before the durable marker is cleared.
- `readSettings()` reads one profile entry and returns cadence, the pre-release switch, installer cleanup, and proxy together. Snapshots use that result instead of three separate profile reads.
- `readState()` and `readDesktop()` cache their result for 30 seconds. A state write refreshes the cache immediately; a desktop fact is immutable for a running shell, so a short cache only removes duplicate reads.
- The client polls every 12 seconds at rest, 30 seconds while the document is hidden, 1 second while a check is running, and 400 ms only during a transfer.

## Update flow

1. `service.status()` is polled by the client. It is a read-only snapshot: one `readSettings()`, then `publish()`. A separate 30-minute interval in `index.js` calls `considerAuto()` and `considerAlphaAuto()`; `status` no longer starts either check. A failed check resets its session flag so the next interval can retry.
2. `considerAuto()` reads the packaged desktop facts. The stable row is applicable only when `process.platform === 'win32'`, a desktop manifest exists (`resources/app.asar/package.json`, or `resources/app.asar/dsh/package.json` for the runtime layout), `resources/app-update.yml` carries an HTTPS feed URL, and the selected channel is `nightly`. The selected channel comes from `%APPDATA%/@deepseek-ai/dsh-desktop/desktop/settings.json` (`updates.channel`), falling back to `dshDesktopUpdateChannel` in the manifest; `develop` is read as `nightly`. Without `app-update.yml` the stable row stays hidden, but the desktop is still identified and Alpha/RC remains available.
3. `doCheck()` builds the channel document URL (`nightly.yml`, `stable.yml`, or `latest.yml`), fetches it with a 20 s deadline, parses it with the dependency-free reader in `lib/versions.js`, and selects the `.exe` entry.
4. `selectRelease()` resolves the relative installer URL and refuses a URL that is not HTTPS or not on the feed host. The version is compared with `isNewerVersion()`; `stagingPercentage` is copied into the snapshot and otherwise ignored.
5. A newer version sets `phase: 'available'` and `prompt: true` unless that version was dismissed. A manual check reopens a dismissed prompt.
6. `service.update({version})` re-reads the feed, refuses a changed version (`busy`), and calls `downloadVerified()`:
   - `downloadFile()` writes to `installer.exe.partial` with `flags: 'wx'`;
   - it enforces the feed size or a 2 GiB ceiling;
   - it computes SHA-512 while streaming and compares it with the feed;
   - it runs `Get-AuthenticodeSignature` through PowerShell and requires `Status: Valid` with `DeepSeek` in the signer subject;
   - it deletes the previous installer and renames the partial file.
7. `armInstaller()` starts a detached PowerShell waiter with the installer path and install directory in its environment. The waiter polls for the `DeepSeek Harness` process, waits 30 minutes at most, then runs the installer with `--updated /S --force-run /D="<installDir>"`. The quoted `/D=` keeps an install path with spaces intact. Its pid is written to `state.json` as the hand-off.
8. `publish()` exposes `handoff: {version, waiting}`. Once the installed version is no longer older than the hand-off version, it clears the marker, optionally deletes `installer.exe`, and the row returns to normal.

The installer path never crosses the wire. The client sees only the version, size, release date, staging percentage, progress counters, and error codes.

## Alpha / RC flow

Alpha/RC uses the identified desktop version, not the stable row's `applicable` flag. A build with no `app-update.yml` can still compare tags, download, and hand off; only the stable/nightly feed row needs that file.

1. `service.alphaCheck()` runs `git ls-remote --tags` against both `https://github.com/deepseek-ai/deepseek-harness.git` and `https://github.com/guyu233/deepseek-harness.git` (30 s deadline, no credential prompt). `lib/versions.js` drops peeled refs, keeps only `-alpha.N` and `-rc.N`, merges duplicates, and sorts by semantic version.
2. `newerPrereleases()` keeps at most eight versions newer than the installed build. For each candidate, `probeInstaller()` sends a HEAD request to the official URL first and the user's GitHub URL second. A 404/403/410 means "not in this channel"; a 200/206 returns `Content-Length`. The first hit wins, so the official channel wins whenever it has the same version.
3. `findOwnInstaller()` reads the release's `expanded_assets` page for the exact asset name and `sha256`, then probes that asset URL. If the page layout changes, it falls back to `deepseek-harness-<version>-win-x64-unsigned.exe`. Only the version is compared; `-unsigned` and other build suffixes are ignored.
4. A newer installer sets `phase: 'available'`, `latest: {version, source, size}`, and `prompt: true` unless the version was dismissed. `source` is `official` or `github`.
5. `service.alphaDownload({version})` re-probes the exact version, again official first, so a stale confirmation cannot download from the wrong channel. `downloadFile()` writes `alpha-installer.exe.partial`, enforces the size and the published digest, then renames it.
   - Official installers run the same `verifySignature()` as stable: `Status: Valid` and a signer subject containing `DeepSeek`.
   - GitHub builds are unsigned. When the page supplied a SHA-256, `downloadFile()` computes SHA-256 and refuses a mismatch. When the page was unreadable, only the size is enforced; the confirmation warns that the build is unsigned.
6. `armInstaller(..., 'alpha')` writes `alpha-install.log` and `state.alpha.handoff` with its own pid, version, source, and log. It starts the same detached waiter as the stable flow, so the two hand-off slots never overwrite each other. The UI then shows `phase: 'armed'` with the quit-from-tray card.
7. `settleAlpha()` runs two seconds after activation and then every 30 seconds from `index.js`; it is no longer tied to a status poll, and the timer does not stop when a visible hand-off disappears before the durable marker is cleared. It:
   - installed version caught up → clear the hand-off, optionally delete `alpha-installer.exe`, and set `phase: 'current'`;
   - installed version still older and the waiter is gone → clear the stale hand-off, delete the failed installer, and return `phase: 'available'` so the version can be downloaded again;
   - waiter still alive → leave the hand-off alone and suppress automatic checks.

No source tree is cloned, no workspace is registered, and no build session is opened on this path.

## Download proxy

`lib/config.js` owns the only accepted shapes: `system` or `custom`, and for custom a `scheme://host:port` address with no credentials. A missing scheme is normalized to `http://`; `http`, `https`, `socks4`, and `socks5` are accepted.

`lib/network.js` creates one in-memory Electron session (`dsh-update-checker-network`) and calls `session.setProxy()` before the first request after a setting change:

- `system` → `{ mode: 'system' }`, so Chromium follows the Windows configuration.
- `custom` → `{ mode: 'fixed_servers', proxyRules: '<normalized address>' }`.

The session is closed with `closeAllConnections()` after a switch, so pooled sockets from the old proxy are not reused. The plugin never touches `session.defaultSession`. When the Electron session is unavailable, a custom proxy fails with code `proxy` instead of falling back to a direct Node connection; `system` mode falls back to Node `fetch`, which cannot apply the Windows proxy. `git ls-remote` receives the custom address as `http.proxy` and `https.proxy`; in system mode `resolveProxy('https://github.com')` is converted to a git address, and a direct or failed resolution leaves git's own configuration alone.

## Endpoints

`client.js` mounts one remote service and calls these methods:

| Endpoint | Purpose |
| --- | --- |
| `status` | Read-only snapshot. Automatic checks are owned by the host timers, not by this call. |
| `check` | Update check; `{manual: true}` reopens a skipped version. |
| `setCadence` | `launch`, `daily`, or `off`. |
| `dismiss` | Stop offering a version. |
| `later` | Close the prompt without dismissing. |
| `ask` | Reopen the confirmation without downloading. |
| `update` | Download, verify, and arm the installer for the confirmed version. |
| `alphaStatus` | Read-only snapshot. The pre-release timer owns the automatic check and settle. |
| `alphaCheck` | Tag and installer check; `{manual: true}` reopens a skipped version. |
| `alphaConfig` | Save the monitoring switch, post-install cleanup choice, and download proxy. |
| `alphaDownload` | Download, verify, and arm the installer for the confirmed version. |
| `alphaAsk` | Reopen the pre-release confirmation without downloading. |
| `alphaLater` | Close the pre-release prompt. |
| `alphaDismiss` | Stop offering a pre-release version. |

Every method returns the same public snapshot shape. Errors are `{ code, detail }` with a code the client translates (`feed`, `parse`, `download`, `hash`, `signature`, `install`, `busy`, `config`, `git`, `proxy`, `alpha`).

## Durable state

`%LOCALAPPDATA%\dsh-update-checker\state.json`:

```json
{
  "lastCheckedAt": "2026-12-08T01:00:00.000Z",
  "dismissedVersion": "0.2.3",
  "handoff": { "version": "0.2.3", "pid": 1234, "at": "…", "log": "…", "source": null },
  "alpha": {
    "lastCheckedAt": null,
    "dismissedVersion": null,
    "latest": { "version": "0.2.3-alpha.4", "source": "github", "size": 330500747 },
    "handoff": { "version": "0.2.3-alpha.4", "pid": 4321, "at": "…", "log": "…", "source": "github" }
  }
}
```

`readState()` treats a missing, unreadable, or malformed file as empty and caches the normalized document for 30 seconds. `writeState()` writes a pid-suffixed temporary file, renames it, and refreshes the cache. The file is small; there is no lock, and the desktop normally has a single process touching it.

The installer, its partial file, and the waiter log live beside `state.json`.

## Invariants

- Staged rollout never hides a build: `stagingPercentage` is reported, not applied.
- Download and install require a click in Settings; the agent tool cannot start either.
- Pre-release downloads require a click too; the agent tool cannot start one.
- The official channel wins when both channels carry the same version. Version comparison ignores build suffixes such as `-unsigned`.
- Official installers require a valid DeepSeek Authenticode signature; unsigned GitHub builds require the published SHA-256 when available and always the expected size.
- The two install hand-offs (`state.handoff` and `state.alpha.handoff`) are separate, so a pre-release install cannot overwrite a stable/nightly one.
- A custom proxy is never bypassed silently: if the dedicated Electron session or the address is unusable, the request fails with code `proxy`.
- The client half stays a single file; moving UI strings to `locale/*.json` would require a client build step.
- `lib/typert.host.js` stays dependency-free; the loader imports it directly.

## Tests

`npm test` runs `node --test` with `test/support/register.mjs`, which redirects the three desktop packages to stubs:

- `test/config.test.js` — combined settings read and the state cache; no duplicate profile or file reads.
- `test/feed.test.js` — feed parsing, channel URLs, URL guards, release selection, version precedence.
- `test/releases.test.js` — tag merging, prerelease filtering, installer-name version parsing, channel URLs, release-page asset/digest parsing.
- `test/installer.test.js` — streaming download, progress, size and digest failures, partial-file cleanup.
- `test/proxy.test.js` — proxy mode validation, address normalization and rejection, nested settings writes.
- `test/support.test.js` — error mapping, time checks, digest comparison, tool report.
- `test/load.test.js` — imports the real `index.js`, checks the export contract, calls `apply()` with a fake context, and exercises `status`, `check`, and a failing `setCadence` write.

The host modules outside `index.js` have no bare imports, so they can be imported by Node directly. Only `index.js` needs the stub hook.
