/**
 * Core host primitives: constants, error shape, time checks, paths, and runtime.
 */

import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Constants shared by the host modules. Keeping them in one place avoids the
 * same timeout appearing with two different values in two files.
 *
 */

/** Package name, also used as the service key and the profile entry name. */
export const PACKAGE = 'dsh-update-checker'

/** One automatic-check interval. */
export const DAY_MS = 24 * 60 * 60 * 1000

/** Deadline for reading the small feed document. */
export const FEED_TIMEOUT_MS = 20_000

/** Deadline for the installer transfer. */
export const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000

/** Hard ceiling for an installer, even when the feed omits its size. */
export const MAX_BYTES = 2 * 1024 * 1024 * 1024

/** How long the detached installer waiter waits for the app to quit. */
export const HANDOFF_MINUTES = 30

/** Deadline for an ordinary git command. */
export const GIT_TIMEOUT_MS = 5 * 60 * 1000

/** Deadline for `git ls-remote`. */
export const TAG_TIMEOUT_MS = 30_000

/**
 * Error shape shared by every host module: one line for humans and one small
 * code the client can translate.
 *
 */

/**
 * @param {unknown} error - Any thrown value.
 * @returns {string} A single-line message.
 */
export function describe(error) {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

/**
 * @param {unknown} error - Failure from a check, transfer, or git command.
 * @returns {{code: string, detail: string}} A client-translatable error.
 */
export function asError(error) {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'generic'
  const known = ['feed', 'parse', 'download', 'hash', 'signature', 'install', 'busy', 'config', 'git', 'proxy', 'alpha']
  return { code: known.includes(code) ? code : 'generic', detail: describe(error).slice(0, 300) }
}

/**
 * Small time and process checks shared by the update and alpha flows.
 *
 */


/**
 * @param {string | null | undefined} iso - Previous successful check.
 * @param {number} [now] - Reference time in milliseconds; the current time by default.
 * @returns {boolean} Whether it happened within the last day.
 */
export function checkedRecently(iso, now = Date.now()) {
  if (!iso) return false
  const then = Date.parse(iso)
  return Number.isFinite(then) && now - then < DAY_MS
}

/**
 * @param {number} pid - Waiter process id.
 * @returns {boolean} Whether the process still exists.
 */
export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Filesystem locations owned by the plugin and by the packaged desktop shell.
 * Nothing here is configurable: every path is derived from the running process.
 *
 */


/**
 * @returns {string} Directory for the verified installer, the waiter log, and the small state file.
 */
export function dataDirectory() {
  const root = process.env.LOCALAPPDATA || tmpdir()
  return join(root, PACKAGE)
}

/**
 * @returns {string} Persisted check and dismissal state.
 */
export function statePath() {
  return join(dataDirectory(), 'state.json')
}

/**
 * Paths owned by the packaged desktop shell, not by the Host profile.
 * @returns {{exe: string, updateYaml: string, manifest: string, runtimeManifest: string, settings: string | null, installDir: string}} Candidate files.
 */
export function desktopPaths() {
  const exe = process.execPath
  const resources = join(dirname(exe), 'resources')
  const appData = process.env.APPDATA
  return {
    exe,
    updateYaml: join(resources, 'app-update.yml'),
    manifest: join(resources, 'app.asar', 'package.json'),
    runtimeManifest: join(resources, 'app.asar', 'dsh', 'package.json'),
    settings: appData ? join(appData, '@deepseek-ai', 'dsh-desktop', 'desktop', 'settings.json') : null,
    installDir: dirname(exe),
  }
}

/**
 * Mutable state for one loaded copy of the plugin. The desktop keeps a single
 * instance per process, so the state lives in a module-level object instead of
 * being threaded through every function.
 *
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
    selected: null,
    catalog: [],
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
