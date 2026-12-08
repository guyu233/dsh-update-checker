/**
 * Read and write the plugin's profile configuration. Reads prefer the saved
 * profile entry and fall back to the live activation refs; writes go through
 * `configEditor` so the desktop persists them like any other plugin setting.
 *
 * @module dsh-update-checker/lib/settings
 */

import { PACKAGE } from './constants.js'
import { checkedProxyUrl, normalizeProxyMode, normalizeProxyUrl, validProxyMode } from './proxy.js'
import { runtime } from './runtime.js'

/**
 * @param {string} value - Candidate cadence.
 * @returns {'launch' | 'daily' | 'off' | null} The accepted value, or null.
 */
export function normalizeCadence(value) {
  return value === 'launch' || value === 'daily' || value === 'off' ? value : null
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {'launch' | 'daily' | 'off'} The live cadence.
 */
export function readCadence(ctx) {
  try {
    const entry = ctx.configEditor.entries().find((candidate) => candidate?.options?.name === PACKAGE)
    const saved = normalizeCadence(entry?.options?.config?.cadence)
    if (saved) return saved
  } catch { /* the activation config still carries the default */ }
  const live = runtime.activationConfig?.cadence
  if (live !== null && typeof live === 'object' && typeof live.get === 'function') {
    const value = normalizeCadence(live.get())
    if (value) return value
  }
  return normalizeCadence(live) ?? 'launch'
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
  let entryConfig = {}
  try {
    entryConfig = ctx?.configEditor.entries().find((candidate) => candidate?.options?.name === PACKAGE)?.options?.config ?? {}
  } catch { /* fall back to activation refs */ }
  const live = runtime.activationConfig ?? {}
  const plain = unwrapLive(live)
  const proxyEntry = entryConfig.proxy !== null && typeof entryConfig.proxy === 'object' ? entryConfig.proxy : {}
  const proxyLiveRaw = unwrapLive(plain?.proxy)
  const proxyLive = proxyLiveRaw !== null && typeof proxyLiveRaw === 'object' ? proxyLiveRaw : {}
  const value = (key, fallback) => {
    const fromEntry = unwrapLive(proxyEntry[key])
    if (fromEntry !== undefined && fromEntry !== null) return fromEntry
    const fromLive = unwrapLive(proxyLive[key])
    if (fromLive !== undefined && fromLive !== null) return fromLive
    return fallback
  }
  return {
    mode: normalizeProxyMode(value('mode', 'system')),
    url: normalizeProxyUrl(value('url', '')),
  }
}

/**
 * Current pre-release settings, from the profile entry first and the activation refs second.
 * Legacy source and toolchain fields are ignored; they are kept in old profiles only
 * so an upgrade does not have to rewrite them.
 * @param {import('@deepseek-ai/cordis').Context | null} ctx - Host context.
 * @returns {{enabled: boolean, cadence: 'launch' | 'daily' | 'off', deleteInstaller: boolean, proxy: {mode: 'system' | 'custom', url: string}}} Settings.
 */
export function readAlphaSettings(ctx) {
  let entryConfig = {}
  try {
    entryConfig = ctx?.configEditor.entries().find((candidate) => candidate?.options?.name === PACKAGE)?.options?.config ?? {}
  } catch { /* fall back to activation refs */ }
  const live = runtime.activationConfig ?? {}
  const plain = unwrapLive(live)
  const sourceEntry = entryConfig.source !== null && typeof entryConfig.source === 'object' ? entryConfig.source : {}
  const sourceLiveRaw = unwrapLive(plain?.source)
  const sourceLive = sourceLiveRaw !== null && typeof sourceLiveRaw === 'object' ? sourceLiveRaw : {}
  const value = (key, fallback) => {
    const fromEntry = unwrapLive(entryConfig[key])
    if (fromEntry !== undefined && fromEntry !== null) return fromEntry
    const fromLive = unwrapLive(plain?.[key])
    if (fromLive !== undefined && fromLive !== null) return fromLive
    return fallback
  }
  const sourceValue = (key, fallback) => {
    const fromEntry = unwrapLive(sourceEntry[key])
    if (fromEntry !== undefined && fromEntry !== null) return fromEntry
    const fromLive = unwrapLive(sourceLive[key])
    if (fromLive !== undefined && fromLive !== null) return fromLive
    return fallback
  }
  const flag = (input, fallback = false) => (typeof input === 'boolean' ? input : fallback)
  return {
    enabled: flag(value('alphaEnabled', false)),
    cadence: ctx === null || ctx === undefined ? 'launch' : readCadence(ctx),
    deleteInstaller: flag(sourceValue('deleteInstaller', false)),
    proxy: readProxySettings(ctx),
  }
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
