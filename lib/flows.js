/**
 * Update flows: stable feed checks, alpha/rc discovery, downloads, and hand-off settlement.
 */

import { access, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DOWNLOAD_TIMEOUT_MS, FEED_TIMEOUT_MS, TAG_TIMEOUT_MS, asError, checkedRecently, dataDirectory, describe, desktopPaths, processAlive, runtime } from './core.js'
import { gitProxyArgs, gitProxyOptions, readDesktop, readSettings, readState, writeState } from './config.js'
import { OWN_REPO, UPSTREAM_REPO, channelFeedUrl, collectVersions, compareVersions, isNewerVersion, officialInstallerUrls, ownAssetsPageUrl, ownInstallerUrl, ownReleaseApiUrl, ownReleasesApiUrl, parseFeedYaml, parseGithubTagVersions, parseOwnAssets, parseOwnRelease, parseOwnReleaseVersions, releaseKind, selectRelease, upstreamTagsApiUrl } from './versions.js'
import { ensureGit, fetchChecked, httpFetch, resolveSystemProxy, runGit } from './network.js'
import { armInstaller, downloadFile, downloadVerified, verifySignature } from './installer.js'
import { publish } from './view.js'

const RELEASE_API_TIMEOUT_MS = 12_000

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
 * The DSH version installer picker: list every formal, alpha, rc, or other
 * tag from both repositories, probe the official file URL first and the user's
 * GitHub release second, then download and hand the verified installer to the
 * same quit-then-install waiter used by the stable updater.
 *
 * No source checkout and no build session exist on this path.
 *
 */

/** Parallel HEAD probes for the official bin directory. */
const OFFICIAL_PROBE_CONCURRENCY = 8

/** Parallel release-page reads for the user's GitHub channel. */
const OWN_PROBE_CONCURRENCY = 4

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
 * Read tags once through the resolved proxy and, when git's own config might
 * be healthier, retry without the synthetic proxy options. A custom proxy is
 * never bypassed because that would hide the route the user chose.
 * @param {string} repo - HTTPS clone URL.
 * @param {string[]} proxyArgs - `-c` options before the subcommand.
 * @param {boolean} retryWithGitConfig - Allow a second attempt using git's config.
 * @returns {Promise<string>} Raw `ls-remote --tags` stdout.
 */
async function readGitTags(repo, proxyArgs, retryWithGitConfig) {
  const attempts = [proxyArgs]
  if (retryWithGitConfig && proxyArgs.length > 0) attempts.push([])
  let lastError = null
  for (const args of attempts) {
    try {
      return (await runGit([...args, 'ls-remote', '--tags', repo], { timeout: TAG_TIMEOUT_MS, code: 'git' })).stdout
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? Object.assign(new Error('git ls-remote failed'), { code: 'git' })
}

/**
 * Run an async task over a list with a fixed number of workers.
 * @template T, R
 * @param {T[]} items - Input items.
 * @param {number} limit - Maximum concurrent workers.
 * @param {(item: T) => Promise<R>} task - Worker.
 * @returns {Promise<R[]>} Results in input order.
 */
async function mapLimit(items, limit, task) {
  const results = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await task(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/**
 * List every tag version in both repositories. The user's repository is
 * optional; an outage there must not hide the official versions.
 * @returns {Promise<{officialVersions: string[], ownVersions: string[]}>} Descending versions.
 */
async function listVersionChannels() {
  const proxy = readSettings(runtime.hostContext).proxy
  const gitProxy = proxy.mode === 'custom'
    ? gitProxyArgs(proxy)
    : gitProxyOptions(await resolveSystemProxy())
  let upstream = ''
  let own = ''
  let upstreamError = null
  let ownError = null
  let gitReady = true
  try {
    await ensureGit()
  } catch (error) {
    gitReady = false
    upstreamError = error
  }
  if (gitReady) {
    try {
      upstream = await readGitTags(UPSTREAM_REPO, gitProxy, proxy.mode !== 'custom')
    } catch (error) {
      upstreamError = gitProxy.length > 0 && looksLikeProxyFailure(error)
        ? Object.assign(new Error(describe(error)), { code: 'proxy' })
        : error
    }
    try {
      own = await readGitTags(OWN_REPO, gitProxy, proxy.mode !== 'custom')
    } catch (error) {
      ownError = error
    }
  }
  let officialVersions = collectVersions([upstream])
  let ownVersions = collectVersions([own])
  if (officialVersions.length === 0) {
    try {
      const response = await fetchChecked(upstreamTagsApiUrl(), RELEASE_API_TIMEOUT_MS, 'feed')
      officialVersions = parseGithubTagVersions(await response.json())
    } catch (error) {
      if (upstreamError === null) upstreamError = error
    }
  }
  if (ownVersions.length === 0) {
    try {
      const response = await fetchChecked(ownReleasesApiUrl(), RELEASE_API_TIMEOUT_MS, 'feed')
      ownVersions = parseOwnReleaseVersions(await response.json())
    } catch (error) {
      if (ownError === null) ownError = error
    }
  }
  if (officialVersions.length === 0 && ownVersions.length === 0) {
    throw upstreamError ?? ownError ?? Object.assign(new Error('no release tag was published'), { code: 'alpha' })
  }
  return { officialVersions, ownVersions }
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
 * Official bin directory has no index; record only versions whose file exists.
 * @param {string} version - Semantic version.
 * @returns {Promise<{version: string, source: 'official', url: string, size: number | null, sha256: null, kind: string | null} | null>} Official candidate.
 */
async function probeOfficial(version) {
  for (const url of officialInstallerUrls(version)) {
    const probed = await probeInstaller(url)
    if (probed !== null) {
      return { version, source: 'official', url, size: probed.size, sha256: null, kind: releaseKind(version) }
    }
  }
  return null
}

/**
 * The official stable feed can name a build whose tag is not in the mirror.
 * This is optional and ignored when the feed is unavailable.
 * @param {Awaited<ReturnType<typeof readDesktop>>} desktop - Desktop facts.
 * @returns {Promise<{version: string, source: 'official', url: string, size: number | null, sha256: null, kind: string | null} | null>} Feed candidate.
 */
async function officialFeedCandidate(desktop) {
  if (!desktop.applicable || desktop.feedUrl === null || desktop.channel === null) return null
  try {
    const response = await fetchChecked(channelFeedUrl(desktop.feedUrl, desktop.channel), FEED_TIMEOUT_MS)
    const release = selectRelease(parseFeedYaml(await response.text()), desktop.feedUrl)
    return {
      version: release.version,
      source: 'official',
      url: release.url,
      size: release.size,
      sha256: null,
      kind: releaseKind(release.version),
    }
  } catch {
    return null
  }
}

/**
 * Resolve the user's GitHub asset for one version. The release page is
 * authoritative because it carries the exact asset name and SHA-256; the
 * conventional `-unsigned` name is only a fallback when the page is unreadable.
 * @param {string} version - Semantic version.
 * @returns {Promise<{version: string, source: 'github', url: string, size: number | null, sha256: string | null} | null>} The candidate.
 */
async function findOwnInstaller(version) {
  try {
    const response = await fetchChecked(ownReleaseApiUrl(version), RELEASE_API_TIMEOUT_MS, 'feed')
    const parsed = parseOwnRelease(await response.json(), version)
    if (parsed !== null) {
      return {
        version,
        source: 'github',
        url: parsed.url,
        size: parsed.size,
        sha256: parsed.sha256,
      }
    }
  } catch { /* fall through to the expanded-assets page */ }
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
 * Build the complete installer picker: every tag with an existing official
 * file, plus every tag that has a release asset in the user's repository.
 * Official wins whenever both channels carry a version. All versions, including
 * older ones, are listed so the user can deliberately switch or roll back.
 * @param {Awaited<ReturnType<typeof readDesktop>>} desktop - Desktop facts.
 * @returns {Promise<Array<Record<string, unknown>>>} Installer candidates, newest first.
 */
export async function collectInstallers(desktop) {
  const { officialVersions, ownVersions } = await listVersionChannels()
  const installedVersions = desktop.currentVersion === null ? [] : [desktop.currentVersion]
  const allVersions = [...new Set([...officialVersions, ...ownVersions, ...installedVersions])]
  const probeErrors = []
  const officialHits = await mapLimit(allVersions, OFFICIAL_PROBE_CONCURRENCY, async (version) => {
    try {
      return await probeOfficial(version)
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'proxy') throw error
      probeErrors.push(error)
      return null
    }
  })
  const officialMap = new Map(officialHits.filter((item) => item !== null).map((item) => [item.version, item]))
  const githubVersions = [...new Set([...ownVersions, ...installedVersions])]
    .filter((version) => !officialMap.has(version))
  const githubHits = await mapLimit(githubVersions, OWN_PROBE_CONCURRENCY, async (version) => {
    try {
      const candidate = await findOwnInstaller(version)
      return candidate === null ? null : { ...candidate, kind: releaseKind(version) }
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'proxy') throw error
      probeErrors.push(error)
      return null
    }
  })
  const catalog = [...officialMap.values(), ...githubHits.filter((item) => item !== null)]
  const feed = await officialFeedCandidate(desktop)
  if (feed !== null) {
    const existing = catalog.find((item) => item.version === feed.version)
    if (existing === undefined) catalog.push(feed)
    else if (existing.source === 'github') catalog[catalog.indexOf(existing)] = feed
  }
  if (catalog.length === 0 && probeErrors.length > 0) {
    throw probeErrors.find((error) => error && typeof error === 'object' && error.code === 'proxy') ?? probeErrors[0]
  }
  return catalog.sort((left, right) => compareVersions(right.version, left.version))
}

/**
 * Re-check the exact version the user selected. Official wins when it exists;
 * otherwise the user's GitHub release is used and marked unofficial.
 * @param {string} version - Semantic version.
 * @returns {Promise<{version: string, source: 'official' | 'github', url: string, size: number | null, sha256: string | null, kind: string | null} | null>} Candidate.
 */
async function resolveInstaller(version) {
  const official = await probeOfficial(version)
  if (official !== null) return official
  const own = await findOwnInstaller(version)
  return own === null ? null : { ...own, kind: releaseKind(version) }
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
    const sameVersion = compareVersions(handoff.version, desktop.currentVersion) === 0
    const installed = sameVersion && handoff.reinstall === true
      ? typeof handoff.pid !== 'number' || !processAlive(handoff.pid)
      : !isNewerVersion(handoff.version, desktop.currentVersion)
    if (!installed) {
      if (typeof handoff.pid !== 'number' || processAlive(handoff.pid)) return
      const latest = state.alpha.latest
      state.alpha.handoff = null
      delete state.alpha.source
      await writeState(state)
      await rm(join(dataDirectory(), 'alpha-installer.exe'), { force: true }).catch(() => {})
      if (runtime.alphaView.phase === 'armed' || runtime.alphaView.phase === 'idle') {
        const restored = latest !== null && typeof latest === 'object' && latest.version === handoff.version
          ? latest
          : { version: handoff.version, source: handoff.source ?? null, size: null, kind: releaseKind(handoff.version) }
        runtime.alphaView.selected = restored
        if (runtime.alphaView.latest === null) runtime.alphaView.latest = restored
        runtime.alphaView.phase = 'available'
        runtime.alphaView.prompt = false
      }
      return
    }
    state.alpha.handoff = null
    delete state.alpha.source
    if (handoff.version === desktop.currentVersion && handoff.source === 'github') {
      state.alpha.unofficialCurrent = {
        version: handoff.version,
        source: 'github',
        observedAt: new Date().toISOString(),
      }
    } else if (handoff.version === desktop.currentVersion && handoff.source === 'official') {
      state.alpha.unofficialCurrent = null
      state.alpha.catchUpDismissedVersion = null
    } else if (state.alpha.unofficialCurrent !== null
      && typeof state.alpha.unofficialCurrent === 'object'
      && state.alpha.unofficialCurrent.version !== desktop.currentVersion) {
      state.alpha.unofficialCurrent = null
    }
    await writeState(state)
    const settings = readSettings(runtime.hostContext)
    if (settings.deleteInstaller) {
      await rm(join(dataDirectory(), 'alpha-installer.exe'), { force: true }).catch(() => {})
    }
    runtime.alphaView.phase = 'current'
    runtime.alphaView.prompt = false
    runtime.alphaView.progress = null
    runtime.alphaView.latest = null
    runtime.alphaView.selected = null
  } catch (error) {
    runtime.alphaView.error = asError(error)
  } finally {
    runtime.alphaSettleGate = false
  }
}

/**
 * Read both tag lists, build the full installer catalog, and compare the
 * newest installable version with the installed build.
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
    const catalog = await collectInstallers(desktop)
    runtime.alphaView.catalog = catalog
    const newest = catalog[0] ?? null
    runtime.alphaView.latest = newest
    const previous = runtime.alphaView.selected
    runtime.alphaView.selected = catalog.find((item) => previous !== null && item.version === previous.version) ?? newest
    runtime.alphaView.phase = catalog.length === 0 ? 'current' : 'available'
    const fresh = await readState()
    const settings = readSettings(runtime.hostContext)
    const checkedAt = new Date().toISOString()
    const currentEntry = catalog.find((item) => compareVersions(item.version, desktop.currentVersion) === 0)
    const observed = fresh.alpha.unofficialCurrent
    if (currentEntry?.source === 'github') {
      if (observed === null || typeof observed !== 'object' || observed.version !== desktop.currentVersion) {
        fresh.alpha.unofficialCurrent = {
          version: desktop.currentVersion,
          source: 'github',
          observedAt: checkedAt,
        }
      }
    } else if (observed !== null && typeof observed === 'object' && observed.version !== desktop.currentVersion) {
      fresh.alpha.unofficialCurrent = null
    }
    const unofficial = fresh.alpha.unofficialCurrent
    const unofficialCurrent = unofficial !== null && typeof unofficial === 'object'
      && unofficial.version === desktop.currentVersion
    const catchUp = unofficialCurrent
      ? catalog.find((item) => item.source === 'official' && compareVersions(item.version, desktop.currentVersion) >= 0) ?? null
      : null
    const normalPrompt = newest !== null
      && isNewerVersion(newest.version, desktop.currentVersion)
      && fresh.alpha.dismissedVersion !== newest.version
    const catchUpPrompt = catchUp !== null && fresh.alpha.catchUpDismissedVersion !== catchUp.version
    runtime.alphaView.prompt = (manual || settings.enabled === true) && (normalPrompt || catchUpPrompt)
    fresh.alpha.lastCheckedAt = checkedAt
    fresh.alpha.latest = newest === null
      ? null
      : { version: newest.version, source: newest.source, size: newest.size, kind: newest.kind }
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
  runtime.alphaView.prompt = false
  runtime.alphaView.error = null
  try {
    if (desktop.currentVersion === null) throw Object.assign(new Error('the installed desktop version is unknown'), { code: 'alpha' })
    const entry = runtime.alphaView.catalog.find((item) => item.version === version)
    if (entry === undefined) throw Object.assign(new Error('confirmation is stale'), { code: 'busy' })
    const state = await readState()
    const unofficial = state.alpha.unofficialCurrent
    const catchUp = compareVersions(version, desktop.currentVersion) === 0
      && entry.source === 'official'
      && unofficial !== null && typeof unofficial === 'object'
      && typeof unofficial.version === 'string'
      && compareVersions(unofficial.version, desktop.currentVersion) === 0
    if (compareVersions(version, desktop.currentVersion) === 0 && !catchUp) {
      throw Object.assign(new Error('this version is already installed'), { code: 'busy' })
    }
    const candidate = await resolveInstaller(version)
    if (candidate === null) throw Object.assign(new Error('this version no longer has an installer'), { code: 'alpha' })
    runtime.alphaView.selected = candidate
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
    await armInstaller(destination, desktopPaths().installDir, version, 'alpha', { source: candidate.source, reinstall: catchUp })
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
