# dsh-update-checker

A DeepSeek Harness desktop plugin that reads the upstream update feed directly, compares versions, and installs only after you confirm. It also builds a version picker for every published alpha, rc, and formal installer, taking the official bin directory first and falling back to your GitHub releases when the official channel does not carry that version.

The built-in updater hides a build when this machine falls outside the feed's staged-rollout percentage. This plugin reads the same feed, reports the percentage, and ignores it: a newer version is offered regardless. Download and install still require a click in **Settings → General**.

## Requirements

- Windows x64. The desktop probe, installer hand-off, and Authenticode check are Windows-only; the plugin reports `applicable: false` elsewhere.
- An identified DeepSeek Harness desktop. The version is read from `resources/app.asar/package.json` or `resources/app.asar/dsh/package.json`; the stable/nightly feed row additionally needs `resources/app-update.yml`, but the **DSH version installers** picker does not. It works on the stable, rc, or alpha desktop build you already have.
- `dsh ^0.2.3-alpha.2`, Node 22 or newer for the repository checks, and `git` on `PATH` for tag discovery.

## What the settings row does

While the development channel is selected, **Settings → General → Version & Updates** shows **Check for updates** after the built-in **Update channel** and **Current version** rows.

- **Automatic check**: every launch, once a day, or only when asked.
- **Check for updates**: reads `nightly.yml` (or the channel document named by the installed `app-update.yml`), parses it, and compares the feed version with the installed version. No percentage filtering. `develop` in desktop settings is treated as `nightly`.
- **Update**: after confirmation, downloads the exact installer named by the feed, checks its size, SHA-512, and Authenticode signature, then arms a detached waiter.
- **Quit from the tray**: the waiter starts the silent install only after the app has fully exited. Closing the window leaves the tray process running, and the installer cannot replace the install directory. If the app is still running after 30 minutes, the hand-off is cancelled.

The installer is never launched by an agent tool. The `dsh_update_check` tool only reports what the feed says.

## DSH version installers

**Settings → General → Version & Updates** also shows **DSH version installers**, directly below the update row. It reads tags from both `deepseek-ai/deepseek-harness` and `guyu233/deepseek-harness`, probes the official bin directory for every tag, and only then falls back to your GitHub releases for versions the official channel does not publish. The picker lists every version that has a real installer, not only versions newer than the installed build, so you can move to a newer rc, stay on a formal release, or deliberately install an older build.

The two sources are:

- **Official**: `https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-<version>-win-x64.exe`. Formal releases are also probed in the official `stable/` subdirectory. The directory has no listing, so each candidate URL is probed with a HEAD request.
- **Your GitHub releases** (`非官方` / unofficial): assets on `https://github.com/guyu233/deepseek-harness/releases`. The expanded-assets page supplies the exact file name and SHA-256. An entry from this source is labelled **非官方（GitHub）** in the picker and on the confirmation card.

When both sources carry the same version, the official file wins; the GitHub file is not listed as a duplicate. The installed build is always probed too, so a tag-discovery miss cannot silently remove the current version from the picker. If neither source has an installer for it, the row explicitly warns that the installed version is missing instead of pretending the list is complete. If a check observes the installed build only as a GitHub candidate, it records that fact; when the official channel later offers that version or a newer one, the row and confirmation card prompt for the official replacement, including a same-version overwrite. GitHub asset metadata is read from the REST release first and the expanded-assets page second; only the version is compared: trailing build markers such as `-unsigned` are ignored, and `deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe` is treated as version `0.2.3-alpha.4`. A tag whose installer exists in neither source is omitted instead of producing a dead entry.

Use the version dropdown to inspect the full catalog: each option shows the version, its kind (formal / rc / alpha / other), the source, and an **installed** marker for the current build. The automatic monitoring switch only controls background checks; **Check now**, selecting a version, and installing work with it off.

A confirmation card offers three paths:

- **Install selected version**: fetch that version's installer, verify it, then arm the same quit-then-install waiter as the stable updater. Official files must have a valid Authenticode signature naming DeepSeek; unsigned GitHub builds are checked against their file size and the SHA-256 published on the release page when that page is readable. If the selected version is older than the installed build, the card warns that installing will downgrade DSH.
- **Not now**: close the card; the next check can offer it again.
- **Skip this version**: stop offering that selected version until you ask again.

A dead install waiter clears the hand-off and offers the version again; a successful install clears it once the desktop reports the new version.

## Download proxy

The version installer controls also carry a **Download proxy** setting:

- **System proxy** (default): the plugin's dedicated Electron session follows the Windows proxy configuration, including PAC.
- **Custom proxy**: one explicit address for every plugin request. Supported schemes are `http://`, `https://`, `socks4://`, and `socks5://`; a missing scheme means `http://`; the port is required; credentials are not stored.

The address is used for update feeds, the GitHub release page, and installer downloads. In custom mode the same address is passed to `git ls-remote` as `http.proxy` and `https.proxy` for tag discovery. In system mode Chromium resolves the Windows proxy for GitHub and passes that address to git too; if resolution is direct or unavailable, git keeps its own configuration. The plugin uses its own in-memory Electron session, so this setting never changes the desktop's own proxy. A custom proxy that fails is reported as a proxy error instead of silently falling back to a direct connection; in a plain Node run without the Electron bridge, custom mode refuses to start.

## Agent tool

`dsh_update_check` returns a text report: channel, installed version, feed version, cadence, phase, staging percentage, and the installer picker state. Two optional arguments:

- `refresh: true` — fetch the feed again instead of returning the cached snapshot. When installer monitoring is on, the tag catalog is refreshed too.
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
| `lib/versions.js` | Dependency-free electron-builder YAML reader, version comparison, feed selection, and version catalog helpers. |
| `lib/network.js` | Dedicated Electron session with system/custom proxy handling, plus timeout-bounded git. |
| `lib/installer.js` | Streaming download with size/digest checks, Authenticode, and the detached install waiter. |
| `lib/flows.js` | Stable update and version catalog discovery, download, and hand-off. |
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

## Builds and releases

`.github/workflows/build-release.yml` runs the check and the Node test suite on every push to `main`, every pull request, and every `v*` tag. The tag run also builds `dsh-update-checker-<version>.tgz`, writes a SHA-256 sidecar, checks that the tag matches `package.json`, and publishes a GitHub release with both files. The workflow can also be started manually from the Actions tab; a manual run on a tag republishes the assets.

To release a new version:

1. Update `package.json`, `CHANGELOG.md`, and the docs.
2. Commit and push `main`.
3. Tag the commit with `v<package.json version>` and push the tag.

```sh
git tag v0.6.4
git push origin main v0.6.4
```

A rerun of the release job for an existing tag uploads the assets with `--clobber` instead of creating a duplicate release.

## Files on disk

Under `%LOCALAPPDATA%\dsh-update-checker`:

- `state.json` — last check times, dismissed versions, the update hand-off, and the selected-version hand-off.
- `installer.exe` — the verified stable/nightly installer, kept until the app version matches it (and optionally deleted after install).
- `installer.exe.partial` — only while a stable/nightly transfer is running.
- `install.log` — the stable/nightly waiter's log.
- `alpha-installer.exe` — the verified installer for the selected DSH version.
- `alpha-installer.exe.partial` — only while a selected-version transfer is running.
- `alpha-install.log` — the selected-version waiter's log.

## Security notes

- The stable feed installer URL must be HTTPS and on the same host as the feed; `selectRelease` refuses a URL on another host.
- Every download is written to a `.partial` file, checked for size and its published digest, then renamed only after the optional Authenticode check.
- Stable/nightly installers and official version installers require `Status: Valid` and a signer subject containing `DeepSeek`. It does not pin a certificate thumbprint or publisher name.
- Your GitHub builds are unsigned and are always marked **非官方（GitHub）**. The plugin therefore checks the file size and, when the expanded-assets page is readable, the published SHA-256. It never treats an unsigned file as Authenticode-valid; the confirmation card says the build is unsigned.
- `git ls-remote` runs with `GIT_TERMINAL_PROMPT=0` and a deadline, so a private or broken remote cannot hold the app open. In system-proxy mode a failed tag request retries once with Git's own proxy configuration; a missing Git process falls through to the GitHub tags/releases APIs instead of failing the check.
- GitHub requests use a dedicated Electron session with Chromium's network stack. The saved Download proxy setting selects the Windows system proxy or one explicit HTTP/HTTPS/SOCKS address; a custom proxy failure is not retried over a direct Node connection. If the Electron bridge is unavailable, Node `fetch` is used and cannot apply either proxy mode, so custom mode refuses to start.

## Known limitations

- Windows x64 only; the update rows report `applicable: false` on other platforms.
- A download cannot be cancelled from the UI; it runs until it completes, fails, or hits its 30-minute deadline.
- GitHub's expanded-assets page is HTML, not an API. If its layout changes, the plugin falls back to the conventional `-unsigned` file name and skips SHA-256 verification, keeping only the size check.
- The official bin directory has no index. Version discovery depends on both repositories' tags plus a HEAD probe for each tag, so the first check makes one request per version; tags without any installer are omitted.
- The feed's staged-rollout percentage is reported but never used; that is the point of the plugin, not a bug.

## License

MIT. See [LICENSE](LICENSE).
