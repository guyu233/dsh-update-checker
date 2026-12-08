/**
 * Registration of the `dsh_update_check` agent tool. The tool reports the
 * version comparison and the alpha state; it cannot download, install, or start
 * a build. Both actions require a confirmation in Settings → General.
 *
 * @module dsh-update-checker/lib/tool
 */

import { normalizeCadence, readAlphaSettings, saveCadence } from './settings.js'
import { startAlphaCheck } from './alpha-run.js'
import { renderReport } from './report.js'
import { startCheck } from './update.js'
import { publish } from './view.js'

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
      'Also reports the alpha-tag monitor: the newest upstream alpha version, the configured source directory, and whether a build was handed to a session. ' +
      'Use it when the user asks whether an update exists or why the built-in updater shows no update. ' +
      'It cannot download or install, and it cannot start a build; the user confirms both in Settings, General.',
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
      if (args?.refresh === true && readAlphaSettings(ctx).enabled) await startAlphaCheck(true)
      const snapshot = args?.refresh === true ? await startCheck(true) : await publish()
      return { report: renderReport(snapshot) }
    },
  }))
}
