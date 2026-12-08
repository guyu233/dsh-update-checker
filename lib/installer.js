/**
 * Installer transfer, verification, and hand-off.
 *
 * The download is written to a `.partial` file so a failed transfer never
 * replaces the previous one. Only after the size, SHA-512, and Authenticode
 * checks pass does the file get its final name, and only after that does a
 * detached waiter start the silent install once the app has fully quit.
 *
 * @module dsh-update-checker/lib/installer
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DOWNLOAD_TIMEOUT_MS, FEED_TIMEOUT_MS, HANDOFF_MINUTES, MAX_BYTES } from './constants.js'
import { readDesktop } from './desktop.js'
import { acceptedInstallerUrl, channelFeedUrl, parseFeedYaml, selectRelease } from './feed.js'
import { fetchChecked } from './http.js'
import { dataDirectory } from './paths.js'
import { runtime } from './runtime.js'
import { readState, writeState } from './state.js'

/**
 * Compare base64 digests without leaking the mismatch through a short-circuit.
 * @param {string} actual - Computed digest.
 * @param {string} expected - Feed digest.
 * @returns {boolean} Whether they are identical.
 */
export function sameDigest(actual, expected) {
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * Download the fresh feed's installer for an exact confirmed version, then verify it.
 * @param {string} version - Version the user confirmed.
 * @param {string} destination - Final installer path.
 * @returns {Promise<{release: ReturnType<typeof selectRelease>}>} The verified release.
 */
export async function downloadVerified(version, destination) {
  const desktop = await readDesktop()
  if (!desktop.applicable || desktop.feedUrl === null || desktop.channel === null) {
    throw Object.assign(new Error('desktop update feed is not available'), { code: 'config' })
  }
  const response = await fetchChecked(channelFeedUrl(desktop.feedUrl, desktop.channel), FEED_TIMEOUT_MS)
  const release = selectRelease(parseFeedYaml(await response.text()), desktop.feedUrl)
  if (release.version !== version) {
    throw Object.assign(new Error('the upstream version changed; check again'), { code: 'busy' })
  }
  const payload = await fetchChecked(release.url, DOWNLOAD_TIMEOUT_MS)
  const finalUrl = payload.url ? acceptedInstallerUrl(desktop.feedUrl, payload.url) : new URL(release.url)
  if (finalUrl.hostname !== new URL(desktop.feedUrl).hostname) {
    throw Object.assign(new Error('download redirected off the upstream feed'), { code: 'download' })
  }
  const expected = release.size
  const limit = expected ?? MAX_BYTES
  if (limit > MAX_BYTES) throw Object.assign(new Error('installer is larger than the accepted limit'), { code: 'download' })
  const partial = `${destination}.partial`
  await rm(partial, { force: true }).catch(() => {})
  const hash = createHash('sha512')
  const stream = createWriteStream(partial, { flags: 'wx' })
  let received = 0
  runtime.view.phase = 'downloading'
  runtime.view.progress = { received: 0, total: expected, percent: 0 }
  try {
    if (!payload.body) throw Object.assign(new Error('empty installer response'), { code: 'download' })
    const reader = payload.body.getReader()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      received += chunk.value.byteLength
      if (received > limit) throw Object.assign(new Error('installer exceeded the feed size'), { code: 'download' })
      hash.update(chunk.value)
      if (!stream.write(chunk.value)) await new Promise((resolve) => stream.once('drain', resolve))
      const percent = expected ? Math.min(100, Math.floor((received / expected) * 100)) : null
      runtime.view.progress = { received, total: expected, percent }
    }
    await new Promise((resolve, reject) => {
      stream.end(() => resolve(undefined))
      stream.once('error', reject)
    })
  } catch (error) {
    stream.destroy()
    await rm(partial, { force: true }).catch(() => {})
    throw error
  }
  if (expected !== null && received !== expected) {
    await rm(partial, { force: true }).catch(() => {})
    throw Object.assign(new Error(`size ${received} does not match the feed size ${expected}`), { code: 'hash' })
  }
  runtime.view.phase = 'verifying'
  runtime.view.progress = null
  const digest = hash.digest('base64')
  if (!sameDigest(digest, release.sha512)) {
    await rm(partial, { force: true }).catch(() => {})
    throw Object.assign(new Error('sha512 does not match the upstream feed'), { code: 'hash' })
  }
  try {
    await verifySignature(partial)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {})
    throw error
  }
  await rm(destination, { force: true }).catch(() => {})
  await rename(partial, destination)
  return { release }
}

/**
 * Require a valid Authenticode signature from the desktop publisher.
 * @param {string} file - Installer path.
 * @returns {Promise<void>} Resolves only for a valid DeepSeek signature.
 */
export function verifySignature(file) {
  const command = [
    "$sig = Get-AuthenticodeSignature -LiteralPath $env:DSH_UPDATE_FILE",
    "if ($null -eq $sig) { throw 'signature missing' }",
    "$subject = ''",
    "if ($null -ne $sig.SignerCertificate) { $subject = [string]$sig.SignerCertificate.Subject }",
    "Write-Output ([string]$sig.Status)",
    "Write-Output $subject",
  ].join('; ')
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      env: { ...process.env, DSH_UPDATE_FILE: file },
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => { stdout += chunk })
    child.stderr?.on('data', (chunk) => { stderr += chunk })
    child.once('error', (error) => reject(Object.assign(error, { code: 'signature' })))
    child.once('close', (code) => {
      const lines = stdout.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== '')
      const status = lines[0] ?? ''
      const subject = lines.slice(1).join(' ')
      if (code !== 0 || status !== 'Valid' || !subject.includes('DeepSeek')) {
        reject(Object.assign(new Error(stderr.trim() || `signature ${status || 'unreadable'}`), { code: 'signature' }))
        return
      }
      resolve()
    })
  })
}

/**
 * Arm a detached waiter that runs the official silent install only after this app has exited.
 * Closing the window is not enough: the tray process still locks the install directory.
 * @param {string} installer - Verified installer.
 * @param {string} installDir - Current install directory.
 * @param {string} version - Confirmed version.
 * @returns {Promise<{pid: number, log: string}>} The waiter identity.
 */
export async function armInstaller(installer, installDir, version) {
  const log = join(dataDirectory(), 'install.log')
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$deadline = (Get-Date).AddMinutes(${HANDOFF_MINUTES})`,
    `$log = $env:DSH_UPDATE_LOG`,
    "function Write-Log([string]$message) { Add-Content -LiteralPath $log -Encoding utf8 -Value ((Get-Date).ToString('o') + ' ' + $message) }",
    "Write-Log 'waiting for DeepSeek Harness to exit'",
    'while ($true) {',
    "  $alive = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)",
    '  if ($alive.Count -eq 0) { break }',
    "  if ((Get-Date) -gt $deadline) { Write-Log 'timed out before the app exited'; exit 2 }",
    '  Start-Sleep -Seconds 2',
    '}',
    'Start-Sleep -Seconds 3',
    "Write-Log 'starting installer'",
    "$installerArguments = @('--updated', '/S', '--force-run', $env:DSH_UPDATE_DIR)",
    '$installerProcess = Start-Process -FilePath $env:DSH_UPDATE_INSTALLER -ArgumentList $installerArguments -Wait -PassThru',
    "Write-Log ('installer exit ' + [string]$installerProcess.ExitCode)",
    'if ($null -eq $installerProcess.ExitCode) { exit 1 }',
    'exit $installerProcess.ExitCode',
  ].join('\n')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      DSH_UPDATE_LOG: log,
      DSH_UPDATE_INSTALLER: installer,
      DSH_UPDATE_DIR: `/D=${installDir}`,
    },
  })
  child.unref()
  if (!child.pid) throw Object.assign(new Error('could not start the install waiter'), { code: 'install' })
  const state = await readState()
  state.handoff = { version, pid: child.pid, at: new Date().toISOString(), log }
  await writeState(state)
  return { pid: child.pid, log }
}
