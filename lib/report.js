/**
 * Plain-text report for the `dsh_update_check` agent tool. It never includes
 * an install action; the user confirms both the update and the alpha build in
 * Settings → General.
 *
 * @module dsh-update-checker/lib/report
 */

/**
 * @param {Record<string, unknown>} snapshot - Public snapshot.
 * @returns {string} Text for the agent tool.
 */
export function renderReport(snapshot) {
  const latest = snapshot.latest
  const lines = [
    'Desktop upstream update check. Staged rollout is ignored. This tool cannot download or install.',
    `channel: ${snapshot.channel ?? 'unavailable'}`,
    `installed: ${snapshot.currentVersion ?? 'unknown'}`,
    `cadence: ${snapshot.cadence}`,
    `phase: ${snapshot.phase}`,
  ]
  if (latest && typeof latest === 'object') {
    lines.push(`upstream: ${latest.version ?? 'unknown'}`)
    if (latest.stagingPercentage !== undefined && latest.stagingPercentage !== null) {
      lines.push(`stagingPercentage: ${latest.stagingPercentage} (reported only; it does not hide the build)`)
    }
    if (typeof latest.releaseDate === 'string') lines.push(`releaseDate: ${latest.releaseDate}`)
  }
  if (snapshot.prompt === true) lines.push('The desktop UI is asking the user to confirm the update.')
  if (snapshot.phase === 'armed') lines.push('A verified installer is waiting for the user to quit DeepSeek Harness from the tray.')
  const error = snapshot.error
  if (error && typeof error === 'object') lines.push(`error: ${error.code}: ${error.detail}`)
  if (snapshot.applicable !== true) lines.push('The settings row is shown only while the desktop development channel is selected.')
  const alpha = snapshot.alpha
  if (alpha && typeof alpha === 'object') {
    lines.push('')
    lines.push('Alpha build monitoring: the desktop clones the upstream tags and hands the build to a new session.')
    lines.push(`alpha monitoring: ${alpha.enabled === true ? 'on' : 'off'}`)
    lines.push(`alpha source: ${alpha.path || 'no source directory configured'}`)
    if (alpha.latest && typeof alpha.latest === 'object') lines.push(`alpha upstream: ${alpha.latest.tag ?? alpha.latest.version ?? 'unknown'}`)
    lines.push(`alpha phase: ${alpha.phase}`)
    if (alpha.keepSource !== true) lines.push('The source checkout is removed after the installed version catches up.')
    if (alpha.handoff && typeof alpha.handoff === 'object' && alpha.handoff.version) lines.push(`alpha hand-off: ${alpha.handoff.version}`)
    if (alpha.error && typeof alpha.error === 'object') lines.push(`alpha error: ${alpha.error.code}: ${alpha.error.detail}`)
    if (alpha.phase === 'ready') lines.push('A new session is about to receive the build prompt.')
  }
  return lines.join('\n')
}
