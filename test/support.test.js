import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asError, checkedRecently, describe, processAlive } from '../lib/core.js'
import { sameDigest } from '../lib/installer.js'
import { renderReport } from '../lib/api.js'

test('describe returns a single readable line', () => {
  assert.equal(describe(new Error('boom')), 'boom')
  assert.equal(describe('plain'), 'plain')
})

test('asError keeps known codes and truncates detail', () => {
  assert.deepEqual(asError(Object.assign(new Error('bad feed'), { code: 'feed' })), { code: 'feed', detail: 'bad feed' })
  assert.deepEqual(asError(Object.assign(new Error('odd'), { code: 'unexpected' })).code, 'generic')
  assert.equal(asError(new Error('x'.repeat(400))).detail.length, 300)
})

test('checkedRecently compares against the supplied clock', () => {
  const now = Date.parse('2026-12-08T10:00:00.000Z')
  assert.equal(checkedRecently('2026-12-08T09:00:00.000Z', now), true)
  assert.equal(checkedRecently('2026-12-06T09:00:00.000Z', now), false)
  assert.equal(checkedRecently(null, now), false)
  assert.equal(checkedRecently('not-a-date', now), false)
})

test('processAlive accepts live pids only', () => {
  assert.equal(processAlive(process.pid), true)
  assert.equal(processAlive(0), false)
  assert.equal(processAlive(-1), false)
  assert.equal(processAlive(1.5), false)
})

test('sameDigest requires identical base64 digests', () => {
  assert.equal(sameDigest('AAAA', 'AAAA'), true)
  assert.equal(sameDigest('AAAA', 'AAAB'), false)
  assert.equal(sameDigest('AAAA', 'AAA'), false)
})

test('renderReport names the channel, versions, and installer picker state', () => {
  const report = renderReport({
    applicable: true,
    channel: 'nightly',
    currentVersion: '0.2.2-rc.5',
    cadence: 'daily',
    phase: 'available',
    latest: { version: '0.2.3', releaseDate: '2026-12-01T00:00:00.000Z', stagingPercentage: 10 },
    prompt: true,
    alpha: {
      enabled: true,
      phase: 'available',
      selected: { version: '0.2.3-alpha.4', source: 'github', kind: 'alpha' },
      catalog: [
        { version: '0.2.3-alpha.4', source: 'github', kind: 'alpha' },
        { version: '0.2.2-rc.5', source: 'official', kind: 'rc' },
      ],
      advanced: { proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7890' },
    },
  })
  assert.match(report, /channel: nightly/)
  assert.match(report, /installed: 0\.2\.2-rc\.5/)
  assert.match(report, /upstream: 0\.2\.3/)
  assert.match(report, /stagingPercentage: 10/)
  assert.match(report, /installer picker monitoring: on/)
  assert.match(report, /download proxy: custom \(http:\/\/127\.0\.0\.1:7890\)/)
  assert.match(report, /0\.2\.3-alpha\.4 \(alpha · github, unofficial\)/)
  assert.match(report, /0\.2\.2-rc\.5 \(rc; official\)/)
  assert.match(report, /cannot download or install/)
})

test('renderReport explains a hidden row and an armed installer', () => {
  const report = renderReport({
    applicable: false,
    channel: null,
    currentVersion: null,
    cadence: 'launch',
    phase: 'armed',
    error: { code: 'install', detail: 'no waiter' },
  })
  assert.match(report, /only while the desktop development channel is selected/)
  assert.match(report, /A verified installer is waiting/)
  assert.match(report, /error: install: no waiter/)
})
