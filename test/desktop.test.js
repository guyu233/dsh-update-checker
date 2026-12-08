import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { after, test } from 'node:test'

const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-'))
const install = join(root, 'DeepSeek Harness')
const resources = join(install, 'resources')
const runtimeManifest = join(resources, 'app.asar', 'dsh', 'package.json')
const rootManifest = join(resources, 'app.asar', 'package.json')
const updateYaml = join(resources, 'app-update.yml')
const settings = join(root, 'appdata', '@deepseek-ai', 'dsh-desktop', 'desktop', 'settings.json')

process.env.APPDATA = join(root, 'appdata')
Object.defineProperty(process, 'execPath', { value: join(install, 'DeepSeek Harness.exe') })

const { readDesktop, clearDesktopCache } = await import('../lib/config.js')
const { alphaSnapshot } = await import('../lib/view.js')
const { runtime } = await import('../lib/core.js')

async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

after(async () => {
  clearDesktopCache()
  await rm(root, { recursive: true, force: true })
})

test('identifies the desktop from app.asar/dsh/package.json without app-update.yml', { skip: process.platform !== 'win32' }, async () => {
  await writeJson(runtimeManifest, { version: '0.2.3-alpha.4' })
  clearDesktopCache()
  const facts = await readDesktop()
  assert.equal(facts.identified, true)
  assert.equal(facts.currentVersion, '0.2.3-alpha.4')
  assert.equal(facts.applicable, false)
  assert.equal(facts.channel, 'nightly')
  assert.equal(facts.feedUrl, null)
})

test('reads develop as the nightly channel and enables the stable row with a feed', { skip: process.platform !== 'win32' }, async () => {
  await writeFile(updateYaml, 'url: https://download.deepseek.com/dsh-desk/feeds/win-x64/\n', 'utf8')
  await writeJson(settings, { updates: { channel: 'develop' } })
  clearDesktopCache()
  const facts = await readDesktop()
  assert.equal(facts.identified, true)
  assert.equal(facts.applicable, true)
  assert.equal(facts.channel, 'nightly')
  assert.equal(facts.feedUrl, 'https://download.deepseek.com/dsh-desk/feeds/win-x64/')
})

test('prefers a root manifest when a standard build has one', { skip: process.platform !== 'win32' }, async () => {
  await writeJson(rootManifest, { version: '9.9.9' })
  clearDesktopCache()
  const facts = await readDesktop()
  assert.equal(facts.currentVersion, '9.9.9')
})

test('keeps the stable row hidden when the channel is stable', { skip: process.platform !== 'win32' }, async () => {
  await writeJson(settings, { updates: { channel: 'stable' } })
  clearDesktopCache()
  const facts = await readDesktop()
  assert.equal(facts.identified, true)
  assert.equal(facts.applicable, false)
  assert.equal(facts.channel, 'stable')
})

test('alpha/rc is available from an identified desktop even when the stable feed is missing', () => {
  const facts = { applicable: false, identified: true, currentVersion: '0.2.3-alpha.4', channel: 'stable', feedUrl: null, installDir: 'C:\\Program Files\\DeepSeek Harness', reason: 'feed' }
  const state = { alpha: { handoff: null, latest: null, lastCheckedAt: null, dismissedVersion: null } }
  const settings = { enabled: false, deleteInstaller: false, cadence: 'launch', proxy: { mode: 'system', url: '' } }
  runtime.alphaView = {
    phase: 'current',
    latest: null,
    selected: null,
    catalog: [],
    error: null,
    prompt: false,
    progress: null,
  }
  const alpha = alphaSnapshot(facts, state, settings)
  assert.equal(alpha.applicable, true)
  assert.equal(alpha.currentVersion, '0.2.3-alpha.4')
  assert.equal(alpha.phase, 'current')
})

test('the picker exposes every catalog entry and permits an older selected version', () => {
  const facts = { applicable: false, identified: true, currentVersion: '0.2.3-alpha.4', channel: 'stable', feedUrl: null, installDir: 'C:\\Program Files\\DeepSeek Harness', reason: 'feed' }
  const state = { alpha: { handoff: null, latest: null, lastCheckedAt: null, dismissedVersion: null } }
  const settings = { enabled: false, deleteInstaller: false, cadence: 'launch', proxy: { mode: 'system', url: '' } }
  const current = { version: '0.2.3-alpha.4', source: 'github', size: 100, kind: 'alpha', url: 'https://example.invalid/alpha.exe' }
  const older = { version: '0.2.2-rc.5', source: 'official', size: 200, kind: 'rc', url: 'https://example.invalid/rc.exe' }
  runtime.alphaView = {
    phase: 'available',
    latest: current,
    selected: older,
    catalog: [current, older],
    error: null,
    prompt: false,
    progress: null,
  }
  const alpha = alphaSnapshot(facts, state, settings)
  assert.equal(alpha.catalog.length, 2)
  assert.equal('url' in alpha.catalog[0], false)
  assert.equal(alpha.selected.version, '0.2.2-rc.5')
  assert.equal(alpha.installable, true)
  assert.equal(alpha.older, true)
  assert.equal(alpha.missingCurrent, false)
  assert.equal(alpha.phase, 'available')
})

test('the picker warns when the installed version is absent from the catalog', () => {
  const facts = { applicable: false, identified: true, currentVersion: '0.2.3-alpha.4', channel: 'stable', feedUrl: null, installDir: 'C:\\Program Files\\DeepSeek Harness', reason: 'feed' }
  const state = { alpha: { handoff: null, latest: null, lastCheckedAt: null, dismissedVersion: null } }
  const settings = { enabled: false, deleteInstaller: false, cadence: 'launch', proxy: { mode: 'system', url: '' } }
  const older = { version: '0.2.3-alpha.3', source: 'official', size: 200, kind: 'alpha', url: 'https://example.invalid/alpha.exe' }
  runtime.alphaView = { phase: 'available', latest: older, selected: older, catalog: [older], error: null, prompt: false, progress: null }
  const alpha = alphaSnapshot(facts, state, settings)
  assert.equal(alpha.missingCurrent, true)
  assert.equal(alpha.older, true)
})

test('an unofficial current build is offered an official replacement when one appears', () => {
  const facts = { applicable: false, identified: true, currentVersion: '0.2.3-alpha.4', channel: 'stable', feedUrl: null, installDir: 'C:\\Program Files\\DeepSeek Harness', reason: 'feed' }
  const state = {
    alpha: {
      handoff: null,
      latest: null,
      lastCheckedAt: null,
      dismissedVersion: null,
      catchUpDismissedVersion: null,
      unofficialCurrent: { version: '0.2.3-alpha.4', source: 'github' },
    },
  }
  const settings = { enabled: false, deleteInstaller: false, cadence: 'launch', proxy: { mode: 'system', url: '' } }
  const official = { version: '0.2.3-alpha.4', source: 'official', size: 200, kind: 'alpha', url: 'https://example.invalid/alpha.exe' }
  runtime.alphaView = { phase: 'current', latest: official, selected: official, catalog: [official], error: null, prompt: true, progress: null }
  const alpha = alphaSnapshot(facts, state, settings)
  assert.equal(alpha.officialCatchUp.version, '0.2.3-alpha.4')
  assert.equal(alpha.prompt, true)
  assert.equal(alpha.installable, false)
})

test('a dismissed official catch-up stops the prompt', () => {
  const facts = { applicable: false, identified: true, currentVersion: '0.2.3-alpha.4', channel: 'stable', feedUrl: null, installDir: 'C:\\Program Files\\DeepSeek Harness', reason: 'feed' }
  const state = {
    alpha: {
      handoff: null,
      latest: null,
      lastCheckedAt: null,
      dismissedVersion: null,
      catchUpDismissedVersion: '0.2.3-alpha.4',
      unofficialCurrent: { version: '0.2.3-alpha.4', source: 'github' },
    },
  }
  const settings = { enabled: false, deleteInstaller: false, cadence: 'launch', proxy: { mode: 'system', url: '' } }
  const official = { version: '0.2.3-alpha.4', source: 'official', size: 200, kind: 'alpha', url: 'https://example.invalid/alpha.exe' }
  runtime.alphaView = { phase: 'current', latest: official, selected: official, catalog: [official], error: null, prompt: true, progress: null }
  const alpha = alphaSnapshot(facts, state, settings)
  assert.equal(alpha.officialCatchUp, null)
  assert.equal(alpha.prompt, false)
})

test('an empty catalog never offers a remembered installer before the first check', () => {
  const facts = { applicable: false, identified: true, currentVersion: '0.2.3-alpha.4', channel: 'stable', feedUrl: null, installDir: 'C:\\Program Files\\DeepSeek Harness', reason: 'feed' }
  const state = {
    alpha: {
      handoff: null,
      latest: { version: '0.2.2-rc.5', source: 'official', size: 200, kind: 'rc' },
      lastCheckedAt: null,
      dismissedVersion: null,
    },
  }
  const settings = { enabled: false, deleteInstaller: false, cadence: 'launch', proxy: { mode: 'system', url: '' } }
  runtime.alphaView = { phase: 'idle', latest: null, selected: null, catalog: [], error: null, prompt: false, progress: null }
  const alpha = alphaSnapshot(facts, state, settings)
  assert.equal(alpha.selected, null)
  assert.equal(alpha.installable, false)
  assert.equal(alpha.phase, 'idle')
  assert.equal(alpha.latest.version, '0.2.2-rc.5')
})
