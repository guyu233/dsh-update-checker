import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-update-checker-test-'))
process.env.LOCALAPPDATA = dataRoot
process.env.APPDATA = dataRoot

const host = await import('../index.js')

after(async () => {
  await rm(dataRoot, { recursive: true, force: true })
})

test('the host entry exports the plugin contract', () => {
  assert.equal(host.name, 'dsh-update-checker')
  assert.deepEqual(host.inject, ['configEditor', 'tools'])
  assert.equal(typeof host.apply, 'function')
  assert.ok(host.Config !== null && typeof host.Config === 'object')
})

test('the client places both rows in the Version & Updates group', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const registrations = source.match(/name: 'settings\.general\.group\.updates\.item'/gu) ?? []
  assert.equal(registrations.length, 2)
  assert.equal(source.includes("name: 'settings.general.item'"), false)
})

test('apply registers the service, the tool, and the timed checks', async () => {
  const effects = []
  let ServiceClass = null
  let registeredTool = null
  const ctx = {
    effect(fn, label) {
      effects.push({ label, dispose: fn() })
    },
    plugin(value) {
      ServiceClass = value
    },
    configEditor: { entries: () => [], edit: async () => {} },
    fiber: { entry: undefined },
    tools: {
      register(value) {
        registeredTool = value
        return () => {}
      },
    },
    logger: { warn() {} },
    get() {
      return undefined
    },
  }

  host.apply(ctx, { cadence: 'launch' })
  assert.equal(effects.length, 4)
  assert.deepEqual(effects.map((entry) => entry.label), [
    'dsh-update-checker: release the host context',
    'dsh-update-checker: settle the previous pre-release hand-off',
    'dsh-update-checker: automatic upstream check',
    'dsh-update-checker: upstream check tool',
  ])
  assert.ok(ServiceClass !== null)
  assert.equal(registeredTool.name, 'dsh_update_check')
  assert.equal(typeof registeredTool.execute, 'function')

  const service = new ServiceClass(ctx)
  const snapshot = await service.status()
  assert.equal(snapshot.applicable, false)
  assert.equal(snapshot.phase, 'idle')
  assert.equal(snapshot.alpha.phase, 'idle')
  assert.equal(typeof snapshot.cadence, 'string')

  const checked = await service.check()
  assert.equal(checked.phase, 'idle')
  assert.equal(checked.latest, null)

  const cadence = await service.setCadence({ cadence: 'off' })
  assert.equal(cadence.error.code, 'config')
  assert.equal(cadence.cadence, 'launch')

  for (const entry of effects) {
    if (typeof entry.dispose === 'function') entry.dispose()
  }
})
