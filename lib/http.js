/**
 * One HTTPS GET with an abort deadline. Callers decide how to interpret the body.
 *
 * @module dsh-update-checker/lib/http
 */

/**
 * @param {string} url - HTTPS URL.
 * @param {number} timeoutMs - Abort deadline.
 * @returns {Promise<Response>} The response, still unread.
 */
export async function fetchChecked(url, timeoutMs) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { code: 'feed' })
  }
  return response
}
