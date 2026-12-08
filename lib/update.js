/**
 * The upstream update flow: read the channel feed, compare versions, download
 * and verify the installer, and hand it to the detached waiter. The feed's
 * `stagingPercentage` is copied into the snapshot and otherwise ignored.
 *
 * @module dsh-update-checker/lib/update
 */

import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { FEED_TIMEOUT_MS } from './constants.js'
import { readDesktop } from './desktop.js'
import { asError, describe } from './errors.js'
import { channelFeedUrl, isNewerVersion, parseFeedYaml, selectRelease } from './feed.js'
import { fetchChecked } from './http.js'
import { armInstaller, downloadVerified } from './installer.js'
import { dataDirectory } from './paths.js'
import { runtime } from './runtime.js'
import { readCadence } from './settings.js'
import { readState, writeState } from './state.js'
import { checkedRecently } from './time.js'
import { publish } from './view.js'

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
    const cadence = readCadence(ctx)
    if (cadence === 'off') return
    if (cadence === 'daily') {
      const state = await readState()
      if (checkedRecently(state.lastCheckedAt)) return
    }
    runtime.sessionChecked = true
    void startCheck(false).catch(() => {})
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
