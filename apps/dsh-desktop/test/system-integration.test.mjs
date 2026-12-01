import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('packaging registers the community protocol and both scene pack associations', async () => {
  const config = await readFile(join(root, 'electron-builder.yml'), 'utf8')
  assert.match(config, /protocols:[\s\S]*schemes:[\s\S]*- dsh-community/u)
  assert.match(config, /fileAssociations:[\s\S]*ext: dshpreset/u)
  assert.match(config, /fileAssociations:[\s\S]*ext: dshpack/u)
  assert.match(config, /name: DeepSeek Harness Desktop Preset/u)
})

test('file association ingress previews presets internally without exposing their path to a renderer', async () => {
  const main = await readFile(join(root, 'src', 'electron-app.mjs'), 'utf8')
  const ingress = await readFile(join(root, 'src', 'desktop-ingress.mjs'), 'utf8')
  assert.match(ingress, /presetFileFrom\(commandLine\)/u)
  assert.match(main, /presetService\.previewFile\(path\)/u)
  assert.match(main, /webContents\.send\('extensions:preset-preview', plan\)/u)
  assert.doesNotMatch(main, /webContents\.send\('extensions:preset-preview',\s*path\)/u)
})

test('isolated preload sends only a trusted single native scene pack dropped on a conversation for review', async () => {
  const source = await readFile(join(root, 'src', 'preload-main.cjs'), 'utf8')
  const listeners = new Map()
  const invokes = []
  const nativeFile = { name: 'review.dshpack' }
  const localPath = join(root, nativeFile.name)
  runInNewContext(source, {
    process: { isMainFrame: true },
    location: { protocol: 'dsh-runtime:', host: 'app' },
    window: { addEventListener: (event, callback) => listeners.set(event, callback) },
    require: () => ({
      contextBridge: { exposeInMainWorld() {} },
      ipcRenderer: { on() {}, invoke: async (...args) => { invokes.push(args) } },
      webUtils: { getPathForFile: file => file === nativeFile ? localPath : '' },
    }),
  })
  const drop = listeners.get('drop')
  let stopped = 0
  const event = {
    isTrusted: true,
    target: { closest: () => ({}) },
    dataTransfer: { files: [nativeFile] },
    preventDefault() { stopped += 1 }, stopImmediatePropagation() { stopped += 1 },
  }
  drop({ ...event, isTrusted: false })
  drop({ ...event, target: { closest: () => null } })
  drop({ ...event, dataTransfer: { files: [nativeFile, { name: 'notes.txt' }] } })
  drop({ ...event, dataTransfer: { files: [{ name: 'synthetic.dshpack' }] } })
  assert.deepEqual(invokes, [])
  assert.equal(stopped, 0)
  drop(event)
  assert.deepEqual(invokes, [['desktop:scene-pack-drop', localPath]])
  assert.equal(stopped, 2)
})
