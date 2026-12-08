/**
 * Plain-text report for the `dsh_update_check` agent tool. It never includes
 * an install action; the user confirms both the update and the pre-release
 * installer in Settings → General.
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
    lines.push('Pre-release installer monitoring (alpha/rc): installers are downloaded from the official bin directory or the user\'s GitHub releases; the source tree is not cloned or built.')
    lines.push(`pre-release monitoring: ${alpha.enabled === true ? 'on' : 'off'}`)
    if (alpha.advanced && typeof alpha.advanced === 'object' && typeof alpha.advanced.proxyMode === 'string') {
      lines.push(`download proxy: ${alpha.advanced.proxyMode}${alpha.advanced.proxyMode === 'custom' && alpha.advanced.proxyUrl ? ` (${alpha.advanced.proxyUrl})` : ''}`)
    }
    if (alpha.latest && typeof alpha.latest === 'object') {
      lines.push(`pre-release installer: ${alpha.latest.version ?? 'unknown'} (${alpha.latest.source ?? 'unknown source'})`)
    }
    lines.push(`pre-release phase: ${alpha.phase}`)
    if (alpha.handoff && typeof alpha.handoff === 'object' && alpha.handoff.version) {
      lines.push(`pre-release hand-off: ${alpha.handoff.version} (${alpha.handoff.waiting === true ? 'waiting for the app to quit' : 'waiter is not running'})`)
    }
    if (alpha.error && typeof alpha.error === 'object') lines.push(`pre-release error: ${alpha.error.code}: ${alpha.error.detail}`)
    if (alpha.phase === 'armed') lines.push('A verified pre-release installer is waiting for the user to quit DeepSeek Harness from the tray.')
    if (alpha.phase === 'downloading') lines.push('The pre-release installer is downloading.')
    if (alpha.phase === 'verifying') lines.push('The pre-release installer is being verified.')
  }
  return lines.join('\n')
}
