/**
 * Git work-tree operations for the alpha source checkout. Every command runs
 * without an interactive credential prompt and with a hard timeout, so a broken
 * remote cannot hold the host process open.
 *
 * @module dsh-update-checker/lib/git
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { ALPHA_REPO, checkSourcePath, sameRepository } from './alpha.js'
import { ALPHA_TIMEOUT_MS, GIT_TIMEOUT_MS } from './constants.js'
import { describe } from './errors.js'
import { dataDirectory, desktopPaths } from './paths.js'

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
 * @param {{code?: string, timeout?: number, cwd?: string}} [options] - Failure code and deadline.
 * @returns {Promise<{stdout: string, stderr: string}>} Captured output.
 */
export function runGit(args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(gitExecutable(), args, {
      cwd: options.cwd,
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

/**
 * @param {string} path - Absolute path.
 * @returns {string} A case-folded path for equality on Windows.
 */
export function normalizePath(path) {
  const full = resolve(path)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

/**
 * @param {string} path - Candidate source directory.
 * @returns {Promise<'missing' | 'empty' | 'full'>} Directory state.
 */
export async function sourceDirectoryState(path) {
  try {
    const info = await stat(path)
    if (!info.isDirectory()) throw Object.assign(new Error('the source path is not a directory'), { code: 'path' })
    return (await readdir(path)).length === 0 ? 'empty' : 'full'
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return 'missing'
    throw error && typeof error === 'object' && error.code === 'path'
      ? error
      : Object.assign(new Error(describe(error)), { code: 'path' })
  }
}

/**
 * Clone the exact alpha tag, or reuse a verified upstream checkout and fetch.
 * A non-empty directory that is not this repository is never touched.
 * @param {string} tag - Alpha tag such as `dsh-v0.2.3-alpha.2`.
 * @param {string} path - Accepted absolute source directory.
 * @param {(step: string) => void} [onStep] - Progress hook for the status row.
 * @returns {Promise<void>} After the checkout is at the tag.
 */
export async function syncAlphaSource(tag, path, onStep) {
  await ensureGit()
  const state = await sourceDirectoryState(path)
  const sparse = ['-c', 'core.longpaths=true']
  if (state === 'missing') {
    await mkdir(dirname(path), { recursive: true })
    onStep?.('clone')
    await runGit([...sparse, 'clone', '--quiet', '--origin', 'origin', ALPHA_REPO, path], {
      timeout: ALPHA_TIMEOUT_MS,
      code: 'clone',
    })
  } else if (state === 'empty') {
    onStep?.('clone')
    await runGit([...sparse, 'clone', '--quiet', '--origin', 'origin', ALPHA_REPO, path], {
      timeout: ALPHA_TIMEOUT_MS,
      code: 'clone',
    })
  } else {
    const { stdout: top } = await runGit(['-C', path, 'rev-parse', '--show-toplevel'], { code: 'sync' })
    const canonical = await realpath(path)
    if (normalizePath(top.trim()) !== normalizePath(canonical)) {
      throw Object.assign(new Error('the source directory holds a different git work tree'), { code: 'path' })
    }
    const { stdout: remote } = await runGit(['-C', path, 'remote', 'get-url', 'origin'], { code: 'sync' })
    if (!sameRepository(remote.trim())) {
      throw Object.assign(new Error('the source directory is not a deepseek-harness clone'), { code: 'path' })
    }
    onStep?.('fetch')
    await runGit([...sparse, '-C', path, 'fetch', '--quiet', '--tags', '--prune', 'origin'], {
      timeout: ALPHA_TIMEOUT_MS,
      code: 'sync',
    })
  }
  onStep?.('checkout')
  await runGit([...sparse, '-C', path, 'checkout', '--quiet', '--force', '--detach', `refs/tags/${tag}`], {
    timeout: GIT_TIMEOUT_MS,
    code: 'sync',
  })
  const { stdout: head } = await runGit(['-C', path, 'rev-parse', 'HEAD'], { code: 'sync' })
  const { stdout: tagged } = await runGit(['-C', path, 'rev-parse', `refs/tags/${tag}^{commit}`], { code: 'sync' })
  if (head.trim() !== tagged.trim()) {
    throw Object.assign(new Error(`the checkout is not at tag ${tag}`), { code: 'sync' })
  }
  try {
    await access(join(path, '.gitmodules'))
    onStep?.('submodules')
    await runGit([...sparse, '-C', path, 'submodule', 'update', '--init', '--recursive', '--quiet'], {
      timeout: ALPHA_TIMEOUT_MS,
      code: 'sync',
    })
  } catch (error) {
    if (!(error && typeof error === 'object' && error.code === 'ENOENT')) throw error
  }
}

/**
 * Empty a checkout this plugin created, after the installed version caught up.
 * The directory is verified through git first; anything else is refused.
 * @param {string} path - Source directory from the durable hand-off.
 * @returns {Promise<boolean>} Whether anything was removed.
 */
export async function purgeAlphaSource(path) {
  const checked = checkSourcePath(path, [desktopPaths().installDir, dataDirectory()])
  if (!checked.ok) throw Object.assign(new Error(`source directory rejected: ${checked.reason}`), { code: 'path' })
  const target = checked.path
  const info = await stat(target).catch(() => null)
  if (info === null) return false
  if (!info.isDirectory()) throw Object.assign(new Error('the source path is not a directory'), { code: 'cleanup' })
  const { stdout: top } = await runGit(['-C', target, 'rev-parse', '--show-toplevel'], { code: 'cleanup' })
  const canonical = await realpath(target)
  if (normalizePath(top.trim()) !== normalizePath(canonical)) {
    throw Object.assign(new Error('the source directory holds a different git work tree'), { code: 'cleanup' })
  }
  const { stdout: remote } = await runGit(['-C', target, 'remote', 'get-url', 'origin'], { code: 'cleanup' })
  if (!sameRepository(remote.trim())) {
    throw Object.assign(new Error('the source directory is not a deepseek-harness clone'), { code: 'cleanup' })
  }
  await runGit(['-C', target, 'clean', '-xdf'], { timeout: ALPHA_TIMEOUT_MS, code: 'cleanup' })
  await runGit(['-C', target, 'reset', '--hard', '--quiet'], { timeout: GIT_TIMEOUT_MS, code: 'cleanup' })
  await rm(target, { recursive: true, force: false, maxRetries: 3, retryDelay: 100 })
  return true
}
