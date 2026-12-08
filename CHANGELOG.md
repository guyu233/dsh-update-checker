# Changelog

## 0.6.4 — 2026-12-08

### Added

- When a check observes that the installed build exists only as an unofficial GitHub candidate, the plugin records `unofficialCurrent`. If the official channel later catches up with that version or a newer one, `officialCatchUp` is exposed and the settings row plus confirmation card offer the official replacement.
- Official catch-up has its own skip state (`catchUpDismissedVersion`), so dismissing it does not suppress a normal update prompt for the same version.
- A same-version official reinstall is allowed only for this catch-up case. The hand-off records `reinstall`, so the UI stays armed while the waiter runs even though the installed version string has not changed.

### Compatibility

- No endpoint shape change beyond the additive `officialCatchUp` field and the optional `catchUp` flag on `alphaDismiss`.
- The plugin version is `0.6.4`.

## 0.6.3 — 2026-12-08

### Fixed

- Git preflight is no longer fatal. If `git --version` or either `git ls-remote` call fails, version discovery continues through GitHub's tag and release APIs instead of abandoning the whole check.
- Tag discovery retries once without synthetic `-c http.proxy` options in system-proxy mode, so Git's own configured proxy can recover the request. A custom proxy is never bypassed, because that would hide the route the user selected.
- The upstream tag list now has a GitHub tags API fallback, so an unavailable Git process cannot silently reduce the catalog to the user's GitHub releases or an empty list.
- A tag request that fails for both repositories now keeps the underlying error and only throws when every API fallback also returns nothing.

### Compatibility

- No endpoint change. Catalog assembly and `missingCurrent` behavior are unchanged.
- The plugin version is `0.6.3`.

## 0.6.2 — 2026-12-08

### Fixed

- The installed version is always added as a catalog probe candidate. If tag discovery misses the user's GitHub repository, the current build can still be recovered from the official file or its GitHub release. Installed versions are never deduplicated out of the picker.
- GitHub releases now fall back to the REST API (`releases/tags/v<version>`) before the expanded-assets HTML page, and the release list API replaces an empty `git ls-remote` result. The API supplies the asset name, size, URL, and SHA-256 without a separate HEAD request.
- The picker exposes `missingCurrent` and shows an explicit warning when neither source has an installer for the installed version. A partial 15-entry official catalog can no longer look like a complete list with a mysteriously absent installed build.

### Compatibility

- No endpoint change. `alphaSnapshot` adds the read-only `missingCurrent` boolean.
- The plugin version is `0.6.2`.

## 0.6.1 — 2026-12-08

### Fixed

- Both settings rows now register into the **Version & Updates** group (`settings.general.group.updates.item`) instead of the default **Preferences** group. They appear after the built-in **Update channel** and **Current version** rows, which is where the plugin belongs.

### Compatibility

- No host behavior, endpoint, installer, locale, or agent-tool change. `client.js` only changes the settings slot and its documentation.
- The plugin version is `0.6.1`.

### Repository

- Added `.github/workflows/build-release.yml`: on Windows, it runs `npm run check`, `npm test`, builds the tarball, verifies a `v*` tag against `package.json`, uploads the package as a workflow artifact, and publishes a GitHub release with the `.tgz` and its SHA-256 sidecar.
- Main and pull-request runs build and test without publishing; tag runs publish. Re-running a tag uploads assets with `--clobber`.

## 0.6.0 — 2026-12-08

### Added

- **DSH version installers** replaces the newest-only Alpha/RC row. The catalog is built from every version tag in both the official and user repositories, plus any version announced by the official feed, and keeps every entry that has a real installer: formal, rc, alpha, and other builds.
- A version dropdown shows version, kind, source, and an **installed** marker. **Check now**, selecting a version, and installing work with automatic monitoring switched off.
- `alphaSelect` endpoint changes the selected catalog version without downloading.
- Each entry is labelled **official** or **unofficial (GitHub)**. The official bin directory is probed first; a version is downloaded from the user's GitHub releases only when the official path does not exist, and the confirmation card repeats the unofficial label and the unsigned-build warning.
- Installing a version older than the current build is allowed and shows an explicit downgrade warning.
- `resolveInstaller()` re-resolves the exact selected version before download.

### Changed

- `alphaDownload` and `alphaAsk` take a specific catalog version instead of the newest version. `alphaDismiss` defaults to the selected version.
- Public snapshots expose `catalog` and `selected`; installer URLs stay host-only.
- The confirmation card title is **DSH version installers**; the monitoring switch no longer gates manual checks or selection.
- Version discovery no longer caps candidates at eight or filters to versions newer than the installed build. Tags without any installer are omitted.
- At `0.2.3-alpha.4`, the live catalog resolved to 16 installers: 15 official rc/alpha builds plus the GitHub-hosted `0.2.3-alpha.4`. The official channel has no formal release yet, so no formal entry appears at that moment; formal releases are supported through the root and `stable/` paths when they are published.

### Compatibility

- New endpoint: `alphaSelect`. Existing endpoints keep their names but `alphaDownload` and `alphaAsk` now expect a `version` from the catalog.
- The UI keeps the same settings row position. English and Chinese labels cover the new picker; other locale tables fall back to English for the new keys.
- The plugin version is `0.6.0`. No new runtime dependencies.

## 0.5.0 — 2026-12-08

### Changed

- Consolidated the host from 21 `lib/` modules to nine domain modules: `core`, `config`, `versions`, `network`, `installer`, `flows`, `view`, and `api`, plus the build-time `typert.host.js`.
- `status` and `alphaStatus` are now read-only snapshots. Automatic update checks, pre-release checks, and hand-off settlement are owned by the host timers instead of every client poll.
- Settings are read once per snapshot through `readSettings()`; state and desktop facts are cached for 30 seconds, and a state write refreshes its cache immediately.
- The client polls every 12 seconds at rest, 30 seconds while the document is hidden, 1 second during a check, and 400 ms only during a transfer.
- The pre-release switch and a non-`off` cadence now trigger an immediate check when saved, instead of waiting for the next timer tick.
- Updated README, architecture notes, JSDoc module grouping, and test imports for the new layout.

### Fixed

- Feed selection accepts only `.exe` files, so an `.exe.blockmap` listed before the installer can no longer be downloaded as the update.
- The NSIS install directory is passed as `/D="<path>"`; unquoted paths with spaces were truncated.
- A failed automatic check resets its session flag, so the next timer tick retries instead of waiting for a restart.
- Proxy changes on one session are serialized; overlapping `setProxy` calls no longer race.
- The download stream registers its error listener before ending.
- Desktop identification reads `app.asar/package.json` and falls back to `app.asar/dsh/package.json`; `develop` maps to `nightly`. Alpha/RC uses the identified version instead of the stable feed's `applicable` flag, so a build without `app-update.yml` still offers pre-release installs.
- Stable proxy errors map to the localized proxy message, cadence save failures show the error state, and Alpha advanced controls are disabled while a transfer is running.

### Compatibility

- No endpoint, setting, proxy, installer, locale, or agent-tool behavior changed.
- The package has no new runtime dependencies and is smaller than 0.4.0.
- The plugin version is `0.5.0`.

## 0.4.0 — 2026-12-08

### Added

- **Download proxy** under the pre-release controls: follow the Windows system proxy or enter one custom `http://`, `https://`, `socks4://`, or `socks5://` address.
- The custom address, or the system proxy resolved for GitHub, is also passed to `git ls-remote` as `http.proxy` and `https.proxy`, so tag discovery uses the same route as the download.
- Proxy address validation rejects credentials, paths, missing ports, and unsupported schemes before the value reaches a profile.

### Changed

- Plugin HTTP now uses a dedicated in-memory Electron session instead of the desktop default session, so the proxy choice does not affect the rest of DeepSeek Harness.
- Switching the proxy closes pooled connections before the next request.
- A custom proxy failure is surfaced as a `proxy` error instead of silently retrying over a direct Node connection.
- `Config` gains a nested `proxy` object with `mode` (`system` or `custom`) and `url`.

### Compatibility

- Additive and non-breaking. Existing profiles without `proxy` default to `system`.
- The plugin version is `0.4.0`.

## 0.3.0 — 2026-12-08

### Changed

- Alpha/RC monitoring no longer clones the source or opens a build session. It reads alpha and rc tags from the upstream and user repositories and downloads the installer directly.
- Added two installer channels: the official `download.deepseek.com/dsh-desk/bin/win-x64/` directory and `github.com/guyu233/deepseek-harness/releases`. The official file wins when both channels carry the same version.
- Version selection compares semantic versions only and ignores build suffixes after `-win-x64`, including `-unsigned`.
- Official pre-release installers use the existing Authenticode check. Unsigned GitHub builds use the file size and the release page's SHA-256 when available.
- Added a separate `alpha-installer.exe` / `alpha-install.log` / `state.alpha.handoff` path so a pre-release install cannot overwrite the stable/nightly hand-off.
- HTTP now goes through Electron's `net.fetch` when available, so GitHub requests follow the Windows proxy configuration. Node `fetch` remains the fallback.
- Removed the source directory, keep/delete source, Node path, registry, certificate, signtool, key container, and signature cache settings. The only remaining `source` setting is `deleteInstaller`; legacy values are ignored.
- Split the Host entry into `lib/` modules, added `node:test` coverage, `npm run check`, architecture docs, and a full README.

### Compatibility

- Breaking endpoint change: `alphaStart` and `alphaConsume` are gone; `alphaDownload` replaces them. The client half is updated in step.
- `Config.source` now only declares `deleteInstaller`. Old profiles with source/toolchain keys still load; the extra keys are ignored.
- The plugin version is `0.3.0`.

## 0.2.0 — 2026-11-23

### Added

- Alpha monitoring: read the upstream GitHub tags, pick the newest `-alpha.N` build, clone or fetch the tagged source, register it as a workspace, and hand a build prompt to a new session.
- Source retention and cleanup after the installed version catches up, guarded by a git work-tree check.
- Toolchain and signing hints in the build prompt: Node path, registry, certificate, signtool, key container, signature cache.
- Pure helpers in `lib/alpha.js` for tag parsing, version selection, repository matching, source-path checks, and prompt shaping.

### Changed

- Plugin manifest fixes so the desktop loads the alpha settings row and the dispatch service together.

## 0.1.0 — 2026-11-17

### Added

- **Check for updates** row under **Update channel** while the desktop development channel is selected.
- Direct read of the upstream electron-builder feed, comparing versions only and reporting `stagingPercentage` without applying it.
- Launch, daily, and manual cadence; confirmation before download; SHA-512 and Authenticode verification; a detached waiter that installs only after the app quits from the tray.
- The `dsh_update_check` agent tool, which reports the comparison but cannot download or install.
