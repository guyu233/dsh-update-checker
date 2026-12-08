import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  ALPHA_REPO,
  buildBuildPrompt,
  checkSourcePath,
  isAlphaVersion,
  normalizeRepoUrl,
  parseTagRefs,
  sameRepository,
  selectNewestAlpha,
  versionOfTag,
} from '../lib/alpha.js'

test('versionOfTag strips the repository prefix', () => {
  assert.equal(versionOfTag('dsh-v0.2.3-alpha.2'), '0.2.3-alpha.2')
  assert.equal(versionOfTag('v0.2.3'), '0.2.3')
  assert.equal(versionOfTag('dsh-v0.2.3'), '0.2.3')
  assert.equal(versionOfTag('release-2026'), null)
  assert.equal(versionOfTag(undefined), null)
})

test('isAlphaVersion accepts only -alpha.N prereleases', () => {
  assert.equal(isAlphaVersion('0.2.3-alpha.2'), true)
  assert.equal(isAlphaVersion('0.2.3-alpha'), true)
  assert.equal(isAlphaVersion('0.2.3-rc.3'), false)
  assert.equal(isAlphaVersion('0.2.3'), false)
  assert.equal(isAlphaVersion('nonsense'), false)
})

test('parseTagRefs drops peeled and duplicate refs', () => {
  const stdout = [
    'abc\trefs/tags/dsh-v0.2.3-alpha.2',
    'abc\trefs/tags/dsh-v0.2.3-alpha.2^{}',
    'def\trefs/tags/dsh-v0.2.3-alpha.2',
    'ghi\trefs/tags/dsh-v0.2.2',
    '',
  ].join('\n')
  const entries = parseTagRefs(stdout)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].tag, 'dsh-v0.2.3-alpha.2')
  assert.equal(entries[0].version, '0.2.3-alpha.2')
  assert.equal(entries[0].commit, 'abc')
  assert.equal(entries[1].tag, 'dsh-v0.2.2')
})

test('selectNewestAlpha compares prerelease numbers numerically', () => {
  const entries = parseTagRefs([
    'a\trefs/tags/dsh-v0.2.3-alpha.2',
    'b\trefs/tags/dsh-v0.2.3-alpha.10',
    'c\trefs/tags/dsh-v0.2.3-rc.3',
    'd\trefs/tags/dsh-v0.2.2',
  ].join('\n'))
  const newest = selectNewestAlpha(entries)
  assert.equal(newest.version, '0.2.3-alpha.10')
  assert.equal(selectNewestAlpha([]), null)
})

test('normalizeRepoUrl treats https and scp spellings equally', () => {
  assert.equal(normalizeRepoUrl('https://github.com/deepseek-ai/deepseek-harness.git'), 'github.com/deepseek-ai/deepseek-harness')
  assert.equal(normalizeRepoUrl('https://github.com/deepseek-ai/deepseek-harness/'), 'github.com/deepseek-ai/deepseek-harness')
  assert.equal(normalizeRepoUrl('git@github.com:deepseek-ai/deepseek-harness.git'), 'github.com/deepseek-ai/deepseek-harness')
})

test('sameRepository accepts only the upstream repository', () => {
  assert.equal(sameRepository('https://github.com/deepseek-ai/deepseek-harness.git'), true)
  assert.equal(sameRepository('git@github.com:deepseek-ai/deepseek-harness.git'), true)
  assert.equal(sameRepository('https://github.com/deepseek-ai/deepseek-harness-fork.git'), false)
  assert.equal(ALPHA_REPO, 'https://github.com/deepseek-ai/deepseek-harness.git')
})

test('checkSourcePath refuses empty, relative, and blocked directories', { skip: process.platform !== 'win32' }, () => {
  const blocked = join(tmpdir(), 'dsh-alpha-blocked')
  assert.deepEqual(checkSourcePath('', [blocked]), { ok: false, reason: 'empty' })
  assert.deepEqual(checkSourcePath('relative/path', [blocked]), { ok: false, reason: 'relative' })
  assert.deepEqual(checkSourcePath('C:\\', [blocked]), { ok: false, reason: 'root' })
  assert.deepEqual(checkSourcePath(join(blocked, 'checkout'), [blocked]), { ok: false, reason: 'blocked' })
  const outside = checkSourcePath(join(tmpdir(), 'dsh-alpha-outside'), [blocked])
  assert.equal(outside.ok, true)
  assert.equal(outside.path, join(tmpdir(), 'dsh-alpha-outside'))
})

test('buildBuildPrompt names the tag, path, and toolchain hints', () => {
  const prompt = buildBuildPrompt({
    version: '0.2.3-alpha.2',
    tag: 'dsh-v0.2.3-alpha.2',
    path: 'D:\\build\\deepseek-harness',
    nodePath: 'C:\\node24\\node.exe',
    registry: 'https://registry.npmmirror.com',
  })
  assert.match(prompt, /dsh-v0\.2\.3-alpha\.2/)
  assert.match(prompt, /D:\\build\\deepseek-harness/)
  assert.match(prompt, /C:\\node24\\node\.exe/)
  assert.match(prompt, /registry\.npmmirror\.com/)
  assert.match(prompt, /不要自动安装/)
  assert.doesNotMatch(prompt, /无额外配置/)
})

test('buildBuildPrompt says when no toolchain hints are set', () => {
  const prompt = buildBuildPrompt({ version: '0.2.3-alpha.2', tag: 'dsh-v0.2.3-alpha.2', path: 'D:\\build\\deepseek-harness' })
  assert.match(prompt, /无额外配置/)
})
