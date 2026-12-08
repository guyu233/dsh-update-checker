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
  const alpha = alphaSnapshot(facts, state, settings)
  assert.equal(alpha.applicable, true)
  assert.equal(alpha.currentVersion, '0.2.3-alpha.4')
  assert.equal(alpha.phase, 'idle')
})
