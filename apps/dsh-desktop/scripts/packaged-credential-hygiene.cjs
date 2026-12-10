const { spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { lstat, readFile, readdir, realpath, rename, rm, writeFile } = require('node:fs/promises')
const { dirname, isAbsolute, join, relative, resolve } = require('node:path')

const googleKey = /\bAIza[A-Za-z0-9_-]{35}\b/u
const cruxEndpoint = /(['"`])https:\/\/chromeuxreport\.googleapis\.com\/v1\/(?:records:queryRecord|records:queryHistoryRecord)\?key=(?:AIza[A-Za-z0-9_-]{35}|\$\{CRUX_API_KEY\})\1/gu
const googleTranslation = /^export async function googleTranslate\(request\) \{[^]*?^\}/mu
const googleTranslationKey = /const GOOGLE_API_KEY = (['"])AIza[A-Za-z0-9_-]{35}\1;/u
const privateReleaseName = /^(?:\.credentials\.ya?ml|\.npmrc|\.env(?:\..+)?|test-data|desktop-preferences\.json)$/iu
const singleFiles = [
  ['chrome-devtools-mcp/build/src/third_party/index.js', 'crux'],
  ['chrome-devtools-mcp/build/src/tools/performance.js', 'crux'],
  ['dsh-agent-plugins-market/lib/packages/market-translation/src/runtime/host/machine-translator.js', 'translation'],
  ['@ningbainb/dsh-chat-artifacts/lib/excalidraw-renderer.js', 'offline'],
]

async function physicalPath(root, name, type) {
  const path = join(root, name)
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return
  const resolved = await realpath(path)
  const subpath = relative(root, resolved)
  if (!info[type]() || resolved !== path || isAbsolute(subpath) || subpath.startsWith('..')) {
    throw new Error('Unexpected path in packaged credential check: ' + name)
  }
  return resolved
}

async function* packagedScripts(directory) {
  const path = resolve(directory)
  // System temporary paths can have an ancestor alias, such as /var on macOS.
  if (!(await lstat(path)).isDirectory()) throw new Error('Packaged credential check requires a physical staging directory')
  const root = await realpath(path)
  for (const [name, kind] of singleFiles) {
    const path = await physicalPath(root, name, 'isFile')
    if (path) yield { path, name, kind }
  }
  const chunks = '@deepseek-ai/dsh-experimental-inspector/lib/devtools/chunks'
  const folder = await physicalPath(root, chunks, 'isDirectory')
  if (folder) {
    for (const entry of await readdir(folder)) {
      if (!entry.endsWith('.js')) continue
      const name = join(chunks, entry)
      yield { path: await physicalPath(root, name, 'isFile'), name, kind: 'crux' }
    }
  }
}

function padReplacement(original, replacement) {
  const padding = Buffer.byteLength(original) - Buffer.byteLength(replacement)
  if (padding < 0) throw new Error('Packaged credential replacement would change the indexed file size')
  return replacement + ' '.repeat(padding)
}

function sanitize(source, kind) {
  if (kind === 'crux') {
    return source.replace(cruxEndpoint, (value, quote) => padReplacement(value, quote + 'data:application/json,%7B%7D' + quote))
      .replace(/(['"])AIza[A-Za-z0-9_-]{35}\1/gu, (value, quote) => padReplacement(value, quote + quote))
  }
  if (kind === 'translation' && googleKey.test(source)) {
    if (!googleTranslation.test(source) || !googleTranslationKey.test(source)) {
      throw new Error('Unexpected Google translation module in packaged runtime')
    }
    return source.replace(googleTranslationKey, value => padReplacement(value, "const GOOGLE_API_KEY = '';"))
      .replace(googleTranslation, value => padReplacement(value, "export async function googleTranslate() { throw new Error('Google translation is unavailable in this build'); }"))
  }
  return source
}

function assertClean(source, name) {
  if (googleKey.test(source) || /VITE_APP_FIREBASE_CONFIG/u.test(source)) {
    throw new Error('Packaged script contains an embedded client key: ' + name)
  }
}

function assertJavaScriptSyntax(source, name) {
  const check = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: source,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 15_000,
    windowsHide: true,
  })
  if (check.status !== 0) throw new Error('Packaged JavaScript syntax check failed: ' + name)
}

async function removeBundledClientKeys(directory) {
  let changed = 0
  for await (const { path, name, kind } of packagedScripts(directory)) {
    const original = await readFile(path, 'utf8')
    const clean = sanitize(original, kind)
    assertClean(clean, name)
    if (clean === original) continue
    assertJavaScriptSyntax(clean, name)
    const temporary = join(dirname(path), '.dsh-sanitized-' + randomUUID())
    try {
      await writeFile(temporary, clean, { flag: 'wx' })
      // A separate file keeps hard-linked SDK cache entries intact.
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
    changed++
  }
  return changed
}

async function verifyPackagedCredentials(directory) {
  for await (const { path, name, kind } of packagedScripts(directory)) {
    const source = await readFile(path, 'utf8')
    assertClean(source, name)
    if (kind === 'translation' || kind === 'crux' && source.includes('data:application/json,%7B%7D')) {
      assertJavaScriptSyntax(source, name)
    }
  }
}

async function verifyPrivateReleaseFiles(resources) {
  const entries = await readdir(resources, { recursive: true, withFileTypes: true })
  if (entries.some(entry => privateReleaseName.test(entry.name))) {
    throw new Error('Packaged resources contain a private configuration or test data path')
  }
}

module.exports = { removeBundledClientKeys, verifyPackagedCredentials, verifyPrivateReleaseFiles }
