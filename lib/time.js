/**
 * Small time and process checks shared by the update and alpha flows.
 *
 * @module dsh-update-checker/lib/time
 */

import { DAY_MS } from './constants.js'

/**
 * @param {string | null | undefined} iso - Previous successful check.
 * @param {number} [now] - Reference time in milliseconds; the current time by default.
 * @returns {boolean} Whether it happened within the last day.
 */
export function checkedRecently(iso, now = Date.now()) {
  if (!iso) return false
  const then = Date.parse(iso)
  return Number.isFinite(then) && now - then < DAY_MS
}

/**
 * @param {number} pid - Waiter process id.
 * @returns {boolean} Whether the process still exists.
 */
export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
