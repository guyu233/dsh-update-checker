# dsh-update-checker

A DeepSeek Harness desktop plugin that reads the upstream update feed directly, compares versions, and installs only after you confirm. It also watches the upstream alpha tags and hands a source build to a fresh Harness session.

The built-in updater hides a build when this machine falls outside the feed's staged-rollout percentage. This plugin reads the same feed, reports the percentage, and ignores it: a newer version is offered regardless. Download and install still require a click in **Settings → General**.

## Requirements

- Windows x64. The desktop probe, installer hand-off, and Authenticode check are Windows-only; the plugin reports `applicable: false` elsewhere.
- DeepSeek Harness desktop on the **development (nightly)** channel. On the stable channel the built-in updater keeps its normal row and this plugin stays hidden.
- `dsh ^0.2.3-alpha.2`, Node 22 or newer for the repository checks, and `git` on `PATH` for alpha monitoring.

## What the settings row does

While the development channel is selected, **Settings → General** shows **Check for updates** directly under **Update channel**.

- **Automatic check**: every launch, once a day, or only when asked.
- **Check for updates**: reads `nightly.yml` (or the channel document named by the installed `app-update.yml`), parses it, and compares the feed version with the installed version. No percentage filtering.
- **Update**: after confirmation, downloads the exact installer named by the feed, checks its size, SHA-512, and Authenticode signature, then arms a detached waiter.
- **Quit from the tray**: the waiter starts the silent install only after the app has fully exited. Closing the window leaves the tray process running, and the installer cannot replace the install directory. If the app is still running after 30 minutes, the hand-off is cancelled.

The installer is never launched by an agent tool. The `dsh_update_check` tool only reports what the feed says.

## Alpha monitoring

Settings → General also shows **Alpha monitoring**. When it is on, the plugin lists `https://github.com/deepseek-ai/deepseek-harness/tags` with `git ls-remote`, picks the highest `dsh-v*` `-alpha.N` tag, and compares it with the installed version.

A confirmation card offers three paths:

- **Build alpha**: clone the exact tag (or `git fetch` plus a tag checkout in an existing clone) into the configured source directory, register that folder as a workspace, and open a new session with a build prompt. The prompt tells the session to follow the repository's own README and packaging scripts, set up the toolchain, produce a versioned installer, and sign it. The plugin never configures the toolchain, never builds, and never installs the result; you install the installer the session reports.
- **Not now**: close the card; the next check can offer it again.
- **Skip this version**: stop offering that version until you ask again.

The source directory must be an absolute path outside the app install directory and the plugin data directory. It must be empty, missing, or an existing `deepseek-harness` work tree; any other repository is refused before git runs.

Toolchain and signing hints (`nodePath`, `registry`, `certificateFile`, `signTool`, `keyContainer`, `signatureCacheDir`) live under **Toolchain and signing settings** and are copied into the build prompt.

**Keep the source** controls what happens after the built version is installed. When it stays on, later alpha builds reuse the folder with `git fetch` and a tag checkout. When it is off, once the installed version matches the built tag, the plugin verifies the folder is a `deepseek-harness` work tree and removes it with `git clean`, `git reset --hard`, and a recursive delete.

## Agent tool

`dsh_update_check` returns a text report: channel, installed version, feed version, cadence, phase, staging percentage, and the alpha state. Two optional arguments:

- `refresh: true` — fetch the feed again instead of returning the cached snapshot. When alpha monitoring is on, the alpha tags are refreshed too.
- `cadence: "launch" | "daily" | "off"` — change the automatic check.

It cannot download, install, or start a build. Those actions stay in the settings UI, where the user sees the confirmation.

## Project layout

| Path | Purpose |
| --- | --- |
| `index.js` | Host entry: loads the desktop packages, declares `Config`, registers the tool and the dispatch service, schedules the launch checks. |
| `client.js` | Client half: settings rows, confirmation cards, eight locale tables, and the session hand-off that pastes the build prompt. |
| `lib/feed.js` | Dependency-free electron-builder YAML reader, version comparison, channel URL, installer URL guard, release selection. |
| `lib/alpha.js` | Pure alpha helpers: tag parsing, newest-alpha selection, repository matching, source-path guard, build prompt. |
| `lib/update.js` | Update flow: feed check, automatic cadence, confirmed download and hand-off. |
| `lib/installer.js` | Installer transfer, SHA-512, Authenticode, and the detached install waiter. |
| `lib/alpha-run.js` | Alpha flow: tag check, source sync, workspace registration, settle and cleanup. |
| `lib/git.js` | Timeout-bounded git commands and work-tree validation. |
| `lib/view.js` | Public snapshot for the client and the agent tool. |
| `lib/service.js` | Typert dispatch endpoints consumed by `client.js`. |
| `lib/tool.js` | Registration of `dsh_update_check`. |
| `lib/settings.js` | Profile reads and writes for cadence, alpha switch, source path, and toolchain hints. |
| `lib/state.js` | Durable `state.json` under the plugin data directory. |
| `lib/desktop.js` | Installed version, selected channel, and feed URL from the packaged shell. |
| `lib/paths.js` | Data directory and desktop shell paths. |
| `lib/runtime.js` | Mutable state for this loaded copy of the plugin. |
| `lib/constants.js` | Shared timeouts, byte limits, and the package name. |
| `lib/errors.js` | One-line messages and the client error codes. |
| `lib/http.js` | One deadline-bounded GET. |
| `lib/report.js` | Text report for the agent tool. |
| `lib/typert.host.js` | Build-time typert contract. It must not import bare packages. |
| `locale/` | Plugin metadata translations (`en.json`, `zh.json`). |
| `docs/architecture.md` | Module graph, data flow, endpoints, and state shapes. |
| `test/` | `node:test` suite and stubs for the three desktop packages. |
| `scripts/check.mjs` | Syntax check for every JavaScript file and package `files` validation. |

## Development

The plugin has no runtime dependencies; the desktop provides `@deepseek-ai/cordis`, `@deepseek-ai/dsh-tools`, and `@deepseek-ai/schemastery`.

```sh
npm run check   # node --check every shipped/tested file + package files
npm test        # node:test, with local stubs for the desktop packages
npm pack        # runs check and test through prepack, then writes the tarball
```

`test/support/register.mjs` installs a module hook that redirects the three desktop packages to stubs, so `index.js` can be imported and `apply()` exercised without Electron. The hook affects only the test process.

To use a local checkout, install the folder the same way as any other DSH plugin (the desktop profile keeps a link or a package install), then restart DeepSeek Harness. The client half is served from `client.js`; the host half is loaded by `cordis.patch.yml`.

## Files on disk

Under `%LOCALAPPDATA%\dsh-update-checker`:

- `state.json` — last check times, dismissed versions, the installer hand-off, and the alpha hand-off/source record.
- `installer.exe` — the verified installer, kept until the app version matches it (and optionally deleted after install).
- `installer.exe.partial` — only while a transfer is running.
- `install.log` — the detached waiter's log.

## Security notes

- The installer URL must be HTTPS and on the same host as the feed; redirects off that host are refused.
- The download is written to a `.partial` file, checked for size and SHA-512, then Authenticode-checked before it gets its final name.
- The Authenticode check requires `Status: Valid` and a signer subject containing `DeepSeek`. It does not pin a certificate thumbprint or publisher name.
- Alpha git commands run with `GIT_TERMINAL_PROMPT=0` and a deadline, so a private or broken remote cannot hold the app open.
- The source cleanup accepts only a directory that git itself confirms is the `deepseek-harness` work tree, and only outside the app install and plugin data directories.

## Known limitations

- Windows x64 only; the settings row reports `applicable: false` on other platforms.
- A download cannot be cancelled from the UI; it runs until it completes, fails, or hits its 30-minute deadline.
- Alpha builds are deliberately handed to a session. The plugin does not verify the resulting installer, and it does not install it.
- The feed's staged-rollout percentage is reported but never used; that is the point of the plugin, not a bug.

## License

MIT. See [LICENSE](LICENSE).
