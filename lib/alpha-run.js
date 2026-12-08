/**
 * The alpha channel: read the upstream tags, compare the newest `-alpha.N`
 * build with the installed version, clone the tagged source on confirmation,
 * and hand a build prompt to a fresh workspace session. Building, signing, and
 * installing stay outside the plugin.
 *
 * @module dsh-update-checker/lib/alpha-run
 */

import { ALPHA_REPO, buildBuildPrompt, checkSourcePath, parseTagRefs, selectNewestAlpha } from './alpha.js'
import { TAG_TIMEOUT_MS } from './constants.js'
import { readDesktop } from './desktop.js'
import { asError } from './errors.js'
import { compareVersions, isNewerVersion } from './feed.js'
import { ensureGit, purgeAlphaSource, runGit, syncAlphaSource } from './git.js'
import { dataDirectory, desktopPaths } from './paths.js'
import { runtime } from './runtime.js'
import { readAlphaSettings } from './settings.js'
import { readState, writeState } from './state.js'
import { checkedRecently } from './time.js'
import { publish } from './view.js'

/**
 * Read the newest alpha tag from the upstream repository.
 * @returns {Promise<{tag: string, version: string, commit: string}>} The newest alpha tag.
 */
export async function listAlphaRelease() {
  await ensureGit()
  const { stdout } = await runGit(['ls-remote', '--tags', ALPHA_REPO], { timeout: TAG_TIMEOUT_MS, code: 'git' })
  const release = selectNewestAlpha(parseTagRefs(stdout))
  if (release === null) throw Object.assign(new Error('upstream publishes no alpha tag yet'), { code: 'alpha' })
  return release
}

/**
 * @param {ReturnType<typeof readAlphaSettings>} settings - Live settings.
 * @returns {string} The accepted absolute source directory.
 */
export function alphaSourcePath(settings) {
  const checked = checkSourcePath(settings.path, [desktopPaths().installDir, dataDirectory()])
  if (!checked.ok) throw Object.assign(new Error(`source directory rejected: ${checked.reason}`), { code: 'path' })
  return checked.path
}

/**
 * Clear a finished hand-off: once the installed version equals the built tag,
 * either purge the source or just drop the marker.
 * @returns {Promise<void>} After the durable state settles.
 */
export async function settleAlpha() {
  if (runtime.alphaSettleGate || runtime.hostContext === null) return
  runtime.alphaSettleGate = true
  try {
    const state = await readState()
    const handoff = state.alpha.handoff
    const source = state.alpha.source
    const version = typeof handoff?.version === 'string'
      ? handoff.version
      : (typeof source?.version === 'string' ? source.version : null)
    if (version === null) return
    const desktop = await readDesktop()
    if (desktop.currentVersion === null) return
    let equal = false
    try {
      equal = compareVersions(version, desktop.currentVersion) === 0
    } catch {
      return
    }
    if (!equal) return
    const settings = readAlphaSettings(runtime.hostContext)
    if (settings.deleteSource) {
      const path = typeof handoff?.path === 'string' && handoff.path !== '' ? handoff.path : source?.path
      if (typeof path === 'string' && path !== '') {
        try {
          await purgeAlphaSource(path)
        } catch (error) {
          runtime.alphaView.error = asError(error)
          return
        }
      }
      state.alpha.source = null
    }
    state.alpha.handoff = null
    await writeState(state)
    if (runtime.alphaView.phase === 'ready' || runtime.alphaView.phase === 'handed') {
      runtime.alphaView.phase = 'current'
      runtime.alphaView.prompt = false
      runtime.alphaView.promptText = null
      runtime.alphaView.workspaceId = null
      runtime.alphaView.progress = null
    }
  } catch (error) {
    runtime.alphaView.error = asError(error)
  } finally {
    runtime.alphaSettleGate = false
  }
}

/**
 * Read the upstream alpha tags and compare them with the installed version.
 * @param {boolean} manual - Whether the user asked, which may reopen a skipped prompt.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function doAlphaCheck(manual) {
  if (runtime.alphaTransferTask) return publish()
  const desktop = await readDesktop()
  runtime.alphaView.phase = 'checking'
  runtime.alphaView.error = null
  runtime.alphaView.progress = null
  try {
    if (desktop.currentVersion === null) throw Object.assign(new Error('the installed desktop version is unknown'), { code: 'alpha' })
    const release = await listAlphaRelease()
    runtime.alphaView.latest = { version: release.version, tag: release.tag }
    const newer = isNewerVersion(release.version, desktop.currentVersion)
    runtime.alphaView.phase = newer ? 'available' : 'current'
    const fresh = await readState()
    runtime.alphaView.prompt = newer && (manual || fresh.alpha.dismissedVersion !== release.version)
    fresh.alpha.lastCheckedAt = new Date().toISOString()
    fresh.alpha.latest = { ...runtime.alphaView.latest }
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
 * @returns {Promise<Record<string, unknown>>} The shared in-flight alpha check.
 */
export function startAlphaCheck(manual) {
  if (runtime.alphaTask) return runtime.alphaTask
  runtime.alphaTask = doAlphaCheck(manual).finally(() => {
    runtime.alphaTask = null
  })
  return runtime.alphaTask
}

/**
 * Start the launch/daily alpha check once, when monitoring is enabled.
 * @returns {Promise<void>} After the decision; the check itself keeps running.
 */
export async function considerAlphaAuto() {
  if (runtime.alphaAutoGate || runtime.alphaSessionChecked || runtime.alphaTask || runtime.alphaTransferTask) return
  const ctx = runtime.hostContext
  if (ctx === null) return
  const settings = readAlphaSettings(ctx)
  if (!settings.enabled) return
  runtime.alphaAutoGate = true
  try {
    const desktop = await readDesktop()
    if (desktop.currentVersion === null) return
    if (settings.cadence === 'off') return
    if (settings.cadence === 'daily') {
      const state = await readState()
      if (checkedRecently(state.alpha.lastCheckedAt)) return
    }
    runtime.alphaSessionChecked = true
    void startAlphaCheck(false).catch(() => {})
  } finally {
    runtime.alphaAutoGate = false
  }
}

/**
 * User-confirmed alpha build: sync the source, register the workspace, and
 * prepare the prompt the client is going to place in a fresh session.
 * @param {string} version - Version the user confirmed.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function doAlphaStart(version) {
  const desktop = await readDesktop()
  const settings = readAlphaSettings(runtime.hostContext)
  runtime.alphaView.prompt = false
  runtime.alphaView.error = null
  try {
    if (!settings.enabled) throw Object.assign(new Error('alpha monitoring is disabled'), { code: 'alpha' })
    const latest = runtime.alphaView.latest
    if (latest === null || typeof latest !== 'object' || latest.version !== version) {
      throw Object.assign(new Error('confirmation is stale'), { code: 'busy' })
    }
    if (desktop.currentVersion === null || !isNewerVersion(version, desktop.currentVersion)) {
      throw Object.assign(new Error('confirmation is stale'), { code: 'busy' })
    }
    const path = alphaSourcePath(settings)
    runtime.alphaView.phase = 'cloning'
    runtime.alphaView.progress = { step: 'clone' }
    await syncAlphaSource(latest.tag, path, (step) => {
      runtime.alphaView.progress = { step }
    })
    const registry = runtime.hostContext?.workspaceRegistry
    if (!registry) throw Object.assign(new Error('workspace registry is unavailable'), { code: 'alpha' })
    const workspace = await registry.create(path, `deepseek-harness ${version}`)
    const promptText = buildBuildPrompt({
      version,
      tag: latest.tag,
      path,
      nodePath: settings.nodePath,
      registry: settings.registry,
      certificateFile: settings.certificateFile,
      signTool: settings.signTool,
      keyContainer: settings.keyContainer,
      signatureCacheDir: settings.signatureCacheDir,
    })
    const state = await readState()
    const at = new Date().toISOString()
    state.alpha.handoff = { version, tag: latest.tag, path, workspaceId: String(workspace.id), at }
    state.alpha.source = { version, tag: latest.tag, path, at }
    await writeState(state)
    runtime.alphaView.phase = 'ready'
    runtime.alphaView.workspaceId = String(workspace.id)
    runtime.alphaView.promptText = promptText
    runtime.alphaView.progress = null
    runtime.alphaSettleGate = false
  } catch (error) {
    runtime.alphaView.phase = 'error'
    runtime.alphaView.error = asError(error)
    runtime.alphaView.progress = null
  }
  return publish(desktop, await readState())
}

/**
 * @param {string} version - Confirmed version.
 * @returns {Promise<Record<string, unknown>>} The in-flight transfer, if one is already running.
 */
export function startAlphaStart(version) {
  if (runtime.alphaTransferTask) return runtime.alphaTransferTask
  runtime.alphaTransferTask = doAlphaStart(version).finally(() => {
    runtime.alphaTransferTask = null
  })
  return runtime.alphaTransferTask
}
