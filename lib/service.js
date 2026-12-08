/**
 * The dispatch service exposed to the client over the typert gateway. Methods
 * mirror the endpoint names in client.js; the installer path and the source
 * checkout path never cross the wire.
 *
 * `update` is reachable from the settings UI only; the agent tool does not
 * expose it.
 *
 * @module dsh-update-checker/lib/service
 */

import { PACKAGE } from './constants.js'
import { readDesktop } from './desktop.js'
import { asError } from './errors.js'
import { isNewerVersion } from './feed.js'
import { runtime, emptyView } from './runtime.js'
import { normalizeCadence, saveAlphaConfig, saveCadence } from './settings.js'
import { readState, writeState } from './state.js'
import { considerAlphaAuto, settleAlpha, startAlphaCheck, startAlphaStart } from './alpha-run.js'
import { considerAuto, startCheck, startUpdate } from './update.js'
import { publish } from './view.js'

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

    /** @returns {Promise<Record<string, unknown>>} The current snapshot, maybe starting the automatic check. */
    status() {
      if (runtime.hostContext === null) return Promise.resolve({ ...emptyView(), error: { code: 'config', detail: 'plugin is not active' } })
      void considerAuto()
      void considerAlphaAuto()
      void settleAlpha()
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

    /** @returns {Promise<Record<string, unknown>>} The alpha snapshot, maybe starting the automatic check. */
    alphaStatus() {
      if (runtime.hostContext === null) return Promise.resolve({ ...emptyView(), error: { code: 'config', detail: 'plugin is not active' } })
      void considerAlphaAuto()
      void settleAlpha()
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
     * @param {Record<string, unknown> | undefined} args - Alpha switch, source path, and toolchain hints.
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
      } catch (error) {
        runtime.alphaView.error = asError(error)
      }
      return publish()
    }

    /**
     * @param {{version?: string} | undefined} args - Version the confirmation showed.
     * @returns {Promise<Record<string, unknown>>} The snapshot after the clone and workspace registration.
     */
    alphaStart(args) {
      const version = typeof args?.version === 'string' ? args.version : ''
      if (version === '' || runtime.alphaView.latest?.version !== version) {
        runtime.alphaView.prompt = false
        runtime.alphaView.error = { code: 'busy', detail: 'confirmation is stale' }
        return publish()
      }
      return startAlphaStart(version)
    }

    /** @returns {Promise<Record<string, unknown>>} The snapshot with the alpha prompt closed. */
    async alphaLater() {
      runtime.alphaView.prompt = false
      runtime.alphaView.error = null
      return publish()
    }

    /**
     * Reopen the alpha confirmation for the build already found. Does not clone.
     * @returns {Promise<Record<string, unknown>>} The snapshot.
     */
    async alphaAsk() {
      const desktop = await readDesktop()
      const version = runtime.alphaView.latest?.version
      if (typeof version === 'string' && desktop.currentVersion !== null && isNewerVersion(version, desktop.currentVersion)) {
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
     * Confirm that the client placed the prompt in a session, so polling stops
     * offering the hand-off again.
     * @param {{version?: string} | undefined} args - The handed-off version.
     * @returns {Promise<Record<string, unknown>>} The snapshot.
     */
    async alphaConsume(args) {
      const state = await readState()
      const handoff = state.alpha.handoff
      if (handoff !== null && typeof handoff === 'object'
        && (typeof args?.version !== 'string' || handoff.version === args.version)) {
        if (runtime.alphaView.phase === 'ready') {
          runtime.alphaView.phase = 'handed'
          runtime.alphaView.promptText = null
          runtime.alphaView.prompt = false
        }
      }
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
        if (cadence !== 'off') runtime.sessionChecked = false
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
