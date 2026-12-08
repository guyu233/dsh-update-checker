/**
 * HTTPS access for the host. Electron's `net.fetch` uses Chromium's network
 * stack, which follows the Windows proxy configuration; Node's global `fetch`
 * does not. The plugin runs inside the desktop main process, so the Electron
 * bridge is preferred and Node `fetch` remains the fallback for plain Node runs
 * and tests.
 *
 * @module dsh-update-checker/lib/http
 */

import { createRequire } from 'node:module'

/** @type {Promise<((url: string, init?: RequestInit) => Promise<Response>) | null> | null} */
let bridgePromise = null

/**
 * Resolve the desktop network bridge once. `import('electron')` fails outside
 * Electron, which is expected in unit tests. `createRequire` covers the main
 * process paths where the ESM built-in is not exposed.
 * @returns {Promise<((url: string, init?: RequestInit) => Promise<Response>) | null>} The bridge, or null.
 */
function loadBridge() {
  if (bridgePromise === null) {
    bridgePromise = (async () => {
      try {
        let electron
        try {
          electron = await import('electron')
        } catch {
          electron = createRequire(import.meta.url)('electron')
        }
        if (!electron?.net?.fetch) {
          electron = createRequire(import.meta.url)('electron')
        }
        if (electron?.net?.fetch) return (url, init) => electron.net.fetch(url, init)
      } catch { /* plain Node: use the global fetch below */ }
      return null
    })()
  }
  return bridgePromise
}

/**
 * One request through Chromium when available, otherwise Node's fetch.
 * @param {string} url - HTTPS URL.
 * @param {RequestInit} [init] - Fetch options.
 * @returns {Promise<Response>} The response, still unread.
 */
export async function httpFetch(url, init = {}) {
  const bridge = await loadBridge()
  if (bridge !== null) {
    try {
      return await bridge(url, init)
    } catch (bridgeError) {
      try {
        return await fetch(url, init)
      } catch {
        throw bridgeError
      }
    }
  }
  return fetch(url, init)
}

/**
 * One request with an abort deadline and an HTTP status check.
 * @param {string} url - HTTPS URL.
 * @param {number} timeoutMs - Abort deadline.
 * @param {string} [code] - Failure code attached to a non-2xx response.
 * @returns {Promise<Response>} The response, still unread.
 */
export async function fetchChecked(url, timeoutMs, code = 'feed') {
  let response
  try {
    response = await httpFetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
  } catch (error) {
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code })
  }
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { code })
  }
  return response
}
