/**
 * Installer transfer, verification, and hand-off.
 *
 * The download is written to a `.partial` file so a failed transfer never
 * replaces the previous one. Only after the size, digest, and optional
 * Authenticode checks pass does the file get its final name, and only after
 * that does a detached waiter start the silent install once the app has fully
 * quit.
 *
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DOWNLOAD_TIMEOUT_MS, FEED_TIMEOUT_MS, HANDOFF_MINUTES, MAX_BYTES, dataDirectory, describe, runtime } from './core.js'
import { readDesktop, readState, writeState } from './config.js'
import { channelFeedUrl, parseFeedYaml, selectRelease } from './versions.js'
import { fetchChecked } from './network.js'

/**
 * Compare digests without leaking a mismatch through a short-circuit.
 * @param {string} actual - Computed digest.
 * @param {string} expected - Published digest.
 * @returns {boolean} Whether they are identical.
 */
export function sameDigest(actual, expected) {
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * Stream an installer to `<destination>.partial`, enforcing size and digest,
 * then rename it into place. The optional `verify` hook runs while the file
 * still has the partial name, so a rejected file never becomes installable.
 * @param {string} url - Installer URL.
 * @param {string} destination - Final path.
 * @param {{
 *   timeoutMs?: number,
 *   expectedSize?: number | null,
 *   maxBytes?: number,
 *   algorithm?: 'sha256' | 'sha512',
 *   encoding?: 'hex' | 'base64',
 *   expectedHash?: string | null,
 *   code?: string,
 *   verify?: ((file: string) => Promise<void>) | null,
 *   onProgress?: ((state: {received: number, total: number | null, percent: number | null}) => void) | null,
 *   onVerify?: (() => void) | null,
 * }} [options] - Transfer rules.
 * @returns {Promise<{size: number, digest: string | null}>} Transfer facts.
 */
export async function downloadFile(url, destination, options = {}) {
  const {
    timeoutMs = DOWNLOAD_TIMEOUT_MS,
    expectedSize = null,
    maxBytes = MAX_BYTES,
    algorithm = null,
    encoding = 'base64',
    expectedHash = null,
    code = 'download',
    verify = null,
    onProgress = null,
    onVerify = null,
  } = options
  const response = await fetchChecked(url, timeoutMs, code)
  const headerSize = Number(response.headers.get('content-length'))
  const total = expectedSize ?? (Number.isFinite(headerSize) && headerSize > 0 ? headerSize : null)
  if (total !== null && total > maxBytes) {
    throw Object.assign(new Error('installer is larger than the accepted limit'), { code })
  }
  const limit = total ?? maxBytes
  if (!response.body) throw Object.assign(new Error('empty installer response'), { code })
  const partial = `${destination}.partial`
  await rm(partial, { force: true }).catch(() => {})
  const stream = createWriteStream(partial, { flags: 'wx' })
  const hash = algorithm === null ? null : createHash(algorithm)
  let received = 0
  let streamError = null
  stream.on('error', (error) => { streamError = error })
  const report = (percent) => {
    if (typeof onProgress === 'function') onProgress({ received, total, percent })
  }
  report(0)
  try {
    const reader = response.body.getReader()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      received += chunk.value.byteLength
      if (received > limit) throw Object.assign(new Error('installer exceeded the accepted size'), { code })
      hash?.update(chunk.value)
      if (!stream.write(chunk.value)) {
        await new Promise((resolve, reject) => {
          const onDrain = () => { cleanup(); resolve() }
          const onError = (error) => { cleanup(); reject(error) }
          const cleanup = () => {
            stream.off('drain', onDrain)
            stream.off('error', onError)
          }
          stream.once('drain', onDrain)
          stream.once('error', onError)
        })
      }
      if (streamError !== null) throw streamError
      const percent = total ? Math.min(100, Math.floor((received / total) * 100)) : null
      report(percent)
    }
    await new Promise((resolve, reject) => {
      stream.once('error', reject)
      stream.end(resolve)
    })
  } catch (error) {
    stream.destroy()
    await rm(partial, { force: true }).catch(() => {})
    if (error && typeof error === 'object' && typeof error.code === 'string') throw error
    throw Object.assign(new Error(describe(error)), { code })
  }
  if (expectedSize !== null && received !== expectedSize) {
    await rm(partial, { force: true }).catch(() => {})
    throw Object.assign(new Error(`size ${received} does not match the expected ${expectedSize}`), { code: 'hash' })
  }
  onVerify?.()
  if (expectedHash !== null && hash !== null) {
    const digest = hash.digest(encoding)
    const normalize = encoding === 'hex' ? (value) => value.toLowerCase() : (value) => value
    if (!sameDigest(normalize(digest), normalize(String(expectedHash)))) {
      await rm(partial, { force: true }).catch(() => {})
      throw Object.assign(new Error('installer digest does not match the published value'), { code: 'hash' })
    }
    if (verify !== null) {
      try {
        await verify(partial)
      } catch (error) {
        await rm(partial, { force: true }).catch(() => {})
        throw error
      }
    }
    await rm(destination, { force: true }).catch(() => {})
    await rename(partial, destination)
    return { size: received, digest }
  }
  if (hash === null && expectedHash !== null) {
    await rm(partial, { force: true }).catch(() => {})
    throw Object.assign(new Error('installer hash algorithm is missing'), { code: 'hash' })
  }
  if (verify !== null) {
    try {
      await verify(partial)
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {})
      throw error
    }
  }
  await rm(destination, { force: true }).catch(() => {})
  await rename(partial, destination)
  const digest = hash === null ? null : hash.digest(encoding)
  return { size: received, digest }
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
  runtime.view.phase = 'downloading'
  runtime.view.progress = { received: 0, total: release.size, percent: 0 }
  await downloadFile(release.url, destination, {
    expectedSize: release.size,
    algorithm: 'sha512',
    encoding: 'base64',
    expectedHash: release.sha512,
    code: 'download',
    verify: verifySignature,
    onProgress(state) {
      runtime.view.progress = state
    },
    onVerify() {
      runtime.view.phase = 'verifying'
      runtime.view.progress = null
    },
  })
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
 * NSIS requires `/D=` to be the last argument and requires the path itself to be
 * quoted when it contains spaces. The detached waiter passes each array element
 * through `Start-Process`, so the quotes must be part of this value.
 * @param {string} installDir - Install directory.
 * @returns {string} The `/D=` argument.
 */
export function installDirectoryArgument(installDir) {
  return `/D="${String(installDir).replaceAll('"', '')}"`
}

/**
 * Arm a detached waiter that runs the official silent install only after this app has exited.
 * Closing the window is not enough: the tray process still locks the install directory.
 * The update and alpha paths keep separate hand-offs so a pre-release install can
 * never overwrite the state of a stable/nightly update.
 * @param {string} installer - Verified installer.
 * @param {string} installDir - Current install directory.
 * @param {string} version - Confirmed version.
 * @param {'update' | 'alpha'} [slot] - Which hand-off slot to write.
 * @param {{source?: 'official' | 'github' | null, reinstall?: boolean}} [meta] - Optional pre-release source and same-version reinstall marker.
 * @returns {Promise<{pid: number, log: string}>} The waiter identity.
 */
export async function armInstaller(installer, installDir, version, slot = 'update', meta = {}) {
  const log = join(dataDirectory(), slot === 'alpha' ? 'alpha-install.log' : 'install.log')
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
      DSH_UPDATE_DIR: installDirectoryArgument(installDir),
    },
  })
  child.unref()
  if (!child.pid) throw Object.assign(new Error('could not start the install waiter'), { code: 'install' })
  const state = await readState()
  const handoff = { version, pid: child.pid, at: new Date().toISOString(), log, source: meta.source ?? null, reinstall: meta.reinstall === true }
  if (slot === 'alpha') state.alpha.handoff = handoff
  else state.handoff = handoff
  await writeState(state)
  return { pid: child.pid, log }
}
