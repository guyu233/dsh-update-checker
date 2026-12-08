/**
 * Public host surface: report text, the agent tool, and the dispatch service.
 */

import { PACKAGE, asError, emptyView, runtime } from './core.js'
import { normalizeCadence, readDesktop, readSettings, readState, saveAlphaConfig, saveCadence, writeState } from './config.js'
import { isNewerVersion } from './versions.js'
import { considerAlphaAuto, considerAuto, startAlphaCheck, startAlphaDownload, startCheck, startUpdate } from './flows.js'
import { publish } from './view.js'

/**
 * Plain-text report for the `dsh_update_check` agent tool. It never includes
 * an install action; the user confirms both the update and the pre-release
 * installer in Settings → General.
 *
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

/**
 * Registration of the `dsh_update_check` agent tool. The tool reports the
 * version comparison and the pre-release installer state; it cannot download,
 * install, or start a build. Both actions require a confirmation in
 * Settings → General.
 *
 */


/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {(options: Record<string, unknown>) => unknown} defineTool - Tool factory from `@deepseek-ai/dsh-tools`.
 * @returns {unknown} The disposer returned by `ctx.tools.register`.
 */
export function registerUpdateTool(ctx, defineTool) {
  return ctx.tools.register(defineTool({
    name: 'dsh_update_check',
    description:
      'Check the desktop development-channel feed for a newer installer and ignore staged-rollout percentage. ' +
      'Also reports pre-release installer monitoring: the newest alpha/rc version with a Windows x64 installer, whether it comes from the official channel or the user\'s GitHub releases, and whether a verified installer is waiting for the app to quit. ' +
      'Use it when the user asks whether an update exists or why the built-in updater shows no update. ' +
      'It cannot download or install; the user confirms both in Settings, General.',
    parameters: {
      refresh: {
        type: 'boolean',
        description: 'Fetch the upstream feed again. Omit or false to return the latest snapshot without a new request.',
      },
      cadence: {
        type: 'string',
        description: 'Set the automatic check to launch (every desktop start), daily, or off. Omit unless the user asked to change it.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { report: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.report }],
    },
    async execute(args) {
      const requested = normalizeCadence(args?.cadence)
      if (requested) await saveCadence(ctx, requested)
      if (args?.refresh === true && readSettings(ctx).enabled) await startAlphaCheck(true)
      const snapshot = args?.refresh === true ? await startCheck(true) : await publish()
      return { report: renderReport(snapshot) }
    },
  }))
}

/**
 * The dispatch service exposed to the client over the typert gateway. Methods
 * mirror the endpoint names in client.js; installer paths never cross the wire.
 *
 * `update` is reachable from the settings UI only; the agent tool does not
 * expose it.
 *
 */


/**
 * @param {typeof import('@deepseek-ai/cordis').Service} Service - Cordis service base class.
 * @returns {typeof import('@deepseek-ai/cordis').Service} The dispatch service class.
 */
export function createUpdateDispatch(Service) {
  return class UpdateDispatch extends Service {
    /**
     * @param {import('@deepseek-ai/cordis').Context} ctx - Owning context.
     */
    constructor(ctx) {
      super(ctx, PACKAGE)
      this.typertRemote = Object.freeze({
        service: this,
        serviceKey: PACKAGE,
        namespace: PACKAGE,
      })
    }

    /** @returns {Promise<Record<string, unknown>>} The current snapshot. */
    status() {
      if (runtime.hostContext === null) return Promise.resolve({ ...emptyView(), error: { code: 'config', detail: 'plugin is not active' } })
      return publish()
    }

    /**
     * @param {{manual?: boolean} | undefined} args - Set manual to reopen a skipped version.
     * @returns {Promise<Record<string, unknown>>} The check result.
     */
    check(args) {
      if (runtime.hostContext === null) return Promise.resolve({ ...emptyView(), error: { code: 'config', detail: 'plugin is not active' } })
      return startCheck(args?.manual === true)
    }

    /** @returns {Promise<Record<string, unknown>>} The alpha snapshot. */
    alphaStatus() {
      if (runtime.hostContext === null) return Promise.resolve({ ...emptyView(), error: { code: 'config', detail: 'plugin is not active' } })
      return publish()
    }

    /**
     * @param {{manual?: boolean} | undefined} args - Set manual to reopen a skipped version.
     * @returns {Promise<Record<string, unknown>>} The alpha check result.
     */
    alphaCheck(args) {
      if (runtime.hostContext === null) return Promise.resolve({ ...emptyView(), error: { code: 'config', detail: 'plugin is not active' } })
      return startAlphaCheck(args?.manual === true)
    }

    /**
     * @param {Record<string, unknown> | undefined} args - Pre-release switch, post-install cleanup, and download-proxy choice.
     * @returns {Promise<Record<string, unknown>>} The snapshot after the write.
     */
    async alphaConfig(args) {
      const ctx = runtime.hostContext
      if (ctx === null) {
        runtime.alphaView.error = { code: 'config', detail: 'plugin is not active' }
        return publish()
      }
      try {
        await saveAlphaConfig(ctx, args)
        runtime.alphaView.error = null
        if (args?.enabled === false) runtime.alphaView.prompt = false
        if (args?.enabled === true) void considerAlphaAuto()
      } catch (error) {
        runtime.alphaView.error = asError(error)
      }
      return publish()
    }

    /**
     * @param {{version?: string} | undefined} args - Version the confirmation showed.
     * @returns {Promise<Record<string, unknown>>} The snapshot after download, verification, and hand-off.
     */
    alphaDownload(args) {
      const version = typeof args?.version === 'string' ? args.version : ''
      if (version === '' || runtime.alphaView.latest?.version !== version) {
        runtime.alphaView.prompt = false
        runtime.alphaView.error = { code: 'busy', detail: 'confirmation is stale' }
        return publish()
      }
      return startAlphaDownload(version)
    }

    /** @returns {Promise<Record<string, unknown>>} The snapshot with the alpha prompt closed. */
    async alphaLater() {
      runtime.alphaView.prompt = false
      runtime.alphaView.error = null
      return publish()
    }

    /**
     * Reopen the pre-release confirmation for the installer already found.
     * @returns {Promise<Record<string, unknown>>} The snapshot.
     */
    async alphaAsk() {
      const desktop = await readDesktop()
      const version = runtime.alphaView.latest?.version
      if (typeof version === 'string' && desktop.currentVersion !== null && isNewerVersion(version, desktop.currentVersion)) {
        runtime.alphaView.phase = 'available'
        runtime.alphaView.prompt = true
        runtime.alphaView.error = null
      }
      return publish()
    }

    /**
     * @param {{version?: string} | undefined} args - Version to stop asking about.
     * @returns {Promise<Record<string, unknown>>} The snapshot.
     */
    async alphaDismiss(args) {
      const version = typeof args?.version === 'string' ? args.version : runtime.alphaView.latest?.version
      const state = await readState()
      if (typeof version === 'string' && version !== '') state.alpha.dismissedVersion = version
      runtime.alphaView.prompt = false
      await writeState(state).catch((error) => {
        runtime.alphaView.error = asError(error)
      })
      return publish()
    }

    /**
     * @param {{cadence?: string} | undefined} args - Next cadence.
     * @returns {Promise<Record<string, unknown>>} The snapshot after the write.
     */
    async setCadence(args) {
      const ctx = runtime.hostContext
      const cadence = normalizeCadence(args?.cadence)
      if (!ctx || cadence === null) {
        runtime.view.error = { code: 'config', detail: 'cadence must be launch, daily, or off' }
        return publish()
      }
      try {
        await saveCadence(ctx, cadence)
        if (cadence !== 'off') {
          runtime.sessionChecked = false
          void considerAuto()
        }
        runtime.view.error = null
      } catch (error) {
        runtime.view.error = asError(error)
      }
      return publish()
    }

    /**
     * @param {{version?: string} | undefined} args - Version to stop asking about.
     * @returns {Promise<Record<string, unknown>>} The snapshot.
     */
    async dismiss(args) {
      const version = typeof args?.version === 'string' ? args.version : runtime.view.latest?.version
      const state = await readState()
      if (typeof version === 'string' && version !== '') state.dismissedVersion = version
      runtime.view.prompt = false
      runtime.view.attention = false
      await writeState(state).catch((error) => {
        runtime.view.error = asError(error)
      })
      return publish()
    }

    /** @returns {Promise<Record<string, unknown>>} The snapshot with the prompt closed. */
    async later() {
      runtime.view.prompt = false
      runtime.view.attention = false
      return publish()
    }

    /**
     * Reopen the confirmation for the build already found. Does not download.
     * @returns {Promise<Record<string, unknown>>} The snapshot.
     */
    async ask() {
      const desktop = await readDesktop()
      const version = runtime.view.latest?.version
      if (typeof version === 'string' && desktop.currentVersion !== null && isNewerVersion(version, desktop.currentVersion)) {
        runtime.view.prompt = true
        runtime.view.attention = false
        runtime.view.error = null
      }
      return publish()
    }

    /**
     * @param {{version?: string} | undefined} args - The version shown in the confirmation.
     * @returns {Promise<Record<string, unknown>>} The snapshot after download, verification, and handoff.
     */
    update(args) {
      const version = typeof args?.version === 'string' ? args.version : ''
      if (version === '' || runtime.view.latest?.version !== version) {
        runtime.view.error = { code: 'busy', detail: 'confirmation is stale' }
        runtime.view.prompt = false
        runtime.view.attention = true
        return publish()
      }
      return startUpdate(version)
    }
  }
}
