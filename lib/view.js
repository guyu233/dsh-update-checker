/**
 * Client-facing snapshot: versions, progress, source labels, and safe errors.
 */

import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDirectory, processAlive, runtime } from './core.js'
import { emptyAlphaState, readDesktop, readSettings, readState, writeState } from './config.js'
import { isNewerVersion, compareVersions, releaseKind } from './versions.js'

/**
 * Build the snapshot the client is allowed to see. Installer paths, the waiter
 * log, and local file names stay on the host; the client only needs versions,
 * source labels, sizes, and progress counters.
 *
 */


/**
 * @param {Awaited<ReturnType<typeof readDesktop>>} [desktop] - Facts already read for this call.
 * @param {Awaited<ReturnType<typeof readState>>} [state] - State already read for this call.
 * @returns {Promise<Record<string, unknown>>} The public snapshot.
 */
export async function publish(desktop, state) {
  const ctx = runtime.hostContext
  const facts = desktop ?? await readDesktop()
  const stored = state ?? await readState()
  const settings = readSettings(ctx)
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
    cadence: ctx ? settings.cadence : runtime.view.cadence,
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
 * @param {unknown} candidate - Internal or stored installer candidate.
 * @returns {{version: string, source: string | null, size: number | null, kind: string | null} | null} Public candidate without a URL.
 */
function candidateView(candidate) {
  if (candidate === null || typeof candidate !== 'object' || typeof candidate.version !== 'string') return null
  const kind = typeof candidate.kind === 'string' ? candidate.kind : releaseKind(candidate.version)
  if (kind === null) return null
  return {
    version: candidate.version,
    source: typeof candidate.source === 'string' ? candidate.source : null,
    size: typeof candidate.size === 'number' && Number.isFinite(candidate.size) ? candidate.size : null,
    kind,
  }
}

/**
 * Build the public version-picker snapshot from memory, durable state, and live settings.
 * Only versions, sources, sizes, and waiting state cross the wire; installer URLs
 * and local paths stay on the host.
 * @param {Awaited<ReturnType<typeof readDesktop>>} facts - Desktop facts.
 * @param {Awaited<ReturnType<typeof readState>>} stored - Durable state.
 * @param {ReturnType<typeof readSettings>} settings - Live settings.
 * @returns {Record<string, unknown>} The client-facing installer picker view.
 */
export function alphaSnapshot(facts, stored, settings) {
  const applicable = facts.identified === true && facts.currentVersion !== null
  const alphaState = stored.alpha ?? emptyAlphaState()
  const handoff = alphaState.handoff
  let handoffView = null
  if (handoff !== null && typeof handoff === 'object' && typeof handoff.version === 'string') {
    const installed = facts.currentVersion !== null && !isNewerVersion(handoff.version, facts.currentVersion)
      && !(handoff.reinstall === true && compareVersions(handoff.version, facts.currentVersion) === 0)
    if (!installed) {
      handoffView = {
        version: handoff.version,
        waiting: typeof handoff.pid === 'number' && processAlive(handoff.pid),
      }
    }
  }

  const catalog = Array.isArray(runtime.alphaView.catalog)
    ? runtime.alphaView.catalog.map(candidateView).filter((item) => item !== null)
    : []
  const unofficial = alphaState.unofficialCurrent
  const unofficialCurrent = unofficial !== null && typeof unofficial === 'object'
    && typeof unofficial.version === 'string' && facts.currentVersion !== null
    && compareVersions(unofficial.version, facts.currentVersion) === 0
  const catchUpCandidate = unofficialCurrent
    ? catalog.find((item) => item.source === 'official' && compareVersions(item.version, facts.currentVersion) >= 0) ?? null
    : null
  const officialCatchUp = catchUpCandidate !== null && alphaState.catchUpDismissedVersion !== catchUpCandidate.version
    && handoffView === null
    ? candidateView(catchUpCandidate)
    : null
  const remembered = candidateView(alphaState.latest)
  const latest = catalog[0] ?? candidateView(runtime.alphaView.latest) ?? remembered
  const selected = catalog.find((item) => runtime.alphaView.selected !== null
    && item.version === runtime.alphaView.selected?.version)
    ?? (catalog.length > 0 ? latest : null)
  const sameVersion = selected !== null && facts.currentVersion !== null
    && compareVersions(selected.version, facts.currentVersion) === 0
  const older = selected !== null && facts.currentVersion !== null
    && isNewerVersion(facts.currentVersion, selected.version)
  const installable = selected !== null && facts.currentVersion !== null && !sameVersion
    && catalog.some((item) => item.version === selected.version)
  const missingCurrent = applicable && catalog.length > 0 && facts.currentVersion !== null
    && !catalog.some((item) => compareVersions(item.version, facts.currentVersion) === 0)

  let phase = applicable ? runtime.alphaView.phase : 'idle'
  if (applicable && handoffView !== null) {
    phase = 'armed'
  } else if (applicable && runtime.alphaView.phase !== 'idle' && !['checking', 'downloading', 'verifying', 'error'].includes(phase)) {
    phase = selected === null || sameVersion ? 'current' : 'available'
  }
  return {
    applicable,
    enabled: settings.enabled,
    currentVersion: facts.currentVersion,
    phase,
    latest,
    selected,
    catalog,
    installable,
    older,
    missingCurrent,
    officialCatchUp,
    error: runtime.alphaView.error,
    prompt: applicable && runtime.alphaView.prompt === true && selected !== null
      && (!sameVersion || officialCatchUp !== null),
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
