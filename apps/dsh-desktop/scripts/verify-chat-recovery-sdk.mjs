import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const desktopRequire = createRequire(new URL('../package.json', import.meta.url))
const workspaceRequire = createRequire(new URL('../../../packages/dsh-web-ui-settings/package.json', import.meta.url))
const typescript = workspaceRequire('typescript')
const packageRoot = dirname(desktopRequire.resolve('@linxin666/dsh-chat-recovery/package.json'))
const pluginRequire = createRequire(join(packageRoot, 'package.json'))
const webRequire = createRequire(desktopRequire.resolve('@deepseek-ai/dsh-web-app/package.json'))
const runtimeVersion = desktopRequire('@deepseek-ai/dsh/package.json').version
const { satisfies } = desktopRequire('semver')
const manifest = pluginRequire('./package.json')
const sdkPeers = new Set([...manifest.dsh.client.inject, '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-llm'])
assert.equal(webRequire('./package.json').version, runtimeVersion)
for (const name of [...sdkPeers, 'react', 'react-dom']) {
  const peer = manifest.peerDependencies[name]
  const webVersion = webRequire(`${name}/package.json`).version
  assert.equal(pluginRequire(`${name}/package.json`).version, webVersion, `${name}: plugin and Web shell must agree`)
  if (sdkPeers.has(name)) {
    assert.equal(webVersion, runtimeVersion, `${name}: stale SDK cohort`)
    assert.ok(peer.split(' || ').includes('0.3.0-rc.1'), `${name}: explicitly support RC1`)
    assert.ok(peer.split(' || ').includes('0.3.0-rc.2'), `${name}: explicitly support RC2`)
    assert.ok(peer.split(' || ').includes('0.4.0-alpha.1'), `${name}: explicitly support 0.4 alpha 1`)
    assert.ok(peer.split(' || ').includes('0.4.0-rc.2'), `${name}: explicitly support 0.4 RC2`)
    assert.ok(satisfies('0.2.0-rc.2', peer), `${name}: retain the previous SDK contract`)
  } else {
    assert.ok(satisfies('18.2.0', peer), `${name}: retain React 18 compatibility`)
  }
  assert.ok(satisfies(webVersion, peer), `${name}@${webVersion} is outside the published plugin peer range ${peer}`)
}
const rootFiles = ['src', 'lib/types'].flatMap(directory => readdirSync(join(packageRoot, directory), { recursive: true })
  .filter(filename => /\.(ts|tsx)$/u.test(filename))
  .map(filename => join(packageRoot, directory, filename)))
const program = typescript.createProgram(rootFiles, {
  target: typescript.ScriptTarget.ES2022,
  module: typescript.ModuleKind.ESNext,
  moduleResolution: typescript.ModuleResolutionKind.Bundler,
  jsx: typescript.JsxEmit.ReactJSX,
  strict: true,
  noEmit: true,
  skipLibCheck: false,
  allowImportingTsExtensions: true,
  esModuleInterop: true,
  types: [],
  typeRoots: [dirname(dirname(workspaceRequire.resolve('@types/react/package.json')))],
})
const diagnostics = [
  ...program.getOptionsDiagnostics(),
  ...program.getGlobalDiagnostics(),
  ...rootFiles.flatMap(filename => {
    const source = program.getSourceFile(filename)
    if (!source) throw new Error(`TypeScript did not load ${filename}`)
    return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
  }),
]
if (diagnostics.length) {
  console.error(typescript.formatDiagnostics(diagnostics, {
    getCanonicalFileName: filename => filename,
    getCurrentDirectory: () => process.cwd(),
    getNewLine: () => '\n',
  }))
}
console.log(`Chat recovery SDK-backed source/declarations: files=${rootFiles.length} diagnostics=${diagnostics.length} SDK=${runtimeVersion} React=${webRequire('react/package.json').version}`)
process.exitCode = diagnostics.length ? 1 : 0
