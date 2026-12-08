import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  channelFeedUrl,
  compareVersions,
  isNewerVersion,
  parseFeedYaml,
  parseVersion,
  parseYamlMapping,
  resolveFeedFileUrl,
  selectRelease,
} from '../lib/versions.js'

const FEED_URL = 'https://download.deepseek.com/dsh-desk/feeds/win-x64/'

const SAMPLE = `version: 0.2.2-rc.3
files:
  - url: deepseek-harness-0.2.2-rc.3-win-x64.exe
    size: 299595752
    sha512: GiJfUJ8Z+j2X0Q==
  - url: deepseek-harness-0.2.2-rc.3-win-x64.exe.blockmap
    size: 3210
    sha512: AA==
path: deepseek-harness-0.2.2-rc.3-win-x64.exe
sha512: GiJfUJ8Z+j2X0Q==
stagingPercentage: 100
releaseDate: '2026-11-13T07:31:42.937Z'
`

test('parseFeedYaml reads the electron-builder fields', () => {
  const document = parseFeedYaml(SAMPLE)
  assert.equal(document.version, '0.2.2-rc.3')
  assert.equal(document.path, 'deepseek-harness-0.2.2-rc.3-win-x64.exe')
  assert.equal(document.stagingPercentage, 100)
  assert.equal(document.releaseDate, '2026-11-13T07:31:42.937Z')
  assert.equal(document.files.length, 2)
  assert.equal(document.files[0].size, 299595752)
  assert.equal(document.files[0].sha512, 'GiJfUJ8Z+j2X0Q==')
})

test('parseYamlMapping keeps unknown keys and handles quoted scalars', () => {
  const document = parseYamlMapping("version: '0.3.0'\ncustom: yes\nchannel: nightly\n")
  assert.equal(document.version, '0.3.0')
  assert.equal(document.channel, 'nightly')
  assert.equal(document.custom, 'yes')
})

test('channelFeedUrl picks the channel document', () => {
  assert.equal(channelFeedUrl(FEED_URL, 'nightly'), `${FEED_URL}nightly.yml`)
  assert.equal(channelFeedUrl('https://example.com/feeds/win-x64', 'stable'), 'https://example.com/feeds/win-x64/stable.yml')
  assert.equal(channelFeedUrl(FEED_URL, 'latest'), `${FEED_URL}latest.yml`)
})

test('resolveFeedFileUrl resolves relative and absolute references', () => {
  assert.equal(resolveFeedFileUrl(FEED_URL, 'app.exe'), `${FEED_URL}app.exe`)
  assert.equal(resolveFeedFileUrl(FEED_URL, 'https://cdn.example.com/app.exe'), 'https://cdn.example.com/app.exe')
})

test('selectRelease prefers the executable and resolves its URL', () => {
  const document = parseFeedYaml(SAMPLE)
  const release = selectRelease(document, FEED_URL)
  assert.equal(release.version, '0.2.2-rc.3')
  assert.equal(release.url, `${FEED_URL}deepseek-harness-0.2.2-rc.3-win-x64.exe`)
  assert.equal(release.sha512, 'GiJfUJ8Z+j2X0Q==')
  assert.equal(release.size, 299595752)
  assert.equal(release.stagingPercentage, 100)
})

test('selectRelease ignores a blockmap listed before the executable', () => {
  const document = {
    version: '0.2.2-rc.3',
    files: [
      { url: `${FEED_URL}deepseek-harness-0.2.2-rc.3-win-x64.exe.blockmap`, size: 3210, sha512: 'AA==' },
      { url: `${FEED_URL}deepseek-harness-0.2.2-rc.3-win-x64.exe`, size: 299595752, sha512: 'GiJfUJ8Z+j2X0Q==' },
    ],
  }
  const release = selectRelease(document, FEED_URL)
  assert.equal(release.url, `${FEED_URL}deepseek-harness-0.2.2-rc.3-win-x64.exe`)
  assert.equal(release.size, 299595752)
  assert.equal(release.sha512, 'GiJfUJ8Z+j2X0Q==')
})

test('selectRelease falls back to the top-level path and digest', () => {
  const release = selectRelease({ version: '0.2.2', path: 'app.exe', sha512: 'AA==', size: undefined }, FEED_URL)
  assert.equal(release.url, `${FEED_URL}app.exe`)
  assert.equal(release.sha512, 'AA==')
  assert.equal(release.size, null)
})

test('selectRelease refuses an installer on another host', () => {
  assert.throws(
    () => selectRelease({ version: '0.2.2', path: 'https://evil.example.com/app.exe', sha512: 'AA==' }, FEED_URL),
    (error) => error.code === 'download',
  )
})

test('selectRelease rejects incomplete feeds', () => {
  assert.throws(() => selectRelease({ sha512: 'AA==' }, FEED_URL), (error) => error.code === 'parse')
  assert.throws(() => selectRelease({ version: '0.2.2', sha512: 'AA==' }, FEED_URL), (error) => error.code === 'parse')
  assert.throws(() => selectRelease({ version: '0.2.2', path: 'app.exe' }, FEED_URL), (error) => error.code === 'parse')
})

test('parseVersion accepts optional v and build metadata', () => {
  assert.deepEqual(parseVersion('v0.2.3-alpha.2+build.7').core, [0, 2, 3])
  assert.deepEqual(parseVersion('0.2.3-alpha.2+build.7').prerelease, ['alpha', '2'])
  assert.equal(parseVersion('not-a-version'), null)
})

test('compareVersions follows semantic-version precedence', () => {
  assert.ok(compareVersions('0.2.2-rc.3', '0.2.2') < 0)
  assert.ok(compareVersions('0.2.3-alpha.2', '0.2.3-alpha.10') < 0)
  assert.ok(compareVersions('0.2.3-alpha', '0.2.3-alpha.1') < 0)
  assert.ok(compareVersions('0.2.3', '0.2.4') < 0)
  assert.equal(compareVersions('0.2.3', '0.2.3'), 0)
  assert.throws(() => compareVersions('0.2.3', 'bad'))
})

test('isNewerVersion compares strictly', () => {
  assert.equal(isNewerVersion('0.2.3', '0.2.2'), true)
  assert.equal(isNewerVersion('0.2.3-alpha.2', '0.2.3-alpha.1'), true)
  assert.equal(isNewerVersion('0.2.3', '0.2.3'), false)
  assert.equal(isNewerVersion('0.2.2', '0.2.3'), false)
})
