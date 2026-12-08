/**
 * Update flows: stable feed checks, alpha/rc discovery, downloads, and hand-off settlement.
 */

import { access, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DOWNLOAD_TIMEOUT_MS, FEED_TIMEOUT_MS, TAG_TIMEOUT_MS, asError, checkedRecently, dataDirectory, describe, desktopPaths, processAlive, runtime } from './core.js'
import { gitProxyArgs, gitProxyOptions, readDesktop, readSettings, readState, writeState } from './config.js'
import { OWN_REPO, UPSTREAM_REPO, channelFeedUrl, collectPrereleaseVersions, isNewerVersion, newerPrereleases, officialInstallerUrl, ownAssetsPageUrl, ownInstallerUrl, parseFeedYaml, parseOwnAssets, selectRelease } from './versions.js'
import { ensureGit, fetchChecked, httpFetch, resolveSystemProxy, runGit } from './network.js'
import { armInstaller, downloadFile, downloadVerified, verifySignature } from './installer.js'
import { publish } from './view.js'

/**
 * The upstream update flow: read the channel feed, compare versions, download
 * and verify the installer, and hand it to the detached waiter. The feed's
 * `stagingPercentage` is copied into the snapshot and otherwise ignored.
 *
 */


/**
 * Fetch the channel feed and decide from the version alone.
 * `stagingPercentage` is copied onto the snapshot and then ignored.
 * @param {boolean} manual - Whether the user asked, which may reopen a skipped prompt.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function doCheck(manual) {
  const desktop = await readDesktop()
  const state = await readState()
  runtime.view.phase = 'checking'
  runtime.view.error = null
  runtime.view.progress = null
  if (!desktop.applicable || desktop.feedUrl === null || desktop.channel === null || desktop.currentVersion === null) {
    runtime.view.phase = 'idle'
    runtime.view.latest = null
    runtime.view.prompt = false
    return publish(desktop, state)
  }
  try {
    const response = await fetchChecked(channelFeedUrl(desktop.feedUrl, desktop.channel), FEED_TIMEOUT_MS)
    const document = parseFeedYaml(await response.text())
    const release = selectRelease(document, desktop.feedUrl)
    const newer = isNewerVersion(release.version, desktop.currentVersion)
    runtime.view.latest = {
      version: release.version,
      releaseDate: release.releaseDate,
      size: release.size,
      stagingPercentage: release.stagingPercentage,
    }
    runtime.view.phase = newer ? 'available' : 'current'
    const fresh = await readState()
    const skipped = fresh.dismissedVersion === release.version
    runtime.view.prompt = newer && (manual || !skipped)
    fresh.lastCheckedAt = new Date().toISOString()
    await writeState(fresh)
    state.lastCheckedAt = fresh.lastCheckedAt
    state.dismissedVersion = fresh.dismissedVersion
  } catch (error) {
    runtime.view.phase = 'error'
    runtime.view.prompt = false
    runtime.view.error = asError(error && typeof error === 'object' && 'code' in error ? error : Object.assign(error instanceof Error ? error : new Error(describe(error)), { code: 'feed' }))
  }
  return publish(desktop, state)
}

/**
 * @param {boolean} manual - User-initiated check.
 * @returns {Promise<Record<string, unknown>>} The shared in-flight check, if one is running.
 */
export function startCheck(manual) {
  if (runtime.checkTask) return runtime.checkTask
  runtime.checkTask = doCheck(manual).finally(() => {
    runtime.checkTask = null
  })
  return runtime.checkTask
}

/**
 * Start the launch/daily check once, when this desktop session is on the development channel.
 * @returns {Promise<void>} After the decision; the check itself keeps running.
 */
export async function considerAuto() {
  if (runtime.autoGate || runtime.sessionChecked || runtime.checkTask || runtime.transferTask) return
  runtime.autoGate = true
  try {
    const desktop = await readDesktop()
    if (!desktop.applicable) return
    const ctx = runtime.hostContext
    if (!ctx) return
    const cadence = readSettings(ctx).cadence
    if (cadence === 'off') return
    if (cadence === 'daily') {
      const state = await readState()
      if (checkedRecently(state.lastCheckedAt)) return
    }
    runtime.sessionChecked = true
    void startCheck(false).then((snapshot) => {
      if (snapshot?.phase === 'error') runtime.sessionChecked = false
    }).catch(() => { runtime.sessionChecked = false })
  } finally {
    runtime.autoGate = false
  }
}

/**
 * User-confirmed update. The version comes from the dialog; the URL is read again from the feed.
 * @param {string} version - Version the user agreed to install.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function doUpdate(version) {
  if (runtime.transferTask) return publish()
  const desktop = await readDesktop()
  runtime.view.prompt = false
  runtime.view.error = null
  const destination = join(dataDirectory(), 'installer.exe')
  await mkdir(dataDirectory(), { recursive: true })
  try {
    if (desktop.currentVersion === null || !isNewerVersion(version, desktop.currentVersion)) {
      throw Object.assign(new Error('confirmation is stale'), { code: 'busy' })
    }
    await downloadVerified(version, destination)
    await access(destination)
    await armInstaller(destination, desktop.installDir, version)
    runtime.view.phase = 'armed'
    runtime.view.attention = false
    runtime.view.latest = { ...(runtime.view.latest ?? {}), version }
  } catch (error) {
    runtime.view.phase = 'error'
    runtime.view.progress = null
    runtime.view.prompt = false
    runtime.view.attention = true
    runtime.view.error = asError(error)
  }
  return publish()
}

/**
 * @param {string} version - Confirmed version.
 * @returns {Promise<Record<string, unknown>>} The in-flight transfer, if one is already running.
 */
export function startUpdate(version) {
  if (runtime.transferTask) return runtime.transferTask
  runtime.transferTask = doUpdate(version).finally(() => {
    runtime.transferTask = null
  })
  return runtime.transferTask
}

/**
 * The pre-release installer channel: list alpha/rc tags from both repositories,
 * probe the official file URL first and the user's GitHub release second, then
 * download and hand the verified installer to the same quit-then-install waiter
 * used by the stable updater.
 *
 * No source checkout and no build session exist on this path anymore.
 *
 */

/** Probe budget: the newest few tags are enough to find an installable build. */
const MAX_CANDIDATES = 8

/** Deadline for one HEAD probe. */
const PROBE_TIMEOUT_MS = 15_000

/** Deadline for GitHub's expanded-assets page. */
const RELEASE_PAGE_TIMEOUT_MS = 20_000

/**
 * @param {unknown} error - Git failure.
 * @returns {boolean} True when the message points at a proxy failure.
 */
function looksLikeProxyFailure(error) {
  const text = error instanceof Error ? error.message : String(error)
  return /proxy|CONNECT|407|could not connect|failed to connect|connection refused/iu.test(text)
}

/**
 * List alpha/rc versions from the upstream tags and the user's tags. The user's
 * repository is optional: an outage there must not disable the official channel.
 * @returns {Promise<string[]>} Descending prerelease versions.
 */
export async function listPrereleaseVersions() {
  await ensureGit()
  const proxy = readSettings(runtime.hostContext).proxy
  const gitProxy = proxy.mode === 'custom'
    ? gitProxyArgs(proxy)
    : gitProxyOptions(await resolveSystemProxy())
  let upstream
  try {
    upstream = await runGit([...gitProxy, 'ls-remote', '--tags', UPSTREAM_REPO], { timeout: TAG_TIMEOUT_MS, code: 'git' })
  } catch (error) {
    if (gitProxy.length > 0 && looksLikeProxyFailure(error)) {
      throw Object.assign(new Error(describe(error)), { code: 'proxy' })
    }
    throw error
  }
  let own = ''
  try {
    own = (await runGit([...gitProxy, 'ls-remote', '--tags', OWN_REPO], { timeout: TAG_TIMEOUT_MS, code: 'git' })).stdout
  } catch { /* the official channel still works without the user's releases */ }
  const versions = collectPrereleaseVersions([upstream.stdout, own])
  if (versions.length === 0) throw Object.assign(new Error('no alpha or rc tag was published'), { code: 'alpha' })
  return versions
}

/**
 * Probe one installer URL without downloading it.
 * @param {string} url - Installer URL.
 * @returns {Promise<{size: number | null} | null>} Size when the file exists, null for a clean 404.
 */
async function probeInstaller(url) {
  let response
  try {
    response = await httpFetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'proxy') throw error
    throw Object.assign(new Error(describe(error)), { code: 'feed' })
  }
  if (response.status === 404 || response.status === 403 || response.status === 410) {
    if (response.body) await response.body.cancel().catch(() => {})
    return null
  }
  if (response.status === 407) {
    if (response.body) await response.body.cancel().catch(() => {})
    throw Object.assign(new Error('the proxy requires authentication'), { code: 'proxy' })
  }
  if (!response.ok) {
    if (response.body) await response.body.cancel().catch(() => {})
    throw Object.assign(new Error(`HTTP ${response.status}`), { code: 'feed' })
  }
  const length = Number(response.headers.get('content-length'))
  if (response.body) await response.body.cancel().catch(() => {})
  return { size: Number.isFinite(length) && length > 0 ? length : null }
}

/**
 * Resolve the user's GitHub asset for one version. The release page is
 * authoritative because it carries the exact asset name and SHA-256; the
 * conventional `-unsigned` name is only a fallback when the page is unreadable.
 * @param {string} version - Semantic version.
 * @returns {Promise<{version: string, source: 'github', url: string, size: number | null, sha256: string | null} | null>} The candidate.
 */
async function findOwnInstaller(version) {
  let asset = null
  try {
    const response = await fetchChecked(ownAssetsPageUrl(version), RELEASE_PAGE_TIMEOUT_MS, 'feed')
    asset = parseOwnAssets(await response.text(), version)
  } catch { /* fall back to the conventional name */ }
  const conventional = ownInstallerUrl(version)
  let url = asset?.url ?? conventional
  let probed = await probeInstaller(url)
  if (probed === null && url !== conventional) {
    url = conventional
    probed = await probeInstaller(url)
  }
  if (probed === null) return null
  return {
    version,
    source: 'github',
    url,
    size: probed.size,
    sha256: asset !== null && asset.url === url ? asset.sha256 : null,
  }
}

/**
 * Find the newest version that has an installer. Official wins whenever both
 * channels carry the same version.
 * @param {string} installed - Installed version.
 * @returns {Promise<{version: string, source: 'official' | 'github', url: string, size: number | null} | null>} The candidate.
 */
export async function findNewestInstaller(installed) {
  const versions = newerPrereleases(await listPrereleaseVersions(), installed, MAX_CANDIDATES)
  for (const version of versions) {
    const official = await probeInstaller(officialInstallerUrl(version))
    if (official !== null) {
      return { version, source: 'official', url: officialInstallerUrl(version), size: official.size }
    }
    const own = await findOwnInstaller(version)
    if (own !== null) return own
  }
  return null
}

/**
 * Clear a finished or abandoned hand-off. The installed version catches up
 * after a successful install; a dead waiter means the install did not happen,
 * so the offer becomes available again instead of being stuck forever.
 * @returns {Promise<void>} After the durable state settles.
 */
export async function settleAlpha() {
  if (runtime.alphaSettleGate || runtime.hostContext === null) return
  runtime.alphaSettleGate = true
  try {
    const state = await readState()
    const handoff = state.alpha.handoff
    if (handoff === null || typeof handoff !== 'object' || typeof handoff.version !== 'string') return
    const desktop = await readDesktop()
    if (desktop.currentVersion === null) return
    const installed = !isNewerVersion(handoff.version, desktop.currentVersion)
    if (!installed) {
      if (typeof handoff.pid !== 'number' || processAlive(handoff.pid)) return
      const latest = state.alpha.latest
      state.alpha.handoff = null
      delete state.alpha.source
      await writeState(state)
      await rm(join(dataDirectory(), 'alpha-installer.exe'), { force: true }).catch(() => {})
      if (runtime.alphaView.phase === 'armed' || runtime.alphaView.phase === 'idle') {
        runtime.alphaView.phase = 'available'
        runtime.alphaView.latest = latest !== null && typeof latest === 'object' && latest.version === handoff.version
          ? latest
          : { version: handoff.version, source: handoff.source ?? null, size: null }
        runtime.alphaView.prompt = false
      }
      return
    }
    state.alpha.handoff = null
    delete state.alpha.source
    await writeState(state)
    const settings = readSettings(runtime.hostContext)
    if (settings.deleteInstaller) {
      await rm(join(dataDirectory(), 'alpha-installer.exe'), { force: true }).catch(() => {})
    }
    runtime.alphaView.phase = 'current'
    runtime.alphaView.prompt = false
    runtime.alphaView.progress = null
    runtime.alphaView.latest = null
  } catch (error) {
    runtime.alphaView.error = asError(error)
  } finally {
    runtime.alphaSettleGate = false
  }
}

/**
 * Read both tag lists and compare the newest installable version with the
 * installed build.
 * @param {boolean} manual - Whether the user asked, which may reopen a skipped prompt.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function doAlphaCheck(manual) {
  if (runtime.alphaTransferTask) return publish()
  await settleAlpha()
  const desktop = await readDesktop()
  runtime.alphaView.phase = 'checking'
  runtime.alphaView.error = null
  runtime.alphaView.progress = null
  try {
    if (desktop.currentVersion === null) throw Object.assign(new Error('the installed desktop version is unknown'), { code: 'alpha' })
    const state = await readState()
    if (state.alpha.handoff !== null && typeof state.alpha.handoff === 'object') {
      runtime.alphaView.phase = 'armed'
      return publish(desktop, state)
    }
    const candidate = await findNewestInstaller(desktop.currentVersion)
    runtime.alphaView.latest = candidate === null
      ? null
      : { version: candidate.version, source: candidate.source, size: candidate.size }
    runtime.alphaView.phase = candidate === null ? 'current' : 'available'
    const fresh = await readState()
    runtime.alphaView.prompt = candidate !== null && (manual || fresh.alpha.dismissedVersion !== candidate.version)
    fresh.alpha.lastCheckedAt = new Date().toISOString()
    fresh.alpha.latest = runtime.alphaView.latest
    await writeState(fresh)
  } catch (error) {
    runtime.alphaView.phase = 'error'
    runtime.alphaView.error = asError(error)
    runtime.alphaView.prompt = false
  }
  return publish(desktop, await readState())
}

/**
 * @param {boolean} manual - User-initiated check.
 * @returns {Promise<Record<string, unknown>>} The shared in-flight check.
 */
export function startAlphaCheck(manual) {
  if (runtime.alphaTask) return runtime.alphaTask
  runtime.alphaTask = doAlphaCheck(manual).finally(() => {
    runtime.alphaTask = null
  })
  return runtime.alphaTask
}

/**
 * Start the launch/daily check once, when monitoring is enabled. A live
 * hand-off suppresses the automatic check until it is settled.
 * @returns {Promise<void>} After the decision; the check itself keeps running.
 */
export async function considerAlphaAuto() {
  if (runtime.alphaAutoGate || runtime.alphaSessionChecked || runtime.alphaTask || runtime.alphaTransferTask) return
  const ctx = runtime.hostContext
  if (ctx === null) return
  const settings = readSettings(ctx)
  if (!settings.enabled) return
  runtime.alphaAutoGate = true
  try {
    const desktop = await readDesktop()
    if (desktop.currentVersion === null) return
    if (settings.cadence === 'off') return
    const state = await readState()
    if (state.alpha.handoff !== null && typeof state.alpha.handoff === 'object') return
    if (settings.cadence === 'daily' && checkedRecently(state.alpha.lastCheckedAt)) return
    runtime.alphaSessionChecked = true
    void startAlphaCheck(false).then((snapshot) => {
      if (snapshot?.alpha?.phase === 'error') runtime.alphaSessionChecked = false
    }).catch(() => { runtime.alphaSessionChecked = false })
  } finally {
    runtime.alphaAutoGate = false
  }
}

/**
 * User-confirmed download: re-probe the exact version (official first), download
 * it, verify it, and arm the installer that runs after the app exits.
 * @param {string} version - Version the user confirmed.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function doAlphaDownload(version) {
  const desktop = await readDesktop()
  const settings = readSettings(runtime.hostContext)
  runtime.alphaView.prompt = false
  runtime.alphaView.error = null
  try {
    if (!settings.enabled) throw Object.assign(new Error('pre-release monitoring is disabled'), { code: 'alpha' })
    const latest = runtime.alphaView.latest
    if (latest === null || typeof latest !== 'object' || latest.version !== version) {
      throw Object.assign(new Error('confirmation is stale'), { code: 'busy' })
    }
    if (desktop.currentVersion === null || !isNewerVersion(version, desktop.currentVersion)) {
      throw Object.assign(new Error('confirmation is stale'), { code: 'busy' })
    }
    const official = await probeInstaller(officialInstallerUrl(version))
    let candidate
    if (official !== null && (official.size === null || official.size > 0)) {
      candidate = { version, source: 'official', url: officialInstallerUrl(version), size: official.size, sha256: null }
    } else {
      const own = await findOwnInstaller(version)
      if (own === null) throw Object.assign(new Error('this version no longer has an installer'), { code: 'alpha' })
      candidate = own
    }
    runtime.alphaView.latest = { version, source: candidate.source, size: candidate.size }
    runtime.alphaView.phase = 'downloading'
    runtime.alphaView.progress = { received: 0, total: candidate.size, percent: 0 }
    const destination = join(dataDirectory(), 'alpha-installer.exe')
    await rm(destination, { force: true })
    await downloadFile(candidate.url, destination, {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      expectedSize: candidate.size,
      algorithm: candidate.source === 'github' && candidate.sha256 !== null ? 'sha256' : null,
      encoding: 'hex',
      expectedHash: candidate.sha256 ?? null,
      code: 'download',
      verify: candidate.source === 'official' ? verifySignature : null,
      onProgress(state) {
        runtime.alphaView.progress = state
      },
      onVerify() {
        runtime.alphaView.phase = 'verifying'
        runtime.alphaView.progress = null
      },
    })
    await armInstaller(destination, desktopPaths().installDir, version, 'alpha', { source: candidate.source })
    runtime.alphaView.phase = 'armed'
    runtime.alphaView.progress = null
    runtime.alphaView.error = null
  } catch (error) {
    runtime.alphaView.phase = 'error'
    runtime.alphaView.error = asError(error)
    runtime.alphaView.progress = null
  }
  return publish(desktop, await readState())
}

/**
 * @param {string} version - Confirmed version.
 * @returns {Promise<Record<string, unknown>>} The shared in-flight download.
 */
export function startAlphaDownload(version) {
  if (runtime.alphaTransferTask) return runtime.alphaTransferTask
  runtime.alphaTransferTask = doAlphaDownload(version).finally(() => {
    runtime.alphaTransferTask = null
  })
  return runtime.alphaTransferTask
}
