import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkedProxyUrl,
  gitProxyArgs,
  gitProxyOptions,
  normalizeProxyMode,
  normalizeProxyUrl,
  validProxyMode,
} from '../lib/proxy.js'
import { httpFetch } from '../lib/http.js'
import { runtime } from '../lib/runtime.js'
import { saveAlphaConfig } from '../lib/settings.js'

test('proxy mode accepts the two supported values only', () => {
  assert.equal(validProxyMode('system'), 'system')
  assert.equal(validProxyMode('custom'), 'custom')
  assert.equal(validProxyMode('direct'), null)
  assert.equal(validProxyMode(null), null)
  assert.equal(normalizeProxyMode('custom'), 'custom')
  assert.equal(normalizeProxyMode('anything else'), 'system')
})

test('proxy addresses default to HTTP and keep supported schemes', () => {
  assert.equal(normalizeProxyUrl('127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(normalizeProxyUrl(' http://127.0.0.1:7890 '), 'http://127.0.0.1:7890')
  assert.equal(normalizeProxyUrl('https://proxy.example.com:8443'), 'https://proxy.example.com:8443')
  assert.equal(normalizeProxyUrl('socks5://127.0.0.1:1080'), 'socks5://127.0.0.1:1080')
  assert.equal(normalizeProxyUrl('socks5h://127.0.0.1:1080'), 'socks5://127.0.0.1:1080')
})

test('proxy addresses reject credentials, paths, and incomplete values', () => {
  assert.equal(normalizeProxyUrl(''), '')
  assert.equal(normalizeProxyUrl('http://user:secret@127.0.0.1:7890'), '')
  assert.equal(normalizeProxyUrl('http://127.0.0.1:7890/path'), '')
  assert.equal(normalizeProxyUrl('http://127.0.0.1'), '')
  assert.equal(normalizeProxyUrl('ftp://127.0.0.1:7890'), '')
  assert.equal(normalizeProxyUrl('not a proxy'), '')
})

test('a blank custom address is allowed, an invalid one is not', () => {
  assert.equal(checkedProxyUrl('   '), '')
  assert.equal(checkedProxyUrl('127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(checkedProxyUrl('http://user:secret@127.0.0.1:7890'), null)
  assert.equal(checkedProxyUrl('http://127.0.0.1:7890/path'), null)
})

test('only a custom proxy is passed to git', () => {
  assert.deepEqual(gitProxyArgs({ mode: 'system', url: 'http://127.0.0.1:7890' }), [])
  assert.deepEqual(gitProxyArgs({ mode: 'custom', url: '' }), [])
  assert.deepEqual(gitProxyArgs({ mode: 'custom', url: 'socks5://127.0.0.1:1080' }), [
    '-c', 'http.proxy=socks5://127.0.0.1:1080',
    '-c', 'https.proxy=socks5://127.0.0.1:1080',
  ])
  assert.deepEqual(gitProxyOptions('http://127.0.0.1:7890'), [
    '-c', 'http.proxy=http://127.0.0.1:7890',
    '-c', 'https.proxy=http://127.0.0.1:7890',
  ])
  assert.deepEqual(gitProxyOptions(''), [])
})

test('a custom proxy never falls back to a direct Node request', async () => {
  const previous = runtime.activationConfig
  runtime.activationConfig = { proxy: { mode: 'custom', url: 'http://127.0.0.1:7890' } }
  try {
    await assert.rejects(
      () => httpFetch('http://127.0.0.1:1/none'),
      (error) => error.code === 'proxy',
    )
  } finally {
    runtime.activationConfig = previous
  }
})

test('saving proxy settings merges mode and address one level deep', async () => {
  let saved = { source: { deleteInstaller: true }, proxy: { mode: 'system', url: '' } }
  const ctx = {
    fiber: { entry: {} },
    configEditor: {
      entries: () => [],
      async edit(_entry, update) {
        saved = update(saved)
      },
    },
  }
  await saveAlphaConfig(ctx, { proxyMode: 'custom' })
  assert.deepEqual(saved.proxy, { mode: 'custom', url: '' })
  await saveAlphaConfig(ctx, { proxyUrl: '127.0.0.1:7890' })
  assert.deepEqual(saved.proxy, { mode: 'custom', url: 'http://127.0.0.1:7890' })
  assert.equal(saved.source.deleteInstaller, true)
  await assert.rejects(() => saveAlphaConfig(ctx, { proxyMode: 'direct' }), (error) => error.code === 'config')
  await assert.rejects(() => saveAlphaConfig(ctx, { proxyUrl: 'http://127.0.0.1' }), (error) => error.code === 'config')
})
