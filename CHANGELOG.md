# Changelog

## Unreleased

### Changed

- Split the Host entry (`index.js`, 1672 lines) into domain modules under `lib/`: constants, runtime state, paths, durable state, desktop probing, settings, feed, HTTP, installer, update flow, git, alpha flow, view, dispatch service, agent tool, and report. `index.js` now only loads the desktop packages, declares the config schema, and wires the effects.
- Added a `node:test` suite for feed parsing, version precedence, alpha tag selection, source-path guards, prompt shaping, error mapping, reporting, and a stubbed host load. Added `npm run check` and `npm test`.
- Added `.gitignore`, `.editorconfig`, `LICENSE`, `docs/architecture.md`, and a full README. `package.json` now declares `repository`, `homepage`, `bugs`, and ships `lib/` plus `LICENSE`.

### Compatibility

- No change to the exported `name`, `inject`, `Config`, or `apply`, to the typert endpoint names, to the client half, or to the files written under the plugin data directory.
- The plugin version stays at `0.2.0`; this is a repository-only reorganization.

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
