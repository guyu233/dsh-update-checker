/**
 * Network access: the dedicated Electron session with proxy handling, and git.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { GIT_TIMEOUT_MS, runtime } from './core.js'
import { normalizeProxyUrl, readSettings } from './config.js'

/**
 * HTTPS access for the host. Electron's Chromium network stack is preferred:
 * a dedicated in-memory session follows either the Windows system proxy or one
 * explicit proxy address from the settings row. Node's global `fetch` remains
 * the fallback for plain Node runs and tests, where no proxy control exists.
 *
 */


/** In-memory session, so proxy changes never touch the desktop's own session. */
const NETWORK_PARTITION = 'dsh-update-checker-network'

/** @type {Promise<{fetch: (url: string, init?: RequestInit) => Promise<Response>, session: object | null} | null> | null} */
let bridgePromise = null

/** Serializes setProxy changes so two settings cannot race on one session. */
let proxyQueue = Promise.resolve()

/** Key of the proxy currently applied to the dedicated session. */
let appliedProxy = ''

/**
 * @param {string} message - Human-readable reason.
 * @returns {Error & {code: 'proxy'}} A tagged proxy failure.
 */
function proxyFailure(message) {
  return Object.assign(new Error(message), { code: 'proxy' })
}

/**
 * Resolve the desktop network bridge once. A dedicated session keeps the
 * plugin's proxy choice away from the desktop's own requests.
 * @returns {Promise<{fetch: (url: string, init?: RequestInit) => Promise<Response>, session: object | null} | null>} The bridge, or null.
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
        const networkSession = electron?.session?.fromPartition?.(NETWORK_PARTITION)
        if (typeof networkSession?.fetch === 'function') {
          return {
            session: networkSession,
            fetch: (url, init) => networkSession.fetch(url, init),
          }
        }
        if (typeof electron?.net?.fetch === 'function') {
          return { session: null, fetch: (url, init) => electron.net.fetch(url, init) }
        }
      } catch { /* plain Node: use the global fetch below */ }
      return null
    })()
  }
  return bridgePromise
}

/**
 * Apply the saved proxy to the dedicated session. The last key is cached, so a
 * normal request does not call `setProxy` again. Concurrent callers serialize
 * their `setProxy` calls; a config change during a transfer only affects later
 * requests.
 * @param {{setProxy: (config: object) => Promise<void>}} networkSession - Dedicated session.
 * @param {{mode: 'system' | 'custom', url: string}} settings - Proxy settings.
 * @returns {Promise<void>} After the session carries the requested proxy.
 */
async function applyProxy(networkSession, settings) {
  const key = `${settings.mode}|${settings.url}`
  if (key === appliedProxy) return
  const previous = proxyQueue
  const run = (async () => {
    await previous.catch(() => {})
    if (key === appliedProxy) return
    try {
      if (settings.mode === 'custom') {
        const rules = normalizeProxyUrl(settings.url)
        if (rules === '') throw proxyFailure('the download proxy address is empty or invalid')
        await networkSession.setProxy({ mode: 'fixed_servers', proxyRules: rules })
      } else {
        await networkSession.setProxy({ mode: 'system' })
      }
      await networkSession.closeAllConnections?.()
      appliedProxy = key
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'proxy') throw error
      throw proxyFailure(error instanceof Error ? error.message : String(error))
    }
  })()
  proxyQueue = run.catch(() => {})
  await run
}

/**
 * One request through Chromium when available, otherwise Node's `fetch`.
 * Custom proxy mode refuses to fall back to a direct Node connection, because
 * that would silently bypass the address the user selected.
 * @param {string} url - HTTPS URL.
 * @param {RequestInit} [init] - Fetch options.
 * @returns {Promise<Response>} The response, still unread.
 */
export async function httpFetch(url, init = {}) {
  const proxy = readSettings(runtime.hostContext).proxy
  const bridge = await loadBridge()
  if (bridge !== null) {
    if (bridge.session !== null) await applyProxy(bridge.session, proxy)
    else if (proxy.mode === 'custom') {
      throw proxyFailure('a custom download proxy needs the Electron network session')
    }
    try {
      return await bridge.fetch(url, init)
    } catch (error) {
      if (proxy.mode === 'custom') {
        throw proxyFailure(error instanceof Error ? error.message : String(error))
      }
      throw error
    }
  }
  if (proxy.mode === 'custom') throw proxyFailure('a custom download proxy needs the Electron network bridge')
  return fetch(url, init)
}

/**
 * Resolve the Windows proxy for GitHub into a git-compatible URL. Chromium
 * reports values such as `PROXY host:port`, `SOCKS5 host:port`, or `DIRECT`.
 * This lets system mode apply the same route to `git ls-remote`; an empty
 * result means git should keep its own configuration.
 * @returns {Promise<string>} A normalized proxy address, or an empty string.
 */
export async function resolveSystemProxy() {
  const bridge = await loadBridge()
  if (typeof bridge?.session?.resolveProxy !== 'function') return ''
  try {
    await applyProxy(bridge.session, { mode: 'system', url: '' })
    const value = await bridge.session.resolveProxy('https://github.com')
    const first = String(value).split(';')[0].trim()
    const parts = first.split(/\s+/u)
    if (parts.length < 2) return ''
    const scheme = {
      PROXY: 'http',
      HTTPS: 'https',
      SOCKS4: 'socks4',
      SOCKS5: 'socks5',
      SOCKS: 'socks5',
    }[parts[0].toUpperCase()]
    if (!scheme) return ''
    return normalizeProxyUrl(`${scheme}://${parts[1]}`)
  } catch {
    return ''
  }
}

/**
 * One request with an abort deadline and an HTTP status check. A proxy failure
 * keeps its own code so the client can point at the proxy setting.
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
    if (error && typeof error === 'object' && error.code === 'proxy') throw error
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code })
  }
  if (response.status === 407) {
    throw Object.assign(new Error('the proxy requires authentication'), { code: 'proxy' })
  }
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { code })
  }
  return response
}

/**
 * Minimal git runner for reading tag listings. Every command runs without an
 * interactive credential prompt and with a hard timeout, so a broken remote
 * cannot hold the host process open.
 *
 */


/**
 * Resolve git for a desktop process whose PATH may omit Git for Windows.
 * @returns {string} An absolute git.exe when the standard install exists, else `git`.
 */
export function gitExecutable() {
  if (process.platform !== 'win32') return 'git'
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
  for (const root of roots) {
    if (typeof root !== 'string' || root === '') continue
    const candidate = join(root, 'Git', 'cmd', 'git.exe')
    if (existsSync(candidate)) return candidate
  }
  return 'git'
}

/**
 * Run one git command with a timeout and no interactive credential prompt.
 * @param {string[]} args - Arguments after `git`.
 * @param {{code?: string, timeout?: number}} [options] - Failure code and deadline.
 * @returns {Promise<{stdout: string, stderr: string}>} Captured output.
 */
export function runGit(args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(gitExecutable(), args, {
      timeout: options.timeout ?? GIT_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        GIT_ASKPASS: 'echo',
      },
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || error.message || '').trim().split(/\r?\n/u).filter(Boolean).slice(-4).join(' ')
        reject(Object.assign(new Error(detail.slice(0, 300) || 'git command failed'), { code: options.code ?? 'git' }))
        return
      }
      resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

/**
 * @returns {Promise<void>} Resolves when a usable git is on PATH.
 */
export async function ensureGit() {
  try {
    await runGit(['--version'], { timeout: 15_000, code: 'git' })
  } catch {
    throw Object.assign(new Error('git is not available on PATH'), { code: 'git' })
  }
}
