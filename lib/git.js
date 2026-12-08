/**
 * Minimal git runner for reading tag listings. Every command runs without an
 * interactive credential prompt and with a hard timeout, so a broken remote
 * cannot hold the host process open.
 *
 * @module dsh-update-checker/lib/git
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { GIT_TIMEOUT_MS } from './constants.js'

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
 * @param {{code?: string, timeout?: number}} [options] - Failure code and deadline.
 * @returns {Promise<{stdout: string, stderr: string}>} Captured output.
 */
export function runGit(args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(gitExecutable(), args, {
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
