/**
 * Proxy settings for the plugin's own network requests. The setting has two
 * modes: follow the Windows system proxy (the desktop default), or send every
 * plugin request through one explicit HTTP/HTTPS/SOCKS proxy.
 *
 * The stored form is deliberately narrow: no credentials, no path, and an
 * explicit port. That keeps Electron's `proxyRules` and git's `http.proxy`
 * values interchangeable and avoids leaking a password into a profile file.
 *
 * @module dsh-update-checker/lib/proxy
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
