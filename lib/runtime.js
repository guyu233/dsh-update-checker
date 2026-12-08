/**
 * Mutable state for one loaded copy of the plugin. The desktop keeps a single
 * instance per process, so the state lives in a module-level object instead of
 * being threaded through every function.
 *
 * @module dsh-update-checker/lib/runtime
 */

/**
 * @returns {Record<string, unknown>} A detached copy of the public snapshot.
 */
export function emptyView() {
  return {
    applicable: false,
    channel: null,
    currentVersion: null,
    cadence: 'launch',
    phase: 'idle',
    latest: null,
    progress: null,
    error: null,
    prompt: false,
    attention: false,
    dismissedVersion: null,
    checkedAt: null,
    handoff: null,
    alpha: null,
  }
}

/**
 * @returns {Record<string, unknown>} The in-memory alpha state before any check.
 */
export function emptyAlphaView() {
  return {
    phase: 'idle',
    latest: null,
    error: null,
    prompt: false,
    progress: null,
  }
}

/**
 * @typedef {object} Runtime
 * @property {import('@deepseek-ai/cordis').Context | null} hostContext - Context captured by apply().
 * @property {Record<string, unknown>} activationConfig - Config passed to apply().
 * @property {Record<string, unknown>} view - Snapshot returned to the settings row and the tool.
 * @property {Record<string, unknown>} alphaView - In-memory pre-release check, download, and install state.
 * @property {boolean} sessionChecked - True after this process ran its automatic update check.
 * @property {boolean} alphaSessionChecked - True after this process ran its automatic pre-release check.
 * @property {boolean} autoGate - Synchronous guard for overlapping automatic update checks.
 * @property {boolean} alphaAutoGate - Synchronous guard for overlapping automatic pre-release checks.
 * @property {boolean} alphaSettleGate - Guard for settling a finished pre-release install.
 * @property {Promise<Record<string, unknown>> | null} checkTask - Shared in-flight update check.
 * @property {Promise<Record<string, unknown>> | null} alphaTask - Shared in-flight pre-release check.
 * @property {Promise<Record<string, unknown>> | null} alphaTransferTask - Shared in-flight pre-release download.
 * @property {Promise<Record<string, unknown>> | null} transferTask - Shared in-flight installer transfer.
 */

/** @type {Runtime} */
export const runtime = {
  hostContext: null,
  activationConfig: {},
  view: emptyView(),
  alphaView: emptyAlphaView(),
  sessionChecked: false,
  alphaSessionChecked: false,
  autoGate: false,
  alphaAutoGate: false,
  alphaSettleGate: false,
  checkTask: null,
  alphaTask: null,
  alphaTransferTask: null,
  transferTask: null,
}
