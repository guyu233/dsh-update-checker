/**
 * Pure version and release helpers: electron-builder YAML, comparison, feeds, and alpha/rc.
 */

/**
 * Pure helpers for reading an electron-builder update feed and comparing versions.
 *
 * The feed is a small YAML document written by electron-builder:
 *
 *   version: 0.2.2-rc.3
 *   files:
 *     - url: https://…/deepseek-harness-0.2.2-rc.3-win-x64.exe
 *       size: 299595752
 *       sha512: GiJf…
 *   path: https://…/deepseek-harness-0.2.2-rc.3-win-x64.exe
 *   sha512: GiJf…
 *   stagingPercentage: 100
 *   releaseDate: '2026-11-13T07:31:42.937Z'
 *
 * A full YAML engine would be a runtime dependency; this reader implements exactly the
 * subset the updater emits (block mappings, block sequences, folded/literal scalars and
 * quoted strings) and rejects nothing it does not understand — unknown keys are ignored.
 * It is deliberately dependency free so the bundle installs without a package manager.
 */

/**
 * Parse one scalar written by builder-util.
 * @param {string} raw - Text after the colon, already trimmed.
 * @returns {string|number|boolean|null} The scalar value.
 */
function parseScalar(raw) {
  const text = raw.trim()
  if (text === '' || text === '~' || text === 'null') return null
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+$/.test(text)) {
    const value = Number(text)
    return Number.isSafeInteger(value) ? value : text
  }
  if (/^-?\d+\.\d+$/.test(text)) return Number(text)
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if (first === "'" && last === "'") return text.slice(1, -1).replaceAll("''", "'")
    if (first === '"' && last === '"') {
      try {
        return JSON.parse(text)
      } catch {
        return text.slice(1, -1)
      }
    }
  }
  return text
}

/** Whether a line is blank or a comment. */
function isIgnorable(line) {
  const trimmed = line.trim()
  return trimmed === '' || trimmed.startsWith('#')
}

/** Indentation width of a line (tabs are not emitted by builder-util). */
function indentOf(line) {
  let index = 0
  while (index < line.length && line[index] === ' ') index += 1
  return index
}

/**
 * Read a folded (`>`) or literal (`|`) block that follows a `key: >-` line.
 * @param {string[]} lines - All lines.
 * @param {number} start - Index of the first line after the key line.
 * @param {number} parentIndent - Indentation of the key line.
 * @returns {{text: string, next: number}} Block text and the first index past it.
 */
function readBlockScalar(lines, start, parentIndent) {
  const body = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (line.trim() === '') {
      body.push('')
      index += 1
      continue
    }
    if (indentOf(line) <= parentIndent) break
    body.push(line.trim())
    index += 1
  }
  while (body.length > 0 && body[body.length - 1] === '') body.pop()
  return { text: body.join(' ').trim(), next: index }
}

/**
 * Parse a block value (mapping or sequence) at one indentation level.
 * @param {string[]} lines - All lines.
 * @param {number} start - First index to read.
 * @param {number} indent - Exact indentation owned by this block.
 * @returns {{value: unknown, next: number}} Parsed value and the first index past the block.
 */
function parseBlock(lines, start, indent) {
  let index = start
  while (index < lines.length && isIgnorable(lines[index])) index += 1
  if (index >= lines.length) return { value: null, next: index }
  const first = lines[index]
  if (indentOf(first) < indent) return { value: null, next: index }
  if (first.trimStart().startsWith('- ')) return parseSequence(lines, index, indent)
  return parseMapping(lines, index, indent)
}

/**
 * Parse a block mapping.
 * @param {string[]} lines - All lines.
 * @param {number} start - First index (at `indent`).
 * @param {number} indent - Mapping indentation.
 * @returns {{value: Record<string, unknown>, next: number}} The mapping.
 */
function parseMapping(lines, start, indent) {
  const value = {}
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (isIgnorable(line)) {
      index += 1
      continue
    }
    if (indentOf(line) !== indent) break
    const text = line.trimStart()
    const match = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(text)
    if (match === null) break
    const key = match[1]
    const rest = (match[2] ?? '').trim()
    index += 1
    if (/^[>|][+-]?$/.test(rest)) {
      const block = readBlockScalar(lines, index, indent)
      value[key] = block.text
      index = block.next
      continue
    }
    if (rest === '') {
      // A nested block starts on the next non-empty line with deeper indentation.
      let lookahead = index
      while (lookahead < lines.length && isIgnorable(lines[lookahead])) lookahead += 1
      if (lookahead < lines.length && indentOf(lines[lookahead]) > indent) {
        const nested = parseBlock(lines, lookahead, indentOf(lines[lookahead]))
        value[key] = nested.value
        index = nested.next
      } else {
        value[key] = null
      }
      continue
    }
    value[key] = parseScalar(rest)
  }
  return { value, next: index }
}

/**
 * Parse a block sequence of mappings (the `files:` list).
 * @param {string[]} lines - All lines.
 * @param {number} start - First index (at `indent`, beginning with `- `).
 * @param {number} indent - Sequence indentation.
 * @returns {{value: Record<string, unknown>[], next: number}} The sequence.
 */
function parseSequence(lines, start, indent) {
  const value = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (isIgnorable(line)) {
      index += 1
      continue
    }
    if (indentOf(line) !== indent || !line.trimStart().startsWith('- ')) break
    const firstText = line.trimStart().slice(2).trim()
    const item = {}
    let itemIndent = indent + 2
    if (firstText !== '') {
      const match = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(firstText)
      if (match === null) {
        value.push(parseScalar(firstText))
        index += 1
        continue
      }
      const rest = (match[2] ?? '').trim()
      index += 1
      if (/^[>|][+-]?$/.test(rest)) {
        const block = readBlockScalar(lines, index, itemIndent)
        item[match[1]] = block.text
        index = block.next
      } else {
        item[match[1]] = parseScalar(rest)
      }
    } else {
      index += 1
      let lookahead = index
      while (lookahead < lines.length && isIgnorable(lines[lookahead])) lookahead += 1
      if (lookahead < lines.length && indentOf(lines[lookahead]) > indent) itemIndent = indentOf(lines[lookahead])
    }
    // Remaining keys of this item sit deeper than the dash.
    while (index < lines.length) {
      const nextLine = lines[index]
      if (isIgnorable(nextLine)) {
        index += 1
        continue
      }
      if (indentOf(nextLine) <= indent) break
      const text = nextLine.trimStart()
      const match = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(text)
      if (match === null) break
      const rest = (match[2] ?? '').trim()
      index += 1
      if (/^[>|][+-]?$/.test(rest)) {
        const block = readBlockScalar(lines, index, indentOf(nextLine))
        item[match[1]] = block.text
        index = block.next
      } else {
        item[match[1]] = parseScalar(rest)
      }
    }
    value.push(item)
  }
  return { value, next: index }
}

/**
 * Parse a YAML mapping written by electron-builder. Unknown keys are kept.
 * @param {string} source - Raw YAML text.
 * @returns {Record<string, unknown>} The top-level mapping.
 */
export function parseYamlMapping(source) {
  const lines = String(source).replace(/\r\n?/gu, '\n').split('\n')
  const parsed = parseBlock(lines, 0, 0)
  const raw = parsed.value
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('update feed is not a YAML mapping')
  }
  return /** @type {Record<string, unknown>} */ (raw)
}

/**
 * Parse an electron-builder update document.
 * @param {string} source - Raw YAML text.
 * @returns {{version?: string, files?: Array<Record<string, unknown>>, path?: string, sha512?: string, stagingPercentage?: number, releaseDate?: string, url?: string, channel?: string}} The document.
 */
export function parseFeedYaml(source) {
  const document = parseYamlMapping(source)
  const result = {}
  if (typeof document.version === 'string') result.version = document.version.trim()
  if (typeof document.url === 'string') result.url = document.url.trim()
  if (typeof document.channel === 'string') result.channel = document.channel.trim()
  if (typeof document.path === 'string') result.path = document.path.trim()
  if (typeof document.sha512 === 'string') result.sha512 = document.sha512.trim()
  if (typeof document.releaseDate === 'string') result.releaseDate = document.releaseDate.trim()
  if (document.stagingPercentage !== undefined && document.stagingPercentage !== null) {
    const percentage = Number(document.stagingPercentage)
    if (Number.isFinite(percentage)) result.stagingPercentage = percentage
  }
  if (Array.isArray(document.files)) {
    result.files = document.files
      .filter((item) => item !== null && typeof item === 'object' && !Array.isArray(item))
      .map((item) => ({
        url: typeof item.url === 'string' ? item.url.trim() : undefined,
        size: item.size === undefined ? undefined : Number(item.size),
        sha512: typeof item.sha512 === 'string' ? item.sha512.trim() : undefined,
      }))
  }
  return result
}

/**
 * Split a semantic version into its numeric core and prerelease identifiers.
 * @param {string} version - Version such as `0.2.2-rc.3`.
 * @returns {{core: number[], prerelease: string[]}|null} Parsed parts, or null when invalid.
 */
export function parseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(String(version).trim())
  if (match === null) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/**
 * Compare two semantic versions with semver precedence rules.
 * @param {string} left - Left version.
 * @param {string} right - Right version.
 * @returns {number} Negative when left is older, positive when newer.
 */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === null || b === null) throw new Error(`cannot compare versions "${left}" and "${right}"`)
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] - b.core[index]
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const one = a.prerelease[index]
    const two = b.prerelease[index]
    if (one === undefined) return -1
    if (two === undefined) return 1
    if (one === two) continue
    const oneNumeric = /^\d+$/u.test(one)
    const twoNumeric = /^\d+$/u.test(two)
    if (oneNumeric && twoNumeric) return Number(one) - Number(two)
    if (oneNumeric) return -1
    if (twoNumeric) return 1
    return one < two ? -1 : 1
  }
  return 0
}

/**
 * Whether `candidate` is strictly newer than `current`.
 * @param {string} candidate - Feed version.
 * @param {string} current - Installed version.
 * @returns {boolean} True when the feed carries a newer build.
 */
export function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) > 0
}

/**
 * Absolute URL for a feed-relative file reference.
 * @param {string} baseUrl - Feed directory URL ending with `/`.
 * @param {string} reference - Absolute or relative file URL.
 * @returns {string} The absolute URL.
 */
export function resolveFeedFileUrl(baseUrl, reference) {
  try {
    return new URL(reference, baseUrl).toString()
  } catch {
    return reference
  }
}

/**
 * @param {string} feedUrl - Feed directory URL.
 * @param {string} channel - `nightly` or `stable`; `latest` is also accepted for other feeds.
 * @returns {string} Absolute channel document URL.
 */
export function channelFeedUrl(feedUrl, channel) {
  const base = feedUrl.endsWith('/') ? feedUrl : `${feedUrl}/`
  const name = channel === 'latest' ? 'latest.yml' : `${channel}.yml`
  return new URL(name, base).toString()
}

/**
 * Refuse an installer URL that is not the feed host over HTTPS.
 * @param {string} feedUrl - Feed directory URL from the installed app.
 * @param {string} target - Candidate installer URL.
 * @returns {URL} The accepted URL.
 */
export function acceptedInstallerUrl(feedUrl, target) {
  const feed = new URL(feedUrl)
  const installer = new URL(target)
  if (installer.protocol !== 'https:' || installer.hostname !== feed.hostname) {
    throw Object.assign(new Error('refusing installer URL outside the upstream feed'), { code: 'download' })
  }
  return installer
}

/**
 * Whether a feed URL points at the installer itself rather than a sidecar such
 * as `app.exe.blockmap`.
 * @param {unknown} value - Relative or absolute URL.
 * @returns {boolean} True only for a path ending in `.exe`.
 */
function isInstallerUrl(value) {
  if (typeof value !== 'string' || value === '') return false
  try {
    return new URL(value, 'https://feed.invalid/').pathname.toLowerCase().endsWith('.exe')
  } catch {
    return false
  }
}

/**
 * @param {ReturnType<typeof parseFeedYaml>} document - Parsed feed.
 * @param {string} feedUrl - Feed directory URL.
 * @returns {{version: string, url: string, sha512: string, size: number | null, releaseDate: string | null, stagingPercentage: number | null}} The newest file.
 */
export function selectRelease(document, feedUrl) {
  if (typeof document.version !== 'string' || document.version === '') {
    throw Object.assign(new Error('feed has no version'), { code: 'parse' })
  }
  const files = Array.isArray(document.files) ? document.files : []
  const executable = files.find((file) => isInstallerUrl(file?.url))
  const fallbackPath = isInstallerUrl(document.path) ? document.path : ''
  const chosen = executable ?? null
  const reference = typeof chosen?.url === 'string' && chosen.url !== '' ? chosen.url : fallbackPath
  if (reference === '') {
    throw Object.assign(new Error('feed has no installer'), { code: 'parse' })
  }
  const sha512 = typeof chosen?.sha512 === 'string' && chosen.sha512 !== '' ? chosen.sha512 : document.sha512
  if (typeof sha512 !== 'string' || sha512 === '') {
    throw Object.assign(new Error('feed has no sha512'), { code: 'parse' })
  }
  const size = chosen?.size ?? document.size
  return {
    version: document.version,
    url: acceptedInstallerUrl(feedUrl, resolveFeedFileUrl(feedUrl, reference)).toString(),
    sha512,
    size: typeof size === 'number' && Number.isFinite(size) ? size : null,
    releaseDate: typeof document.releaseDate === 'string' ? document.releaseDate : null,
    stagingPercentage: typeof document.stagingPercentage === 'number' ? document.stagingPercentage : null,
  }
}

/**
 * Pure helpers for the two pre-release installer channels:
 *
 *   official  https://download.deepseek.com/dsh-desk/bin/win-x64/
 *   GitHub    https://github.com/guyu233/deepseek-harness/releases
 *
 * The official site has no directory listing, so a version is confirmed by
 * probing its file URL. GitHub releases expose the asset name and SHA-256 on the
 * expanded-assets page. Version parsing ignores the build suffix (`-unsigned`,
 * `-win-x64`, …); only the semantic version decides precedence.
 *
 */


/** Upstream repository whose tags define the versions to probe. */
export const UPSTREAM_REPO = 'https://github.com/deepseek-ai/deepseek-harness.git'

/** Repository that carries the user's own unsigned Windows builds. */
export const OWN_REPO = 'https://github.com/guyu233/deepseek-harness.git'

/** Public release page for the user's builds. */
export const OWN_RELEASES = 'https://github.com/guyu233/deepseek-harness/releases'

/** GitHub REST collection of releases for the user's builds. */
export const OWN_RELEASES_API = 'https://api.github.com/repos/guyu233/deepseek-harness/releases'

/** GitHub REST tags endpoint for the upstream repository. */
export const UPSTREAM_TAGS_API = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/tags'

/** Official installer directory. It has no index; file names are the index. */
export const OFFICIAL_BASE = 'https://download.deepseek.com/dsh-desk/bin/win-x64/'

/** Suffix used by the user's unsigned builds. */
export const UNSIGNED_SUFFIX = '-unsigned'

/**
 * Strip a tag prefix and return a semantic version.
 * @param {string} tag - Raw tag such as `dsh-v0.2.3-alpha.4` or `v0.2.3-alpha.4`.
 * @returns {string | null} The version, or null when the tag is not a version.
 */
export function versionOfTag(tag) {
  if (typeof tag !== 'string') return null
  let text = tag.trim()
  if (text.startsWith('dsh-')) text = text.slice(4)
  if (text.startsWith('v')) text = text.slice(1)
  return parseVersion(text) === null ? null : text
}

/**
 * @param {string} version - Candidate version.
 * @returns {'stable' | 'rc' | 'alpha' | 'other' | null} Release family, or null when the version is invalid.
 */
export function releaseKind(version) {
  const parsed = parseVersion(version)
  if (parsed === null) return null
  if (parsed.prerelease.length === 0) return 'stable'
  if (parsed.prerelease[0] === 'rc') return 'rc'
  if (parsed.prerelease[0] === 'alpha') return 'alpha'
  return 'other'
}

/**
 * @param {string} version - Candidate version.
 * @returns {boolean} Whether it is an alpha or rc prerelease.
 */
export function isPrereleaseVersion(version) {
  const kind = releaseKind(version)
  return kind === 'alpha' || kind === 'rc'
}

/**
 * Read `git ls-remote --tags` output into tag entries.
 * @param {string} stdout - Raw command output.
 * @returns {{tag: string, version: string | null, commit: string}[]} One entry per tag, peeled refs dropped.
 */
export function parseTagRefs(stdout) {
  const entries = []
  const seen = new Set()
  for (const line of String(stdout).split(/\r?\n/u)) {
    if (line.trim() === '') continue
    const [commit, ref] = line.split('\t')
    if (!ref || !ref.startsWith('refs/tags/') || ref.endsWith('^{}')) continue
    const tag = ref.slice('refs/tags/'.length)
    if (tag === '' || seen.has(tag)) continue
    seen.add(tag)
    entries.push({ tag, version: versionOfTag(tag), commit: commit?.trim() ?? '' })
  }
  return entries
}

/**
 * Merge tag listings from every repository into one descending list of all
 * semantic versions. Unlike `collectPrereleaseVersions`, formal releases are
 * kept so the installer picker can offer them too.
 * @param {string[]} tagListings - Raw `git ls-remote --tags` outputs.
 * @returns {string[]} Unique versions, newest first.
 */
export function collectVersions(tagListings) {
  const versions = new Set()
  for (const listing of tagListings) {
    for (const entry of parseTagRefs(listing)) {
      if (typeof entry.version === 'string') versions.add(entry.version)
    }
  }
  return [...versions].sort((left, right) => compareVersions(right, left))
}

/**
 * Merge tag listings from both repositories into one descending prerelease list.
 * Duplicate versions collapse; the repository they came from does not matter.
 * @param {string[]} tagListings - Raw `git ls-remote --tags` outputs.
 * @returns {string[]} Unique alpha/rc versions, newest first.
 */
export function collectPrereleaseVersions(tagListings) {
  const versions = new Set()
  for (const listing of tagListings) {
    for (const entry of parseTagRefs(listing)) {
      if (typeof entry.version === 'string' && isPrereleaseVersion(entry.version)) versions.add(entry.version)
    }
  }
  return [...versions].sort((left, right) => compareVersions(right, left))
}

/**
 * Keep only versions newer than the installed one, up to a probe budget.
 * @param {string[]} versions - Descending versions.
 * @param {string} installed - Installed version.
 * @param {number} limit - Maximum candidates to probe.
 * @returns {string[]} Candidate versions.
 */
export function newerPrereleases(versions, installed, limit) {
  const candidates = []
  for (const version of versions) {
    if (!isNewerVersion(version, installed)) continue
    candidates.push(version)
    if (candidates.length >= limit) break
  }
  return candidates
}

/**
 * Parse the version out of an installer file name, ignoring everything after
 * `-win-x64`. This is what lets `…-win-x64-unsigned.exe` compare equal to the
 * official `…-win-x64.exe` of the same version.
 * @param {string} name - Installer file name.
 * @returns {string | null} The version, or null when the name is unrelated.
 */
export function versionOfInstaller(name) {
  const match = /^deepseek-harness-(.+?)-win-x64(?:-[0-9A-Za-z.-]+)*\.exe$/u.exec(String(name).trim())
  if (match === null) return null
  return parseVersion(match[1]) === null ? null : match[1]
}

/**
 * @param {string} name - Installer file name.
 * @param {string} version - Expected semantic version.
 * @returns {boolean} Whether the file is this version, regardless of its build suffix.
 */
export function installerMatchesVersion(name, version) {
  const parsed = versionOfInstaller(name)
  if (parsed === null) return false
  try {
    return compareVersions(parsed, version) === 0
  } catch {
    return false
  }
}

/**
 * @param {string} version - Semantic version.
 * @returns {string} Official installer file name.
 */
export function officialInstallerName(version) {
  return `deepseek-harness-${version}-win-x64.exe`
}

/**
 * @param {string} version - Semantic version.
 * @returns {string} Official installer URL.
 */
export function officialInstallerUrl(version) {
  return new URL(officialInstallerName(version), OFFICIAL_BASE).toString()
}

/**
 * Official builds have appeared both at the bin root and under `stable/`.
 * Formal releases also get the `stable/` candidate so a future layout is not
 * missed; prereleases only need the root path.
 * @param {string} version - Semantic version.
 * @returns {string[]} Candidate official URLs, most likely first.
 */
export function officialInstallerUrls(version) {
  const urls = [officialInstallerUrl(version)]
  if (releaseKind(version) === 'stable') {
    urls.push(new URL(officialInstallerName(version), new URL('stable/', OFFICIAL_BASE)).toString())
  }
  return urls
}

/**
 * @param {string} version - Semantic version.
 * @returns {string} Tag used by the user's release repository.
 */
export function ownReleaseTag(version) {
  return `v${version}`
}

/**
 * @param {string} version - Semantic version.
 * @param {string} [suffix] - Build suffix, `-unsigned` by default.
 * @returns {string} The user's installer file name.
 */
export function ownInstallerName(version, suffix = UNSIGNED_SUFFIX) {
  return `deepseek-harness-${version}-win-x64${suffix}.exe`
}

/**
 * @param {string} version - Semantic version.
 * @param {string} [name] - Exact asset name when one was parsed from the release page.
 * @returns {string} Download URL for the user's asset.
 */
export function ownInstallerUrl(version, name = ownInstallerName(version)) {
  return `${OWN_RELEASES}/download/${ownReleaseTag(version)}/${name}`
}

/**
 * @param {string} version - Semantic version.
 * @returns {string} Expanded-assets page that lists names and SHA-256 digests.
 */
export function ownAssetsPageUrl(version) {
  return `${OWN_RELEASES}/expanded_assets/${ownReleaseTag(version)}`
}

/**
 * @returns {string} GitHub API page listing the upstream tags.
 */
export function upstreamTagsApiUrl() {
  return `${UPSTREAM_TAGS_API}?per_page=100`
}

/**
 * Read semantic versions from a GitHub tags API page.
 * @param {unknown} payload - Parsed tag list.
 * @returns {string[]} Unique versions.
 */
export function parseGithubTagVersions(payload) {
  if (!Array.isArray(payload)) return []
  const versions = payload
    .map((entry) => (entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? versionOfTag(/** @type {Record<string, unknown>} */ (entry).name)
      : null))
    .filter((version) => version !== null)
  return [...new Set(versions)]
}

/**
 * @param {string} version - Semantic version.
 * @returns {string} GitHub API document for that tag.
 */
export function ownReleaseApiUrl(version) {
  return `${OWN_RELEASES_API}/tags/${ownReleaseTag(version)}`
}

/**
 * @returns {string} GitHub API page listing the user's releases.
 */
export function ownReleasesApiUrl() {
  return `${OWN_RELEASES_API}?per_page=100`
}

/**
 * Read the one executable asset for a version from a GitHub release API document.
 * This is the resilient fallback when the HTML expanded-assets page cannot be
 * read: the API supplies the exact name, size, URL, and digest.
 * @param {unknown} payload - Parsed release JSON.
 * @param {string} version - Expected semantic version.
 * @returns {{name: string, url: string, size: number | null, sha256: string | null} | null} The asset, or null when none matches.
 */
export function parseOwnRelease(payload, version) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const release = /** @type {Record<string, unknown>} */ (payload)
  const assets = Array.isArray(release.assets) ? release.assets : []
  const matches = []
  for (const raw of assets) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const asset = /** @type {Record<string, unknown>} */ (raw)
    const name = typeof asset.name === 'string' ? asset.name : ''
    if (!/\.exe$/iu.test(name) || !installerMatchesVersion(name, version)) continue
    const url = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : ''
    if (!url.startsWith(`${OWN_RELEASES}/download/`)) continue
    const digest = typeof asset.digest === 'string' ? /^sha256:([0-9a-f]{64})$/iu.exec(asset.digest) : null
    const size = typeof asset.size === 'number' && Number.isFinite(asset.size) && asset.size > 0 ? asset.size : null
    matches.push({
      name,
      url,
      size,
      sha256: digest === null ? null : digest[1].toLowerCase(),
      unsigned: name.includes(UNSIGNED_SUFFIX),
    })
  }
  if (matches.length === 0) return null
  const chosen = matches.find((asset) => asset.unsigned) ?? matches[0]
  return { name: chosen.name, url: chosen.url, size: chosen.size, sha256: chosen.sha256 }
}

/**
 * Read release versions from a GitHub releases API page. Tags that are not
 * semantic versions are ignored.
 * @param {unknown} payload - Parsed release list.
 * @returns {string[]} Unique versions.
 */
export function parseOwnReleaseVersions(payload) {
  if (!Array.isArray(payload)) return []
  const versions = payload
    .map((release) => (release !== null && typeof release === 'object' && !Array.isArray(release)
      ? versionOfTag(/** @type {Record<string, unknown>} */ (release).tag_name)
      : null))
    .filter((version) => version !== null)
  return [...new Set(versions)]
}

/**
 * Read the one executable asset for a version from GitHub's expanded-assets HTML.
 * GitHub prints the digest as `sha256:<64 hex>` next to the asset; that value is
 * used to verify the unsigned build before it is allowed to run.
 * @param {string} html - Page body.
 * @param {string} version - Expected semantic version.
 * @returns {{name: string, url: string, sha256: string | null} | null} The asset, or null when none matches.
 */
export function parseOwnAssets(html, version) {
  const source = String(html)
  const pattern = /\/guyu233\/deepseek-harness\/releases\/download\/[^/"']+\/([^/"'<]+\.exe)/giu
  const matches = []
  let match
  while ((match = pattern.exec(source)) !== null) {
    const name = match[1]
    if (!installerMatchesVersion(name, version)) continue
    const window = source.slice(match.index, match.index + 5000)
    const digest = /sha256:([0-9a-f]{64})/iu.exec(window)
    matches.push({
      name,
      url: ownInstallerUrl(version, name),
      sha256: digest === null ? null : digest[1].toLowerCase(),
      unsigned: name.includes(UNSIGNED_SUFFIX),
    })
  }
  if (matches.length === 0) return null
  const chosen = matches.find((asset) => asset.unsigned) ?? matches[0]
  return { name: chosen.name, url: chosen.url, sha256: chosen.sha256 }
}
