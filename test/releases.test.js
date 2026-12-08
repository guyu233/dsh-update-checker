import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  OFFICIAL_BASE,
  OWN_RELEASES,
  UPSTREAM_REPO,
  collectPrereleaseVersions,
  collectVersions,
  installerMatchesVersion,
  isPrereleaseVersion,
  newerPrereleases,
  officialInstallerName,
  officialInstallerUrl,
  officialInstallerUrls,
  ownAssetsPageUrl,
  ownInstallerName,
  ownInstallerUrl,
  ownReleaseApiUrl,
  parseGithubTagVersions,
  parseOwnAssets,
  parseOwnRelease,
  parseOwnReleaseVersions,
  parseTagRefs,
  upstreamTagsApiUrl,
  releaseKind,
  versionOfInstaller,
  versionOfTag,
} from '../lib/versions.js'

test('versionOfTag strips both tag prefixes', () => {
  assert.equal(versionOfTag('dsh-v0.2.3-alpha.2'), '0.2.3-alpha.2')
  assert.equal(versionOfTag('v0.2.3-alpha.4'), '0.2.3-alpha.4')
  assert.equal(versionOfTag('dsh-v0.2.2-rc.5'), '0.2.2-rc.5')
  assert.equal(versionOfTag('release-2026'), null)
  assert.equal(versionOfTag(undefined), null)
})

test('isPrereleaseVersion accepts alpha and rc only', () => {
  assert.equal(isPrereleaseVersion('0.2.3-alpha.2'), true)
  assert.equal(isPrereleaseVersion('0.2.2-rc.5'), true)
  assert.equal(isPrereleaseVersion('0.2.3'), false)
  assert.equal(isPrereleaseVersion('nonsense'), false)
})

test('parseTagRefs drops peeled and duplicate refs', () => {
  const stdout = [
    'abc\trefs/tags/dsh-v0.2.3-alpha.2',
    'abc\trefs/tags/dsh-v0.2.3-alpha.2^{}',
    'def\trefs/tags/v0.2.3-alpha.4',
    'ghi\trefs/tags/dsh-v0.2.2',
    '',
  ].join('\n')
  const entries = parseTagRefs(stdout)
  assert.equal(entries.length, 3)
  assert.equal(entries[0].tag, 'dsh-v0.2.3-alpha.2')
  assert.equal(entries[0].version, '0.2.3-alpha.2')
  assert.equal(entries[1].tag, 'v0.2.3-alpha.4')
  assert.equal(entries[2].tag, 'dsh-v0.2.2')
})

test('collectPrereleaseVersions merges both repositories and sorts newest first', () => {
  const upstream = [
    'a\trefs/tags/dsh-v0.2.3-alpha.2',
    'b\trefs/tags/dsh-v0.2.3-alpha.10',
    'c\trefs/tags/dsh-v0.2.3-alpha.4',
    'd\trefs/tags/dsh-v0.2.2-rc.5',
    'e\trefs/tags/dsh-v0.2.2',
  ].join('\n')
  const own = [
    'f\trefs/tags/v0.2.3-alpha.4',
    'g\trefs/tags/v0.2.3-alpha.3',
  ].join('\n')
  assert.deepEqual(collectPrereleaseVersions([upstream, own]), [
    '0.2.3-alpha.10',
    '0.2.3-alpha.4',
    '0.2.3-alpha.3',
    '0.2.3-alpha.2',
    '0.2.2-rc.5',
  ])
})

test('collectVersions keeps formal releases as well as prereleases', () => {
  const upstream = [
    'a\trefs/tags/dsh-v0.2.3-alpha.2',
    'b\trefs/tags/dsh-v0.2.3',
    'c\trefs/tags/dsh-v0.2.2-rc.5',
    'd\trefs/tags/dsh-v0.2.3^{}',
  ].join('\n')
  assert.deepEqual(collectVersions([upstream]), ['0.2.3', '0.2.3-alpha.2', '0.2.2-rc.5'])
})

test('releaseKind separates formal, rc, alpha, and other builds', () => {
  assert.equal(releaseKind('0.2.3'), 'stable')
  assert.equal(releaseKind('0.2.2-rc.5'), 'rc')
  assert.equal(releaseKind('0.2.3-alpha.4'), 'alpha')
  assert.equal(releaseKind('0.2.3-beta.1'), 'other')
  assert.equal(releaseKind('nonsense'), null)
})

test('officialInstallerUrls adds the stable subdirectory for a formal release', () => {
  assert.deepEqual(officialInstallerUrls('0.2.3-alpha.4'), [officialInstallerUrl('0.2.3-alpha.4')])
  assert.deepEqual(officialInstallerUrls('0.2.3'), [
    officialInstallerUrl('0.2.3'),
    `${OFFICIAL_BASE}stable/${officialInstallerName('0.2.3')}`,
  ])
})

test('newerPrereleases filters installed versions and stops at the probe budget', () => {
  const versions = ['0.2.3-alpha.10', '0.2.3-alpha.4', '0.2.3-alpha.3', '0.2.3-alpha.2', '0.2.2-rc.5']
  assert.deepEqual(newerPrereleases(versions, '0.2.3-alpha.3', 8), [
    '0.2.3-alpha.10',
    '0.2.3-alpha.4',
  ])
  assert.deepEqual(newerPrereleases(versions, '0.2.3-alpha.3', 1), ['0.2.3-alpha.10'])
})

test('installer names ignore the build suffix after -win-x64', () => {
  assert.equal(versionOfInstaller('deepseek-harness-0.2.3-alpha.3-win-x64.exe'), '0.2.3-alpha.3')
  assert.equal(versionOfInstaller('deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe'), '0.2.3-alpha.4')
  assert.equal(versionOfInstaller('deepseek-harness-0.2.2-rc.5-win-x64-signed.exe'), '0.2.2-rc.5')
  assert.equal(versionOfInstaller('other-0.2.3-alpha.4-win-x64.exe'), null)
  assert.equal(installerMatchesVersion('deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe', '0.2.3-alpha.4'), true)
  assert.equal(installerMatchesVersion('deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe', '0.2.3-alpha.3'), false)
})

test('official and GitHub URLs follow the published names', () => {
  assert.equal(OFFICIAL_BASE, 'https://download.deepseek.com/dsh-desk/bin/win-x64/')
  assert.equal(UPSTREAM_REPO, 'https://github.com/deepseek-ai/deepseek-harness.git')
  assert.equal(OWN_RELEASES, 'https://github.com/guyu233/deepseek-harness/releases')
  assert.equal(officialInstallerName('0.2.3-alpha.3'), 'deepseek-harness-0.2.3-alpha.3-win-x64.exe')
  assert.equal(officialInstallerUrl('0.2.3-alpha.3'), 'https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-0.2.3-alpha.3-win-x64.exe')
  assert.equal(ownInstallerName('0.2.3-alpha.4'), 'deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe')
  assert.equal(ownInstallerUrl('0.2.3-alpha.4'), 'https://github.com/guyu233/deepseek-harness/releases/download/v0.2.3-alpha.4/deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe')
  assert.equal(ownAssetsPageUrl('0.2.3-alpha.4'), 'https://github.com/guyu233/deepseek-harness/releases/expanded_assets/v0.2.3-alpha.4')
  assert.equal(ownReleaseApiUrl('0.2.3-alpha.4'), 'https://api.github.com/repos/guyu233/deepseek-harness/releases/tags/v0.2.3-alpha.4')
})

test('parseOwnRelease reads the API asset size and digest', () => {
  const payload = {
    tag_name: 'v0.2.3-alpha.4',
    assets: [
      {
        name: 'deepseek-harness-0.2.3-alpha.4-win-x64.exe.blockmap',
        size: 123,
        browser_download_url: 'https://github.com/guyu233/deepseek-harness/releases/download/v0.2.3-alpha.4/deepseek-harness-0.2.3-alpha.4-win-x64.exe.blockmap',
      },
      {
        name: 'deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe',
        size: 330499784,
        digest: 'sha256:AB175CBEF25AB68DE4DF1C693760EB8FF3CEDE1CBD66A183666F0206A325EA31',
        browser_download_url: 'https://github.com/guyu233/deepseek-harness/releases/download/v0.2.3-alpha.4/deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe',
      },
    ],
  }
  const asset = parseOwnRelease(payload, '0.2.3-alpha.4')
  assert.equal(asset.name, 'deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe')
  assert.equal(asset.size, 330499784)
  assert.equal(asset.sha256, 'ab175cbef25ab68de4df1c693760eb8ff3cede1cbd66a183666f0206a325ea31')
  assert.match(asset.url, /releases\/download\/v0\.2\.3-alpha\.4/u)
  assert.equal(parseOwnRelease(payload, '0.2.3-alpha.3'), null)
  assert.equal(parseOwnRelease(null, '0.2.3-alpha.4'), null)
})

test('parseOwnReleaseVersions keeps semantic release tags only', () => {
  assert.deepEqual(parseOwnReleaseVersions([
    { tag_name: 'v0.2.3-alpha.4' },
    { tag_name: 'v0.2.3-alpha.4' },
    { tag_name: 'nightly' },
    { tag_name: 'v0.2.2-rc.5' },
  ]), ['0.2.3-alpha.4', '0.2.2-rc.5'])
  assert.deepEqual(parseOwnReleaseVersions(null), [])
})

test('the upstream tag API keeps dsh-prefixed versions and drops non-versions', () => {
  assert.equal(upstreamTagsApiUrl(), 'https://api.github.com/repos/deepseek-ai/deepseek-harness/tags?per_page=100')
  assert.deepEqual(parseGithubTagVersions([
    { name: 'dsh-v0.2.3-alpha.4' },
    { name: 'dsh-v0.2.3-alpha.4' },
    { name: 'nightly' },
    { name: 'dsh-v0.2.2-rc.5' },
  ]), ['0.2.3-alpha.4', '0.2.2-rc.5'])
  assert.deepEqual(parseGithubTagVersions(null), [])
})

test('parseOwnAssets chooses the unsigned exe and reads its SHA-256', () => {
  const digest = 'cb5b1d3bb0d993dcfb01f608c487cc8015c0257a294d78178b67ef18b8fa7c80'
  const html = `
    <li>
      <a href="/guyu233/deepseek-harness/releases/download/v0.2.3-alpha.4/deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe">asset</a>
      <span>sha256:${digest}</span>
    </li>
    <a href="/guyu233/deepseek-harness/archive/refs/tags/v0.2.3-alpha.4.zip">Source code</a>
  `
  const asset = parseOwnAssets(html, '0.2.3-alpha.4')
  assert.equal(asset.name, 'deepseek-harness-0.2.3-alpha.4-win-x64-unsigned.exe')
  assert.equal(asset.url, ownInstallerUrl('0.2.3-alpha.4'))
  assert.equal(asset.sha256, digest)
  assert.equal(parseOwnAssets(html, '0.2.3-alpha.3'), null)
  assert.equal(parseOwnAssets('<a href="/other/releases/download/v1/x.exe">x</a>', '0.2.3-alpha.4'), null)
})
