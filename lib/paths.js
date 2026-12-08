/**
 * Filesystem locations owned by the plugin and by the packaged desktop shell.
 * Nothing here is configurable: every path is derived from the running process.
 *
 * @module dsh-update-checker/lib/paths
 */

import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { PACKAGE } from './constants.js'

/**
 * @returns {string} Directory for the verified installer, the waiter log, and the small state file.
 */
export function dataDirectory() {
  const root = process.env.LOCALAPPDATA || tmpdir()
  return join(root, PACKAGE)
}

/**
 * @returns {string} Persisted check and dismissal state.
 */
export function statePath() {
  return join(dataDirectory(), 'state.json')
}

/**
 * Paths owned by the packaged desktop shell, not by the Host profile.
 * @returns {{exe: string, updateYaml: string, manifest: string, settings: string | null, installDir: string}} Candidate files.
 */
export function desktopPaths() {
  const exe = process.execPath
  const resources = join(dirname(exe), 'resources')
  const appData = process.env.APPDATA
  return {
    exe,
    updateYaml: join(resources, 'app-update.yml'),
    manifest: join(resources, 'app.asar', 'package.json'),
    settings: appData ? join(appData, '@deepseek-ai', 'dsh-desktop', 'desktop', 'settings.json') : null,
    installDir: dirname(exe),
  }
}
