/**
 * Build the snapshot the client is allowed to see. Installer paths, the waiter
 * log, and local file names stay on the host; the client only needs versions,
 * source labels, sizes, and progress counters.
 *
 * @module dsh-update-checker/lib/view
 */

import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readDesktop } from './desktop.js'
import { isNewerVersion } from './feed.js'
import { dataDirectory } from './paths.js'
import { runtime } from './runtime.js'
import { readAlphaSettings, readCadence } from './settings.js'
import { emptyAlphaState, readState, writeState } from './state.js'
import { processAlive } from './time.js'

/**
 * @param {Awaited<ReturnType<typeof readDesktop>>} [desktop] - Facts already read for this call.
 * @param {Awaited<ReturnType<typeof readState>>} [state] - State already read for this call.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function publish(desktop, state) {
  const ctx = runtime.hostContext
  const facts = desktop ?? await readDesktop()
  const stored = state ?? await readState()
  const settings = readAlphaSettings(ctx)
  const handoff = stored.handoff
  let handoffView = null
  if (handoff && typeof handoff.version === 'string') {
    const installed = facts.currentVersion !== null && !isNewerVersion(handoff.version, facts.currentVersion)
    if (installed) {
      stored.handoff = null
      await writeState(stored).catch(() => {})
      if (settings.deleteInstaller) await rm(join(dataDirectory(), 'installer.exe'), { force: true }).catch(() => {})
    } else {
      handoffView = {
        version: handoff.version,
        waiting: typeof handoff.pid === 'number' && processAlive(handoff.pid),
      }
    }
  }
  runtime.view = {
    applicable: facts.applicable,
    channel: facts.channel,
    currentVersion: facts.currentVersion,
    cadence: ctx ? readCadence(ctx) : runtime.view.cadence,
    phase: runtime.view.phase,
    latest: runtime.view.latest,
    progress: runtime.view.progress,
    error: runtime.view.error,
    prompt: runtime.view.prompt === true,
    attention: runtime.view.attention === true,
    dismissedVersion: stored.dismissedVersion,
    checkedAt: stored.lastCheckedAt,
    handoff: handoffView,
    alpha: alphaSnapshot(facts, stored, settings),
  }
  return structuredClone(runtime.view)
}

/**
 * Build the public pre-release snapshot from memory, durable state, and live settings.
 * Only the installer source, size, and waiting state cross the wire; local paths
 * and the installer file name stay on the host.
 * @param {Awaited<ReturnType<typeof readDesktop>>} facts - Desktop facts.
 * @param {Awaited<ReturnType<typeof readState>>} stored - Durable state.
 * @param {ReturnType<typeof readAlphaSettings>} settings - Live settings.
 * @returns {Record<string, unknown>} The client-facing pre-release view.
 */
export function alphaSnapshot(facts, stored, settings) {
  const applicable = facts.applicable === true && facts.currentVersion !== null
  const alphaState = stored.alpha ?? emptyAlphaState()
  const handoff = alphaState.handoff
  let handoffView = null
  if (handoff !== null && typeof handoff === 'object' && typeof handoff.version === 'string') {
    const installed = facts.currentVersion !== null && !isNewerVersion(handoff.version, facts.currentVersion)
    if (!installed) {
      handoffView = {
        version: handoff.version,
        waiting: typeof handoff.pid === 'number' && processAlive(handoff.pid),
      }
    }
  }
  let latest = runtime.alphaView.latest
  if (latest !== null && typeof latest === 'object' && typeof latest.version === 'string'
    && facts.currentVersion !== null && !isNewerVersion(latest.version, facts.currentVersion)) {
    latest = null
  }
  const phase = applicable
    ? (handoffView === null ? (latest === null && runtime.alphaView.phase === 'available' ? 'current' : runtime.alphaView.phase) : 'armed')
    : 'idle'
  return {
    applicable,
    enabled: settings.enabled,
    currentVersion: facts.currentVersion,
    phase,
    latest,
    error: runtime.alphaView.error,
    prompt: applicable && runtime.alphaView.prompt === true,
    checkedAt: alphaState.lastCheckedAt,
    dismissedVersion: alphaState.dismissedVersion,
    progress: runtime.alphaView.progress,
    handoff: handoffView,
    advanced: {
      deleteInstaller: settings.deleteInstaller,
      proxyMode: settings.proxy?.mode ?? 'system',
      proxyUrl: settings.proxy?.url ?? '',
    },
  }
}
