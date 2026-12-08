/**
 * Error shape shared by every host module: one line for humans and one small
 * code the client can translate.
 *
 * @module dsh-update-checker/lib/errors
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
  const known = ['feed', 'parse', 'download', 'hash', 'signature', 'install', 'busy', 'config', 'git', 'path', 'clone', 'sync', 'cleanup', 'alpha']
  return { code: known.includes(code) ? code : 'generic', detail: describe(error).slice(0, 300) }
}
