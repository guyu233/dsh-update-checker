import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { PACKAGE, statePath } from '../lib/core.js'
import { readSettings, readState, writeState } from '../lib/config.js'

const temporary = await mkdtemp(join(tmpdir(), 'dsh-config-'))
const previousLocalAppData = process.env.LOCALAPPDATA
process.env.LOCALAPPDATA = temporary

after(async () => {
  if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
  else process.env.LOCALAPPDATA = previousLocalAppData
  await rm(temporary, { recursive: true, force: true })
})

test('readSettings reads cadence, alpha switch, cleanup, and proxy once', async () => {
  let reads = 0
  const ctx = {
    configEditor: {
      entries() {
        reads += 1
        return [{
          options: {
            name: PACKAGE,
            config: {
              cadence: 'daily',
              alphaEnabled: true,
              source: { deleteInstaller: true },
              proxy: { mode: 'custom', url: 'http://127.0.0.1:8080' },
            },
          },
        }]
      },
    },
  }
  const settings = await readSettings(ctx)
  assert.equal(reads, 1)
  assert.deepEqual(settings, {
    cadence: 'daily',
    enabled: true,
    deleteInstaller: true,
    proxy: { mode: 'custom', url: 'http://127.0.0.1:8080' },
  })
})

test('readSettings falls back to safe defaults without a profile', async () => {
  const settings = await readSettings(null)
  assert.deepEqual(settings, {
    cadence: 'launch',
    enabled: false,
    deleteInstaller: false,
    proxy: { mode: 'system', url: '' },
  })
})

test('readState keeps a fresh copy after a write instead of rereading the file', async () => {
  const state = {
    lastCheckedAt: '2026-12-08T01:00:00.000Z',
    dismissedVersion: null,
    handoff: null,
    alpha: { lastCheckedAt: null, dismissedVersion: null, latest: null, handoff: null },
  }
  await writeState(state)
  await rm(statePath(), { force: true })

  const cached = await readState()
  assert.equal(cached.lastCheckedAt, state.lastCheckedAt)
  cached.alpha.lastCheckedAt = 'mutated'
  const again = await readState()
  assert.equal(again.alpha.lastCheckedAt, null)
})
