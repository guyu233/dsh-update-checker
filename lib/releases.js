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
 * @module dsh-update-checker/lib/releases
 */

import { compareVersions, isNewerVersion, parseVersion } from './feed.js'

/** Upstream repository whose tags define the versions to probe. */
export const UPSTREAM_REPO = 'https://github.com/deepseek-ai/deepseek-harness.git'

/** Repository that carries the user's own unsigned Windows builds. */
export const OWN_REPO = 'https://github.com/guyu233/deepseek-harness.git'

/** Public release page for the user's builds. */
export const OWN_RELEASES = 'https://github.com/guyu233/deepseek-harness/releases'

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
 * @returns {boolean} Whether it is an alpha or rc prerelease.
 */
export function isPrereleaseVersion(version) {
  const parsed = parseVersion(version)
  return parsed !== null && (parsed.prerelease[0] === 'alpha' || parsed.prerelease[0] === 'rc')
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
