/**
 * Read the installed desktop identity and the channel the shell is actually using.
 * Only the packaged desktop can answer; a Host profile without the shell reports
 * `applicable: false` and the settings row stays hidden.
 *
 * @module dsh-update-checker/lib/desktop
 */

import { readFile } from 'node:fs/promises'
import { describe } from './errors.js'
import { parseFeedYaml } from './feed.js'
import { desktopPaths } from './paths.js'

/**
 * @returns {Promise<{applicable: boolean, channel: string | null, currentVersion: string | null, feedUrl: string | null, installDir: string, reason: string | null}>} Desktop facts.
 */
export async function readDesktop() {
  const paths = desktopPaths()
  if (process.platform !== 'win32') {
    return { applicable: false, channel: null, currentVersion: null, feedUrl: null, installDir: paths.installDir, reason: 'platform' }
  }
  let manifest
  try {
    manifest = JSON.parse(await readFile(paths.manifest, 'utf8'))
  } catch (error) {
    return { applicable: false, channel: null, currentVersion: null, feedUrl: null, installDir: paths.installDir, reason: describe(error) }
  }
  const currentVersion = typeof manifest?.version === 'string' ? manifest.version : null
  const packagedChannel = manifest?.dshDesktopUpdateChannel === 'stable' ? 'stable' : 'nightly'
  let feedDocument
  try {
    feedDocument = parseFeedYaml(await readFile(paths.updateYaml, 'utf8'))
  } catch (error) {
    return { applicable: false, channel: packagedChannel, currentVersion, feedUrl: null, installDir: paths.installDir, reason: describe(error) }
  }
  const feedUrl = typeof feedDocument.url === 'string' && feedDocument.url.startsWith('https://') ? feedDocument.url : null
  if (paths.settings === null) {
    return { applicable: false, channel: packagedChannel, currentVersion, feedUrl, installDir: paths.installDir, reason: 'settings' }
  }
  let channel = packagedChannel
  try {
    const settings = JSON.parse(await readFile(paths.settings, 'utf8'))
    const selected = settings?.updates?.channel
    if (selected === 'nightly' || selected === 'stable') channel = selected
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') {
      return { applicable: false, channel: null, currentVersion, feedUrl, installDir: paths.installDir, reason: 'settings' }
    }
  }
  // The extra row exists only for the development channel. Stable keeps the built-in updater.
  const applicable = channel === 'nightly' && currentVersion !== null && feedUrl !== null
  return { applicable, channel, currentVersion, feedUrl, installDir: paths.installDir, reason: applicable ? null : 'channel' }
}
