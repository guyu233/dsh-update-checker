/**
 * Local configuration: proxy validation, profile settings, durable state, and desktop facts.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PACKAGE, describe, runtime, dataDirectory, statePath, desktopPaths } from './core.js'
import { parseFeedYaml } from './versions.js'

/**
 * Proxy settings for the plugin's own network requests. The setting has two
 * modes: follow the Windows system proxy (the desktop default), or send every
 * plugin request through one explicit HTTP/HTTPS/SOCKS proxy.
 *
 * The stored form is deliberately narrow: no credentials, no path, and an
 * explicit port. That keeps Electron's `proxyRules` and git's `http.proxy`
 * values interchangeable and avoids leaking a password into a profile file.
 *
 */

/** Modes accepted by the settings row. */
export const PROXY_MODES = ['system', 'custom']

/** Schemes that a custom proxy may use. */
const PROXY_SCHEMES = new Map([
  ['http:', 'http'],
  ['https:', 'https'],
  ['socks4:', 'socks4'],
  ['socks5:', 'socks5'],
  ['socks5h:', 'socks5'],
])

/**
 * @param {unknown} value - Candidate mode.
 * @returns {'system' | 'custom' | null} The accepted mode, or null.
 */
export function validProxyMode(value) {
  return value === 'system' || value === 'custom' ? value : null
}

/**
 * @param {unknown} value - Candidate mode.
 * @returns {'system' | 'custom'} A usable mode; anything unrecognized means system.
 */
export function normalizeProxyMode(value) {
  return value === 'custom' ? 'custom' : 'system'
}

/**
 * Normalize a proxy address into `scheme://host:port`. A missing scheme means
 * HTTP, so `127.0.0.1:7890` becomes `http://127.0.0.1:7890`. An empty string is
 * allowed and means "not configured"; an invalid value also returns empty.
 * @param {unknown} value - Candidate address.
 * @returns {string} The normalized address, or an empty string.
 */
export function normalizeProxyUrl(value) {
  if (typeof value !== 'string') return ''
  let text = value.trim()
  if (text === '') return ''
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) text = `http://${text}`
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    return ''
  }
  const scheme = PROXY_SCHEMES.get(parsed.protocol.toLowerCase())
  if (scheme === undefined) return ''
  if (parsed.hostname === '' || parsed.port === '') return ''
  if (parsed.username !== '' || parsed.password !== '') return ''
  if (parsed.pathname !== '' && parsed.pathname !== '/') return ''
  if (parsed.search !== '' || parsed.hash !== '') return ''
  return `${scheme}://${parsed.host}`
}

/**
 * Validate a user-typed address and return the stored form.
 * @param {unknown} value - Candidate address.
 * @returns {string | null} The normalized address, or null when non-empty and invalid.
 */
export function checkedProxyUrl(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return ''
  const normalized = normalizeProxyUrl(text)
  return normalized === '' ? null : normalized
}

/**
 * Git's own proxy configuration is separate from Electron's. A custom setting
 * is passed as `-c http.proxy=...` / `-c https.proxy=...`; system mode resolves
 * the Windows proxy separately and passes it through the same options.
 * @param {{mode: 'system' | 'custom', url: string} | null | undefined} proxy - Proxy settings.
 * @returns {string[]} Options that must precede the git subcommand.
 */
export function gitProxyArgs(proxy) {
  if (!proxy || proxy.mode !== 'custom') return []
  return gitProxyOptions(proxy.url)
}

/**
 * @param {string} url - Normalized proxy address, or an empty string.
 * @returns {string[]} Git options for that address.
 */
export function gitProxyOptions(url) {
  if (typeof url !== 'string' || url === '') return []
  return ['-c', `http.proxy=${url}`, '-c', `https.proxy=${url}`]
}

/**
 * Read and write the plugin's profile configuration. Reads prefer the saved
 * profile entry and fall back to the live activation refs; writes go through
 * `configEditor` so the desktop persists them like any other plugin setting.
 *
 */


/**
 * @param {string} value - Candidate cadence.
 * @returns {'launch' | 'daily' | 'off' | null} The accepted value, or null.
 */
export function normalizeCadence(value) {
  return value === 'launch' || value === 'daily' || value === 'off' ? value : null
}

/**
 * Read the complete plugin settings in one profile lookup. A missing or broken
 * profile falls back to the activation config and then to the defaults.
 * @param {import('@deepseek-ai/cordis').Context | null} ctx - Host context.
 * @returns {{cadence: 'launch' | 'daily' | 'off', enabled: boolean, deleteInstaller: boolean, proxy: {mode: 'system' | 'custom', url: string}}} Settings.
 */
export function readSettings(ctx) {
  let entryConfig = {}
  try {
    entryConfig = ctx?.configEditor.entries().find((candidate) => candidate?.options?.name === PACKAGE)?.options?.config ?? {}
  } catch { /* fall back to activation refs */ }
  const live = runtime.activationConfig ?? {}
  const plain = unwrapLive(live)
  const root = plain !== null && typeof plain === 'object' && !Array.isArray(plain) ? plain : {}
  const sourceEntry = entryConfig.source !== null && typeof entryConfig.source === 'object' ? entryConfig.source : {}
  const sourceLiveRaw = unwrapLive(root.source)
  const sourceLive = sourceLiveRaw !== null && typeof sourceLiveRaw === 'object' ? sourceLiveRaw : {}
  const proxyEntry = entryConfig.proxy !== null && typeof entryConfig.proxy === 'object' ? entryConfig.proxy : {}
  const proxyLiveRaw = unwrapLive(root.proxy)
  const proxyLive = proxyLiveRaw !== null && typeof proxyLiveRaw === 'object' ? proxyLiveRaw : {}
  const pick = (fromEntry, fromLive, fallback) => {
    const saved = unwrapLive(fromEntry)
    if (saved !== undefined && saved !== null) return saved
    const liveValue = unwrapLive(fromLive)
    if (liveValue !== undefined && liveValue !== null) return liveValue
    return fallback
  }
  const flag = (input, fallback = false) => (typeof input === 'boolean' ? input : fallback)
  return {
    cadence: normalizeCadence(pick(entryConfig.cadence, root.cadence)) ?? 'launch',
    enabled: flag(pick(entryConfig.alphaEnabled, root.alphaEnabled)),
    deleteInstaller: flag(pick(sourceEntry.deleteInstaller, sourceLive.deleteInstaller)),
    proxy: {
      mode: normalizeProxyMode(pick(proxyEntry.mode, proxyLive.mode, 'system')),
      url: normalizeProxyUrl(pick(proxyEntry.url, proxyLive.url, '')),
    },
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {'launch' | 'daily' | 'off'} The live cadence.
 */
export function readCadence(ctx) {
  return readSettings(ctx).cadence
}

/**
 * Read one live config field: a volatile ref during activation, a plain value after a save.
 * @param {unknown} value - Candidate.
 * @returns {unknown} The underlying value, or undefined.
 */
export function unwrapLive(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  return value
}

/**
 * Current download-proxy settings. `system` means Chromium's system proxy
 * resolution; `custom` means every plugin request goes through `url`.
 * @param {import('@deepseek-ai/cordis').Context | null} ctx - Host context.
 * @returns {{mode: 'system' | 'custom', url: string}} Proxy settings.
 */
export function readProxySettings(ctx) {
  return readSettings(ctx).proxy
}

/**
 * Current pre-release settings, from the profile entry first and the activation refs second.
 * Legacy source and toolchain fields are ignored; they are kept in old profiles only
 * so an upgrade does not have to rewrite them.
 * @param {import('@deepseek-ai/cordis').Context | null} ctx - Host context.
 * @returns {{enabled: boolean, cadence: 'launch' | 'daily' | 'off', deleteInstaller: boolean, proxy: {mode: 'system' | 'custom', url: string}}} Settings.
 */
export function readAlphaSettings(ctx) {
  const settings = readSettings(ctx)
  return { enabled: settings.enabled, cadence: settings.cadence, deleteInstaller: settings.deleteInstaller, proxy: settings.proxy }
}

/**
 * Save a partial configuration through the profile editor.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {Record<string, unknown>} patch - Top-level keys, with `source` merged one level deep.
 * @returns {Promise<void>} After the profile accepts the write.
 */
export async function saveConfig(ctx, patch) {
  const entry = ctx.fiber?.entry ?? ctx.configEditor.entries().find((candidate) => candidate?.options?.name === PACKAGE)
  if (entry === undefined || entry === null) throw Object.assign(new Error('configuration cannot be saved'), { code: 'config' })
  await ctx.configEditor.edit(entry, (current) => {
    const next = { ...(current ?? {}) }
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'source' || key === 'proxy') next[key] = { ...(next[key] ?? {}), ...value }
      else next[key] = value
    }
    return next
  })
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {'launch' | 'daily' | 'off'} cadence - Requested cadence.
 * @returns {Promise<void>} After the profile accepts the volatile write.
 */
export async function saveCadence(ctx, cadence) {
  await saveConfig(ctx, { cadence })
}

/**
 * Persist the pre-release switch and post-install cleanup choice.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {Record<string, unknown>} args - Endpoint arguments in client spelling.
 * @returns {Promise<void>} After the profile accepts the write.
 */
export async function saveAlphaConfig(ctx, args) {
  const patch = {}
  if (typeof args?.enabled === 'boolean') patch.alphaEnabled = args.enabled
  if (typeof args?.deleteInstaller === 'boolean') patch.source = { deleteInstaller: args.deleteInstaller }
  if (args?.proxyMode !== undefined) {
    const mode = validProxyMode(args.proxyMode)
    if (mode === null) throw Object.assign(new Error('proxy mode must be system or custom'), { code: 'config' })
    patch.proxy = { ...(patch.proxy ?? {}), mode }
  }
  if (args?.proxyUrl !== undefined) {
    const url = checkedProxyUrl(args.proxyUrl)
    if (url === null) throw Object.assign(new Error('proxy address must be scheme://host:port without credentials'), { code: 'config' })
    patch.proxy = { ...(patch.proxy ?? {}), url }
  }
  if (Object.keys(patch).length === 0) return
  await saveConfig(ctx, patch)
}

/**
 * Durable state kept under the plugin data directory. The file is small and
 * replaced atomically; a broken or missing file is treated as empty.
 *
 */


/**
 * @returns {Record<string, unknown>} The alpha half of the durable state.
 */
export function emptyAlphaState() {
  return {
    lastCheckedAt: null,
    dismissedVersion: null,
    catchUpDismissedVersion: null,
    unofficialCurrent: null,
    latest: null,
    handoff: null,
  }
}

let stateCache = null
let stateCacheAt = 0
const STATE_CACHE_MS = 30_000

/**
 * @returns {Promise<{lastCheckedAt: string | null, dismissedVersion: string | null, handoff: Record<string, unknown> | null, alpha: Record<string, unknown>}>} Stored state.
 */
export async function readState() {
  if (stateCache !== null && Date.now() - stateCacheAt < STATE_CACHE_MS) return structuredClone(stateCache)
  let state
  try {
    const raw = JSON.parse(await readFile(statePath(), 'utf8'))
    const handoff = raw?.handoff
    const alpha = raw?.alpha !== null && typeof raw?.alpha === 'object' && !Array.isArray(raw.alpha)
      ? { ...emptyAlphaState(), ...raw.alpha }
      : emptyAlphaState()
    delete alpha.source
    state = {
      lastCheckedAt: typeof raw?.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      dismissedVersion: typeof raw?.dismissedVersion === 'string' ? raw.dismissedVersion : null,
      handoff: handoff !== null && typeof handoff === 'object' ? handoff : null,
      alpha,
    }
  } catch {
    state = { lastCheckedAt: null, dismissedVersion: null, handoff: null, alpha: emptyAlphaState() }
  }
  stateCache = state
  stateCacheAt = Date.now()
  return structuredClone(state)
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
  stateCache = structuredClone(next)
  stateCacheAt = Date.now()
}

/**
 * Read the installed desktop identity and the channel the shell is actually using.
 * Only the packaged desktop can answer; a Host profile without the shell reports
 * `applicable: false` and the settings row stays hidden.
 *
 */

let desktopCache = null
let desktopCacheAt = 0
const DESKTOP_CACHE_MS = 30_000

/**
 * @returns {Promise<{applicable: boolean, identified: boolean, channel: string | null, currentVersion: string | null, feedUrl: string | null, installDir: string, reason: string | null}>} Desktop facts.
 */
export async function readDesktop() {
  if (desktopCache !== null && Date.now() - desktopCacheAt < DESKTOP_CACHE_MS) return structuredClone(desktopCache)
  const facts = await readDesktopUncached()
  desktopCache = facts
  desktopCacheAt = Date.now()
  return structuredClone(facts)
}

/** Drop the desktop cache; used by tests that rewrite a fake install tree. */
export function clearDesktopCache() {
  desktopCache = null
  desktopCacheAt = 0
}

/**
 * @returns {Promise<{applicable: boolean, identified: boolean, channel: string | null, currentVersion: string | null, feedUrl: string | null, installDir: string, reason: string | null}>} Desktop facts, straight from disk.
 */
async function readDesktopUncached() {
  const paths = desktopPaths()
  const facts = (overrides) => ({
    applicable: false,
    identified: false,
    channel: null,
    currentVersion: null,
    feedUrl: null,
    installDir: paths.installDir,
    reason: null,
    ...overrides,
  })
  if (process.platform !== 'win32') return facts({ reason: 'platform' })

  // Official builds keep the app manifest at the asar root; the desktop runtime
  // layout keeps it under `dsh/`. Electron's fs bridge can read either path.
  let manifest = null
  let manifestReason = 'manifest'
  for (const candidate of [paths.manifest, paths.runtimeManifest]) {
    try {
      const parsed = JSON.parse(await readFile(candidate, 'utf8'))
      if (typeof parsed?.version === 'string' && parsed.version !== '') {
        manifest = parsed
        break
      }
      manifestReason = 'manifest has no version'
    } catch (error) {
      manifestReason = describe(error)
    }
  }
  if (manifest === null) return facts({ reason: manifestReason })

  const currentVersion = manifest.version
  const packagedChannel = manifest.dshDesktopUpdateChannel === 'stable' ? 'stable' : 'nightly'
  const base = { identified: true, channel: packagedChannel, currentVersion }
  let feedDocument
  try {
    feedDocument = parseFeedYaml(await readFile(paths.updateYaml, 'utf8'))
  } catch (error) {
    return facts({ ...base, reason: describe(error) })
  }
  const feedUrl = typeof feedDocument.url === 'string' && feedDocument.url.startsWith('https://') ? feedDocument.url : null
  if (feedUrl === null) return facts({ ...base, reason: 'feed has no HTTPS url' })
  if (paths.settings === null) return facts({ ...base, feedUrl, reason: 'settings' })

  let channel = packagedChannel
  try {
    const settings = JSON.parse(await readFile(paths.settings, 'utf8'))
    const selected = settings?.updates?.channel
    if (selected === 'stable') channel = 'stable'
    else if (selected === 'nightly' || selected === 'develop') channel = 'nightly'
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') return facts({ ...base, feedUrl, channel: null, reason: 'settings' })
  }
  // The stable update row exists only for the development channel. Alpha
  // monitoring is independent of this feed and uses `identified` instead.
  const applicable = channel === 'nightly' && currentVersion !== null
  return facts({
    ...base,
    channel,
    feedUrl,
    applicable,
    reason: applicable ? null : 'channel',
  })
}
