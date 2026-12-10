import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile, link, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import hygiene from '../scripts/packaged-credential-hygiene.cjs'

test('packaged copies lose built-in keys and shared dependency files retain their bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-packaged-credentials-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const key = 'AI' + 'za' + 'x'.repeat(35)
  const source = join(root, 'upstream.js')
  const modules = join(root, 'staging', 'node_modules')
  const market = join(modules, 'dsh-agent-plugins-market/lib/packages/market-translation/src/runtime/host/machine-translator.js')
  const chrome = join(modules, 'chrome-devtools-mcp/build/src/tools/performance.js')
  const inspector = join(modules, '@deepseek-ai/dsh-experimental-inspector/lib/devtools/chunks/chunk.js')
  const firebase = join(modules, '@ningbainb/dsh-chat-artifacts/lib/excalidraw-renderer.js')
  const marketBody = "const GOOGLE_API_KEY = '" + key + "';\nexport async function googleTranslate(request) {\n    // This fixture retains the upstream export shape and padding space.\n    return { texts: request.texts };\n}\n"
  const endpoint = 'https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=' + key
  for (const file of [market, chrome, inspector, firebase]) await mkdir(dirname(file), { recursive: true })
  await writeFile(source, marketBody)
  await link(source, market)
  await writeFile(chrome, "const endpoint = '" + endpoint + "';")
  await writeFile(inspector, 'const endpoint = "' + endpoint + '";')
  await writeFile(firebase, 'export const local = true;')

  await assert.rejects(hygiene.verifyPackagedCredentials(modules), /embedded client key/)
  assert.equal(await hygiene.removeBundledClientKeys(modules), 3)
  assert.equal(await hygiene.removeBundledClientKeys(modules), 0)
  await hygiene.verifyPackagedCredentials(modules)
  assert.equal((await readFile(source, 'utf8')).includes(key), true)
  const sanitized = await readFile(market, 'utf8')
  assert.equal(Buffer.byteLength(sanitized), Buffer.byteLength(marketBody))
  const implementation = await import('data:text/javascript,' + encodeURIComponent(sanitized))
  await assert.rejects(implementation.googleTranslate({ texts: ['fixture'] }), /Google translation is unavailable/)
  assert.match(await readFile(inspector, 'utf8'), /data:application\/json/)
})

test('private profile files are rejected without reading their contents', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-private-release-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await hygiene.verifyPrivateReleaseFiles(root)
  await mkdir(join(root, 'nested'))
  await writeFile(join(root, 'nested', '.credentials.yaml'), 'synthetic fixture')
  await assert.rejects(hygiene.verifyPrivateReleaseFiles(root), /private configuration or test data/)
})

test('the artifact verifier rejects malformed sanitized translation code', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-invalid-sanitized-script-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'dsh-agent-plugins-market/lib/packages/market-translation/src/runtime/host/machine-translator.js')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, "export async function googleTranslate() { throw new Error('Google translation is unavailable in this build'); }\nreturn {};\n")
  await assert.rejects(hygiene.verifyPackagedCredentials(root), /JavaScript syntax/)
})

test('allows a staging directory under a path alias while rejecting a linked staging directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-staging-alias-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const parent = join(root, 'parent')
  const staging = join(parent, 'node_modules')
  await mkdir(staging, { recursive: true })
  const parentAlias = join(root, 'parent-alias')
  const linkedStaging = join(root, 'linked-staging')
  await symlink(parent, parentAlias, 'junction')
  await symlink(staging, linkedStaging, 'junction')

  await hygiene.verifyPackagedCredentials(join(parentAlias, 'node_modules'))
  await assert.rejects(hygiene.verifyPackagedCredentials(linkedStaging), /physical staging directory/)
})
