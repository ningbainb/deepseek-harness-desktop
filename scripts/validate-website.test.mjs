import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'

import { collectDiscoveryErrors, collectPrivacyErrors, collectWebsiteErrors, collectWebsiteScriptErrors, resolveWebsiteVersion } from './validate-website.mjs'
import { resolveMirroredDownload, resolvePlatformDownloads, sumInstallerDownloads } from '../website/release-stats.mjs'
import { DEFAULT_UPDATE_MIRRORS, rewriteGitHubReleaseUrl } from '../apps/dsh-desktop/src/update-mirrors.mjs'

const websitePath = resolve(import.meta.dirname, '..', 'website', 'index.html')
const privacyPath = resolve(import.meta.dirname, '..', 'website', 'privacy.html')
const siteScriptPath = resolve(import.meta.dirname, '..', 'website', 'script.js')
const desktopPackagePath = resolve(import.meta.dirname, '..', 'apps', 'dsh-desktop', 'package.json')
const desktopPackage = JSON.parse(await readFile(desktopPackagePath, 'utf8'))
const desktopVersion = desktopPackage.version
const websiteHtml = await readFile(websitePath, 'utf8')
const publishedVersion = /<html\b[^>]*\bdata-release-version=["'](\d+\.\d+\.\d+)["']/iu.exec(websiteHtml)?.[1]
const expectedWebsiteVersion = resolveWebsiteVersion(desktopVersion, publishedVersion)

test('each platform resolves only its same-version installer and never another platform or blockmap', () => {
  const names = ['DeepSeek-Harness-Desktop-Setup-5.0.0-x64.exe', 'DeepSeek-Harness-Desktop-5.0.0-arm64.dmg', 'DeepSeek-Harness-Desktop-5.0.0-x86_64.AppImage']
  const release = { tag_name: 'desktop-v5.0.0', html_url: 'https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.0.0',
    assets: names.map(name => ({ name, browser_download_url: `https://example.com/${name}` })) }
  assert.deepEqual(resolvePlatformDownloads(release), {
    'windows-x64': release.assets[0].browser_download_url,
    'macos-arm64': release.assets[1].browser_download_url,
    'linux-x64': release.assets[2].browser_download_url,
  })
  const deb = { name: 'DeepSeek-Harness-Desktop-5.0.0-amd64.deb', browser_download_url: 'https://example.com/linux.deb' }
  release.assets.push(deb)
  assert.equal(resolvePlatformDownloads(release)['linux-x64'], deb.browser_download_url)
  release.assets = [release.assets[0], { name: 'DeepSeek-Harness-Desktop-4.4.0-arm64.dmg', browser_download_url: 'https://example.com/stale.dmg' },
    { name: 'DeepSeek-Harness-Desktop-5.0.0-x86_64.AppImage.blockmap', browser_download_url: 'https://example.com/intermediate' }]
  assert.deepEqual(resolvePlatformDownloads(release), {
    'windows-x64': release.assets[0].browser_download_url,
    'macos-arm64': release.html_url,
    'linux-x64': release.html_url,
  })
  assert.deepEqual(resolvePlatformDownloads({ ...release, assets: null }), Object.fromEntries(['windows-x64', 'macos-arm64', 'linux-x64'].map(platform => [platform, release.html_url])))
})

test('unrecognized stable tags leave platform downloads on the GitHub release page', () => {
  const release = {
    tag_name: 'desktop-v05.0.0',
    html_url: 'https://example.test/release',
    assets: [{ name: 'DeepSeek-Harness-Desktop-Setup-05.0.0-x64.exe', browser_download_url: 'https://example.test/setup.exe' }],
  }
  assert.equal(resolvePlatformDownloads(release)['windows-x64'], release.html_url)
})

test('unreleased desktop candidates keep the public site on the last published installer', () => {
  assert.equal(resolveWebsiteVersion('4.2.0', '4.1.0'), '4.1.0')
  assert.equal(resolveWebsiteVersion('4.2.0-rc.1', '4.1.0'), '4.1.0')
  assert.throws(() => resolveWebsiteVersion('4.1.0', '4.2.0'), /newer than desktop/u)
  assert.throws(() => resolveWebsiteVersion('4.2.0', undefined), /data-release-version/u)
})

test('privacy page states anonymous retention analytics and user-confirmed diagnostics boundaries', async () => {
  const html = await readFile(privacyPath, 'utf8')
  assert.deepEqual(collectPrivacyErrors(html), [])
})

test('public site does not upload installer-click telemetry', async () => {
  const script = await readFile(siteScriptPath, 'utf8')
  assert.deepEqual(collectWebsiteScriptErrors(script), [])
  assert.ok(collectWebsiteScriptErrors("navigator.sendBeacon('https://telemetry.example')").some(error => error.includes('Beacon upload')))
})

test('website fallback installer matches the desktop release version', async () => {
  assert.deepEqual(await collectWebsiteErrors(websiteHtml, expectedWebsiteVersion), [])
})

test('static download buttons provide each verified platform asset and a GitHub fallback', () => {
  const github = 'https://github.com/ningbainb/deepseek-harness-desktop/releases/'
  const tag = `desktop-v${expectedWebsiteVersion}`
  const files = {
    'windows-x64': `DeepSeek-Harness-Desktop-Setup-${expectedWebsiteVersion}-x64.exe`,
    'macos-arm64': `DeepSeek-Harness-Desktop-${expectedWebsiteVersion}-arm64.dmg`,
    'macos-arm64-zip': `DeepSeek-Harness-Desktop-${expectedWebsiteVersion}-arm64.zip`,
    'linux-x64': `DeepSeek-Harness-Desktop-${expectedWebsiteVersion}-amd64.deb`,
  }
  for (const [platform, asset] of Object.entries(files)) {
    const url = resolveMirroredDownload(`${github}download/${tag}/${asset}`)
    assert.ok(websiteHtml.includes(`data-platform="${platform}" href="${url}"`))
  }
  assert.ok(websiteHtml.includes(`class="btn btn-primary release-page-link" href="${github}tag/${tag}"`))
})

test('homepage hero uses one short introduction instead of a technical release report', () => {
  const hero = /<section class="hero"[^>]*>([\s\S]*?)<\/section>/u.exec(websiteHtml)?.[1]
  assert.ok(hero)
  const introduction = hero.slice(0, hero.indexOf('<div class="hero-buttons">'))
  const summaries = [...introduction.matchAll(/<p class="hero-summary">([^<]*)<\/p>/gu)]
  assert.equal(summaries.length, 1)
  assert.ok([...summaries[0][1]].length <= 36, 'the hero introduction stays within 36 characters')
  assert.doesNotMatch(introduction, /Runtime|SDK|Electron|\d+\/\d+|背压|能力边界/u)
})

test('concise hero preserves its actions and keeps release details below the fold', () => {
  const hero = /<section class="hero"[^>]*>([\s\S]*?)<\/section>/u.exec(websiteHtml)?.[0]
  assert.ok(hero)
  assert.match(hero, /data-download-source="hero"/u)
  assert.match(hero, /https:\/\/qm\.qq\.com\//u)
  assert.match(hero, /data-star-cta/u)
  assert.match(hero, /href="#latest-features"/u)
  const screenshotVersion = expectedWebsiteVersion.replaceAll('.', '\\.')
  const screenshot = new RegExp(`<img[^>]+src="(assets/desktop-${screenshotVersion}-[a-z0-9-]+\\.webp)"`, 'u').exec(hero)?.[1]
  assert.ok(screenshot, 'the hero must show a screenshot of the published version')
  assert.ok(hero.includes(`href="${screenshot}"`), 'the hero links to the full screenshot')
  assert.ok(websiteHtml.includes(`rel="preload" as="image" href="${screenshot}"`), 'the hero screenshot is preloaded')
  assert.ok(websiteHtml.includes(`property="og:image" content="https://1521003.xyz/${screenshot}"`), 'social previews use the same screenshot')
  const details = websiteHtml.slice(websiteHtml.indexOf(hero) + hero.length)
  assert.match(details, /SDK/u)
  assert.match(details, /SHA-256/u)
  assert.match(details, /Preview/u)
})

test('website validation rejects stale fallback installers', async () => {
  const html = websiteHtml.replaceAll(expectedWebsiteVersion, '0.1.9')
  const errors = await collectWebsiteErrors(html, expectedWebsiteVersion)
  assert.ok(errors.some(error => error.includes('stale installer version 0.1.9')))
  assert.ok(errors.some(error => error.includes('fallback label')))
})

test('website exposes canonical SEO and structured data markers', async () => {
  const errors = await collectWebsiteErrors(websiteHtml, expectedWebsiteVersion)
  assert.deepEqual(errors, [])
})

test('website rejects the retired Pages canonical domain and stale social screenshots', async () => {
  const retired = websiteHtml.replaceAll('https://1521003.xyz/', 'https://ningbainb.github.io/deepseek-harness-desktop/')
  const retiredErrors = await collectWebsiteErrors(retired, expectedWebsiteVersion)
  assert.ok(retiredErrors.some(error => error.includes('canonical URL')))
  assert.ok(retiredErrors.some(error => error.includes('structured data identity')))
  assert.ok(retiredErrors.some(error => error.includes('og:image')))
  const stale = websiteHtml.replaceAll(`https://1521003.xyz/assets/desktop-${expectedWebsiteVersion}-`, 'https://1521003.xyz/assets/desktop-4.0.0-')
  const staleErrors = await collectWebsiteErrors(stale, expectedWebsiteVersion)
  assert.ok(staleErrors.some(error => error.includes('structured data screenshots')))
  assert.ok(staleErrors.some(error => error.includes('twitter:image')))
})

test('website custom-domain file matches the canonical public host', async () => {
  assert.equal((await readFile(resolve(import.meta.dirname, '..', 'website', 'CNAME'), 'utf8')).trim(), '1521003.xyz')
})

test('website validation rejects stale presentation versions', async () => {
  const html = websiteHtml
    .replace(/<title>[^<]*<\/title>/iu, '<title>DeepSeek Harness Desktop 2.2.0</title>')
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/iu, '<h1>DeepSeek Harness Desktop 2.1</h1>')
  const errors = await collectWebsiteErrors(html, expectedWebsiteVersion)
  assert.ok(errors.some(error => error.includes('page title')))
  assert.ok(errors.some(error => error.includes('page heading')))
})

test('website structured FAQ questions remain visible', async () => {
  const html = websiteHtml
    .replace('<h3>桌面版能和官方 Web 端同时运行吗？</h3>', '<h3>已移除的问题</h3>')
  const errors = await collectWebsiteErrors(html, expectedWebsiteVersion)
  assert.ok(errors.some(error => error.includes('structured FAQ question is not visible')))
})

test('website validation rejects missing GitHub Star guidance', async () => {
  const html = websiteHtml
    .replaceAll('data-star-cta', 'data-removed-star-cta')
    .replaceAll('data-star-count', 'data-removed-star-count')
  const errors = await collectWebsiteErrors(html, expectedWebsiteVersion)
  assert.ok(errors.some(error => error.includes('GitHub Star CTA')))
  assert.ok(errors.some(error => error.includes('GitHub Star count')))
})

test('tracked installer links reject third-party downloads and unverified mirror paths', async () => {
  const html = websiteHtml.replace(
    /(data-download-source="hero" href=")https:\/\/[^/]+/u,
    '$1https://telemetry.example',
  )
  const errors = await collectWebsiteErrors(html, expectedWebsiteVersion)
  assert.ok(errors.some(error => error.includes('direct GitHub or verified first-party mirror download')))
  const unverified = websiteHtml.replace(
    /(data-download-source="hero" href=")[^"]+/u,
    `$1https://download.1521003.xyz/releases/desktop-v9.9.9/DeepSeek-Harness-Desktop-Setup-${expectedWebsiteVersion}-x64.exe`,
  )
  assert.ok((await collectWebsiteErrors(unverified, expectedWebsiteVersion)).some(error => error.includes('verified first-party mirror download')))
})

test('live release downloads keep verified assets on the mirror and other releases on GitHub', () => {
  const github = 'https://github.com/ningbainb/deepseek-harness-desktop/releases/'
  const mirror = 'https://download.1521003.xyz/releases/'
  for (const [tag, ver] of [['desktop-v5.6.0', '5.6.0'], ['desktop-v7.0.0', '7.0.0'], ['desktop-v8.0.0', '8.0.0'], ['desktop-v8.0.1', '8.0.1'], ['desktop-v8.0.2', '8.0.2'], ['desktop-v8.0.3', '8.0.3'], ['desktop-v8.0.4', '8.0.4'], ['desktop-v9.0.0', '9.0.0'], ['desktop-v9.1.0', '9.1.0']]) {
    for (const asset of [`DeepSeek-Harness-Desktop-Setup-${ver}-x64.exe`, `DeepSeek-Harness-Desktop-${ver}-arm64.dmg`, `DeepSeek-Harness-Desktop-${ver}-amd64.deb`, 'SHA256SUMS.txt']) {
      assert.equal(resolveMirroredDownload(`${github}download/${tag}/${asset}`), `${mirror}${tag}/${asset}`)
    }
  }
  const next = `${github}download/desktop-v5.6.1/SHA256SUMS.txt`
  const releasePage = `${github}tag/desktop-v5.6.0`
  assert.equal(resolveMirroredDownload(next), next)
  const retired = `${github}download/desktop-v5.5.0/SHA256SUMS.txt`
  assert.equal(resolveMirroredDownload(retired), retired)
  assert.equal(resolveMirroredDownload(releasePage), releasePage)
})

test('the website and updater agree on mirror addresses while future releases remain probe-only on the desktop', () => {
  const verified = 'https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v6.0.0/DeepSeek-Harness-Desktop-Setup-6.0.0-x64.exe'
  const future = verified.replaceAll('6.0.0', '6.0.1')
  assert.equal(resolveMirroredDownload(verified), rewriteGitHubReleaseUrl(verified, DEFAULT_UPDATE_MIRRORS[0]).href)
  assert.equal(resolveMirroredDownload(future), future)
  assert.equal(rewriteGitHubReleaseUrl(future, DEFAULT_UPDATE_MIRRORS[0]).href,
    'https://download.1521003.xyz/releases/desktop-v6.0.1/DeepSeek-Harness-Desktop-Setup-6.0.1-x64.exe')
})

test('sumInstallerDownloads totals only Windows x64 installer assets', () => {
  const releases = [
    {
      assets: [
        { name: 'DeepSeek-Harness-Desktop-Setup-0.1.8-x64.exe', download_count: 65 },
        { name: 'SHA256SUMS.txt', download_count: 10 },
      ],
    },
    {
      assets: [
        { name: 'DeepSeek-Harness-Desktop-Setup-0.1.7-x64.exe', download_count: 297 },
        { name: 'DeepSeek-Harness-Desktop-Setup-0.1.7-arm64.exe', download_count: 99 },
        { name: 'DeepSeek-Harness-Desktop-Setup-0.1.6-x64.exe', download_count: -1 },
      ],
    },
  ]

  assert.equal(sumInstallerDownloads(releases), 362)
  assert.equal(sumInstallerDownloads(null), null)
})

test('website discovery files identify the canonical release', () => {
  const sitemap = '<url><loc>https://1521003.xyz/</loc><loc>https://1521003.xyz/privacy.html</loc><lastmod>2026-08-16</lastmod></url>'
  const robots = 'User-agent: OAI-SearchBot\nAllow: /\nSitemap: https://1521003.xyz/sitemap.xml'
  const llms = 'https://1521003.xyz/ https://1521003.xyz/privacy.html https://github.com/ningbainb/deepseek-harness-desktop Setup-0.1.8-x64.exe'
  const key = 'f99946a1f6864579a8d2f96040502784'
  assert.deepEqual(collectDiscoveryErrors(sitemap, robots, llms, key, '0.1.8'), [])
})

test('website discovery validation rejects missing signals', () => {
  const errors = collectDiscoveryErrors('<urlset></urlset>', '', '', 'wrong-key', '0.1.8')
  assert.ok(errors.some(error => error.includes('canonical homepage')))
  assert.ok(errors.some(error => error.includes('OAI-SearchBot')))
  assert.ok(errors.some(error => error.includes('source repository')))
  assert.ok(errors.some(error => error.includes('IndexNow key')))
})
