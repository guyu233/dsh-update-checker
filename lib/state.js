/**
 * Durable state kept under the plugin data directory. The file is small and
 * replaced atomically; a broken or missing file is treated as empty.
 *
 * @module dsh-update-checker/lib/state
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDirectory, statePath } from './paths.js'

/**
 * @returns {Record<string, unknown>} The alpha half of the durable state.
 */
export function emptyAlphaState() {
  return {
    lastCheckedAt: null,
    dismissedVersion: null,
    latest: null,
    handoff: null,
  }
}

/**
 * @returns {Promise<{lastCheckedAt: string | null, dismissedVersion: string | null, handoff: Record<string, unknown> | null, alpha: Record<string, unknown>}>} Stored state.
 */
export async function readState() {
  try {
    const raw = JSON.parse(await readFile(statePath(), 'utf8'))
    const handoff = raw?.handoff
    const alpha = raw?.alpha !== null && typeof raw?.alpha === 'object' && !Array.isArray(raw.alpha)
      ? { ...emptyAlphaState(), ...raw.alpha }
      : emptyAlphaState()
    delete alpha.source
    return {
      lastCheckedAt: typeof raw?.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      dismissedVersion: typeof raw?.dismissedVersion === 'string' ? raw.dismissedVersion : null,
      handoff: handoff !== null && typeof handoff === 'object' ? handoff : null,
      alpha,
    }
  } catch {
    return { lastCheckedAt: null, dismissedVersion: null, handoff: null, alpha: emptyAlphaState() }
  }
}

/**
 * @param {Record<string, unknown>} next - Complete state document.
 * @returns {Promise<void>} After the document is replaced.
 */
export async function writeState(next) {
  const directory = dataDirectory()
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `state.${process.pid}.tmp`)
  await writeFile(temporary, JSON.stringify(next), 'utf8')
  await rename(temporary, statePath())
}
