# dsh-update-checker

A DeepSeek Harness desktop plugin that reads the upstream update feed directly, compares versions, and installs only after you confirm. It also watches alpha and rc tags and downloads the installer directly from the official bin directory or your GitHub releases, preferring the official channel when both carry the same version.

The built-in updater hides a build when this machine falls outside the feed's staged-rollout percentage. This plugin reads the same feed, reports the percentage, and ignores it: a newer version is offered regardless. Download and install still require a click in **Settings → General**.

## Requirements

- Windows x64. The desktop probe, installer hand-off, and Authenticode check are Windows-only; the plugin reports `applicable: false` elsewhere.
- DeepSeek Harness desktop on the **development (nightly)** channel. Without `resources/app-update.yml` the stable/nightly row stays hidden, but the desktop version is still identified from `resources/app.asar/package.json` or `resources/app.asar/dsh/package.json`, so **Alpha / RC installers** still works.
- `dsh ^0.2.3-alpha.2`, Node 22 or newer for the repository checks, and `git` on `PATH` for tag discovery.

## What the settings row does

While the development channel is selected, **Settings → General** shows **Check for updates** directly under **Update channel**.

- **Automatic check**: every launch, once a day, or only when asked.
- **Check for updates**: reads `nightly.yml` (or the channel document named by the installed `app-update.yml`), parses it, and compares the feed version with the installed version. No percentage filtering. `develop` in desktop settings is treated as `nightly`.
- **Update**: after confirmation, downloads the exact installer named by the feed, checks its size, SHA-512, and Authenticode signature, then arms a detached waiter.
- **Quit from the tray**: the waiter starts the silent install only after the app has fully exited. Closing the window leaves the tray process running, and the installer cannot replace the install directory. If the app is still running after 30 minutes, the hand-off is cancelled.

The installer is never launched by an agent tool. The `dsh_update_check` tool only reports what the feed says.

## Alpha / RC installers

Settings → General also shows **Alpha / RC installers**. When it is on, the plugin reads `-alpha.N` and `-rc.N` tags from both `deepseek-ai/deepseek-harness` and `guyu233/deepseek-harness`, then looks for an installer for the newest versions first.

The two channels are:

- **Official**: `https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-<version>-win-x64.exe`. The directory has no listing, so each candidate URL is probed with a HEAD request.
- **Your GitHub releases**: assets on `https://github.com/guyu233/deepseek-harness/releases`. The expanded-assets page supplies the exact file name and SHA-256.

When both channels carry the same version, the official file wins. Only the semantic version is compared: trailing build markers such as `-unsigned` are ignored, and `deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe` is treated as version `0.2.3-alpha.4`.

A confirmation card offers three paths:

- **Download**: fetch the installer, verify it, then arm the same quit-then-install waiter as the stable updater. Official files must have a valid Authenticode signature naming DeepSeek; unsigned GitHub builds are checked against their file size and the SHA-256 published on the release page when that page is readable.
- **Not now**: close the card; the next check can offer it again.
- **Skip this version**: stop offering that version until you ask again.

At most the newest eight versions newer than the installed build are probed, so a tag without a published installer does not stall the check. A dead install waiter clears the hand-off and offers the version again; a successful install clears it once the desktop reports the new version.

## Download proxy

The pre-release controls also carry a **Download proxy** setting:

- **System proxy** (default): the plugin's dedicated Electron session follows the Windows proxy configuration, including PAC.
- **Custom proxy**: one explicit address for every plugin request. Supported schemes are `http://`, `https://`, `socks4://`, and `socks5://`; a missing scheme means `http://`; the port is required; credentials are not stored.

The address is used for update feeds, the GitHub release page, and installer downloads. In custom mode the same address is passed to `git ls-remote` as `http.proxy` and `https.proxy` for tag discovery. In system mode Chromium resolves the Windows proxy for GitHub and passes that address to git too; if resolution is direct or unavailable, git keeps its own configuration. The plugin uses its own in-memory Electron session, so this setting never changes the desktop's own proxy. A custom proxy that fails is reported as a proxy error instead of silently falling back to a direct connection; in a plain Node run without the Electron bridge, custom mode refuses to start.

## Agent tool

`dsh_update_check` returns a text report: channel, installed version, feed version, cadence, phase, staging percentage, and the pre-release installer state. Two optional arguments:

- `refresh: true` — fetch the feed again instead of returning the cached snapshot. When pre-release monitoring is on, the alpha/rc channels are refreshed too.
- `cadence: "launch" | "daily" | "off"` — change the automatic check.

It cannot download or install. Those actions stay in the settings UI, where the user sees the confirmation.

## Project layout

The host is deliberately compact: nine files under `lib/`, one responsibility per file, and no runtime dependencies.

| Path | Purpose |
| --- | --- |
| `index.js` | Host entry: declares `Config`, registers the tool and dispatch service, owns the launch and periodic timers. |
| `client.js` | Client half: settings rows, confirmation cards, and eight locale tables. |
| `lib/core.js` | Constants, runtime state, error shape, time checks, and filesystem paths. |
| `lib/config.js` | Proxy validation, profile settings, cached durable state, and cached desktop facts. |
| `lib/versions.js` | Dependency-free electron-builder YAML reader, version comparison, feed selection, and alpha/rc release helpers. |
| `lib/network.js` | Dedicated Electron session with system/custom proxy handling, plus timeout-bounded git. |
| `lib/installer.js` | Streaming download with size/digest checks, Authenticode, and the detached install waiter. |
| `lib/flows.js` | Stable update and pre-release discovery, download, and hand-off. |
| `lib/view.js` | Public snapshot for the client and the agent tool. |
| `lib/api.js` | Text report, `dsh_update_check` registration, and typert dispatch endpoints. |
| `lib/typert.host.js` | Build-time typert contract. It must not import bare packages. |
| `locale/` | Plugin metadata translations (`en.json`, `zh.json`). |
| `docs/architecture.md` | Module graph, data flow, endpoints, state shapes, and the performance contract. |
| `test/` | `node:test` suite and stubs for the three desktop packages. |
| `scripts/check.mjs` | Syntax check for every JavaScript file and package `files` validation. |

### Why it stays small

- Modules are grouped by domain, not by layer. Related reads, writes, validations, and flows live together, so a change touches one file.
- A snapshot status never starts network work. Automatic checks are owned by two timers in `index.js`; the client polling endpoint is read-only.
- Settings are read once per snapshot. State and desktop facts are cached for 30 seconds and writes refresh the cache, so polling does not re-read the same files every few seconds.
- The client polls every 12 seconds at rest (30 while the page is hidden), 1 second while a check runs, and 400 ms only during a transfer.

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

- `state.json` — last check times, dismissed versions, the update hand-off, and the pre-release hand-off.
- `installer.exe` — the verified stable/nightly installer, kept until the app version matches it (and optionally deleted after install).
- `installer.exe.partial` — only while a stable/nightly transfer is running.
- `install.log` — the stable/nightly waiter's log.
- `alpha-installer.exe` — the verified alpha/rc installer.
- `alpha-installer.exe.partial` — only while a pre-release transfer is running.
- `alpha-install.log` — the pre-release waiter's log.

## Security notes

- The stable feed installer URL must be HTTPS and on the same host as the feed; `selectRelease` refuses a URL on another host.
- Every download is written to a `.partial` file, checked for size and its published digest, then renamed only after the optional Authenticode check.
- Stable/nightly installers and official alpha/rc installers require `Status: Valid` and a signer subject containing `DeepSeek`. It does not pin a certificate thumbprint or publisher name.
- Your GitHub builds are unsigned. The plugin therefore checks the file size and, when the expanded-assets page is readable, the published SHA-256. It never treats an unsigned file as Authenticode-valid; the confirmation card says the build is unsigned.
- `git ls-remote` runs with `GIT_TERMINAL_PROMPT=0` and a deadline, so a private or broken remote cannot hold the app open.
- GitHub requests use a dedicated Electron session with Chromium's network stack. The saved Download proxy setting selects the Windows system proxy or one explicit HTTP/HTTPS/SOCKS address; a custom proxy failure is not retried over a direct Node connection. If the Electron bridge is unavailable, Node `fetch` is used and cannot apply either proxy mode, so custom mode refuses to start.

## Known limitations

- Windows x64 only; the update rows report `applicable: false` on other platforms.
- A download cannot be cancelled from the UI; it runs until it completes, fails, or hits its 30-minute deadline.
- GitHub's expanded-assets page is HTML, not an API. If its layout changes, the plugin falls back to the conventional `-unsigned` file name and skips SHA-256 verification, keeping only the size check.
- The official bin directory has no index. Version discovery depends on upstream tags plus a HEAD probe for each candidate; at most eight newer versions are checked per run.
- The feed's staged-rollout percentage is reported but never used; that is the point of the plugin, not a bug.

## License

MIT. See [LICENSE](LICENSE).
