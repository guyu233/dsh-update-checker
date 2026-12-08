/**
 * dsh-update-checker — read the desktop upstream feed directly.
 *
 * The packaged updater drops a build when this machine's anonymous staging id
 * falls outside `stagingPercentage`. The feed itself still lists that build.
 * This plugin compares versions only: the percentage is reported, never applied.
 * Download and install run only after the user confirms in the desktop UI.
 * There is no agent tool that can start the installer.
 *
 * The host half is assembled here; the flow itself lives in `lib/`:
 *
 *   constants  shared timeouts and the package name
 *   runtime    mutable state for this loaded copy of the plugin
 *   paths      data directory and desktop shell paths
 *   state      durable state.json
 *   desktop    installed version, channel, and feed URL
 *   settings   profile reads and writes
 *   feed       pure feed parsing, version comparison, release selection
 *   http       one deadline-bounded GET
 *   installer  download, SHA-512, Authenticode, and the detached waiter
 *   update     the upstream update flow
 *   alpha      pure alpha tag helpers
 *   git        clone, fetch, checkout, and cleanup of the source tree
 *   alpha-run  the alpha check and build hand-off flow
 *   view       the public snapshot
 *   service    the typert dispatch service
 *   tool       the `dsh_update_check` agent tool
 *
 * @module dsh-update-checker
 */

import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe } from './lib/errors.js'
import { runtime } from './lib/runtime.js'
import { createUpdateDispatch } from './lib/service.js'
import { registerUpdateTool } from './lib/tool.js'
import { considerAuto } from './lib/update.js'
import { considerAlphaAuto, settleAlpha } from './lib/alpha-run.js'

/**
 * Load a DSH package this plugin extends. A linked directory install keeps its own
 * `node_modules`, so bare specifiers resolve through the running installation's
 * resolution layer; an unpacked or relocated desktop build is served by the explicit
 * `app.asar` fallback, which is only attempted when the specifier does not resolve.
 * @param {string} name - Package name, such as `@deepseek-ai/cordis`.
 * @param {string} relative - ESM entry inside that package, used by the fallback.
 * @returns {Promise<Record<string, unknown>>} The module namespace.
 */
async function importDesktopPackage(name, relative) {
  try {
    return await import(name)
  } catch (error) {
    // Only an unresolved specifier of this package earns the fallback; a missing
    // dependency inside a package that did resolve must surface unchanged.
    const unresolved = error?.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes(`'${name}'`)
    if (!unresolved) throw error
    const file = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', name, relative)
    return import(pathToFileURL(file).href)
  }
}

const [{ Service }, tools, schema] = await Promise.all([
  importDesktopPackage('@deepseek-ai/cordis', 'lib/index.js'),
  importDesktopPackage('@deepseek-ai/dsh-tools', 'lib/index.js'),
  importDesktopPackage('@deepseek-ai/schemastery', 'lib/index.mjs'),
])
const { defineTool } = tools
const z = schema.default

export const name = 'dsh-update-checker'
export const inject = ['configEditor', 'tools']

/** `launch` checks once per desktop start; `daily` at most once each 24 hours; `off` only when asked. */
export const Config = z.object({
  cadence: z.string().default('launch').volatile(),
  /** Alpha monitoring reads the GitHub tags of the upstream repository. */
  alphaEnabled: z.boolean().default(false).volatile(),
  /** Source checkout, toolchain hints, and post-install cleanup. */
  source: z.object({
    directory: z.string().default('').volatile(),
    nodePath: z.string().default('').volatile(),
    registry: z.string().default('').volatile(),
    certificateFile: z.string().default('').volatile(),
    signTool: z.string().default('').volatile(),
    keyContainer: z.string().default('').volatile(),
    signatureCacheDir: z.string().default('').volatile(),
    deleteInstaller: z.boolean().default(false).volatile(),
    deleteSource: z.boolean().default(false).volatile(),
  }),
})

const UpdateDispatch = createUpdateDispatch(Service)

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {Record<string, unknown>} config - Activation config.
 * @returns {void}
 */
export function apply(ctx, config) {
  runtime.hostContext = ctx
  runtime.activationConfig = config ?? {}
  ctx.effect(() => () => {
    if (runtime.hostContext === ctx) runtime.hostContext = null
  }, 'dsh-update-checker: release the host context')

  ctx.effect(() => {
    const timer = setTimeout(() => {
      void settleAlpha()
    }, 2000)
    return () => clearTimeout(timer)
  }, 'dsh-update-checker: settle the previous alpha hand-off')

  ctx.effect(() => {
    const timer = setTimeout(() => {
      void considerAuto()
      void considerAlphaAuto()
    }, 8000)
    return () => clearTimeout(timer)
  }, 'dsh-update-checker: automatic upstream check')

  ctx.effect(() => {
    try {
      return registerUpdateTool(ctx, defineTool)
    } catch (error) {
      ctx.logger?.warn?.('dsh-update-checker: could not register the check tool: %s', describe(error))
    }
  }, 'dsh-update-checker: upstream check tool')

  try {
    ctx.plugin(UpdateDispatch)
  } catch (error) {
    ctx.logger?.warn?.('dsh-update-checker: could not start the dispatch service: %s', describe(error))
  }
}
