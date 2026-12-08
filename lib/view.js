/**
 * Build the snapshot the client is allowed to see. Installer paths, the waiter
 * log, and the source checkout path stay on the host unless the client needs a
 * path to display or hand to a workspace.
 *
 * @module dsh-update-checker/lib/view
 */

import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { buildBuildPrompt } from './alpha.js'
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
    alphaApplicable: process.platform === 'win32' && facts.currentVersion !== null,
    alpha: alphaSnapshot(facts, stored, settings),
  }
  return structuredClone(runtime.view)
}

/**
 * Build the public alpha snapshot from memory, durable state, and live settings.
 * @param {Awaited<ReturnType<typeof readDesktop>>} facts - Desktop facts.
 * @param {Awaited<ReturnType<typeof readState>>} stored - Durable state.
 * @param {ReturnType<typeof readAlphaSettings>} settings - Live settings.
 * @returns {Record<string, unknown>} The client-facing alpha view.
 */
export function alphaSnapshot(facts, stored, settings) {
  const applicable = process.platform === 'win32' && facts.currentVersion !== null
  const alphaState = stored.alpha ?? emptyAlphaState()
  const handoff = alphaState.handoff
  let workspaceId = null
  let promptText = null
  if (runtime.alphaView.phase === 'ready' && handoff !== null && typeof handoff === 'object') {
    workspaceId = typeof handoff.workspaceId === 'string' ? handoff.workspaceId : null
    promptText = runtime.alphaView.promptText
    if (promptText === null && typeof handoff.version === 'string' && typeof handoff.tag === 'string' && typeof handoff.path === 'string') {
      promptText = buildBuildPrompt({
        version: handoff.version,
        tag: handoff.tag,
        path: handoff.path,
        nodePath: settings.nodePath,
        registry: settings.registry,
        certificateFile: settings.certificateFile,
        signTool: settings.signTool,
        keyContainer: settings.keyContainer,
        signatureCacheDir: settings.signatureCacheDir,
      })
    }
  }
  return {
    applicable,
    enabled: settings.enabled,
    currentVersion: facts.currentVersion,
    path: settings.path,
    keepSource: settings.keepSource,
    phase: applicable ? runtime.alphaView.phase : 'idle',
    latest: runtime.alphaView.latest,
    error: runtime.alphaView.error,
    prompt: applicable && runtime.alphaView.prompt === true,
    checkedAt: alphaState.lastCheckedAt,
    dismissedVersion: alphaState.dismissedVersion,
    workspaceId,
    promptText,
    progress: runtime.alphaView.progress,
    handoff: handoff !== null && typeof handoff === 'object'
      ? {
          version: handoff.version ?? null,
          tag: handoff.tag ?? null,
          at: handoff.at ?? null,
          workspaceId: handoff.workspaceId ?? null,
        }
      : null,
    source: alphaState.source !== null && typeof alphaState.source === 'object'
      ? {
          version: alphaState.source.version ?? null,
          tag: alphaState.source.tag ?? null,
          at: alphaState.source.at ?? null,
          path: alphaState.source.path ?? null,
        }
      : null,
    advanced: {
      nodePath: settings.nodePath,
      registry: settings.registry,
      certificateFile: settings.certificateFile,
      signTool: settings.signTool,
      keyContainer: settings.keyContainer,
      signatureCacheDir: settings.signatureCacheDir,
      deleteInstaller: settings.deleteInstaller,
    },
  }
}
