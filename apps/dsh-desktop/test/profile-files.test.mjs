import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { lstatIfPresent, pathExists, publishProfileFile, readRegularProfileFile, syncDirectory, writeCheckedProfileFile } from '../src/profile-files.mjs'

test('profile operations inspect a directory entry, including dangling links, and propagate errors', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'profile-files-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = join(root, 'target')
  const link = join(root, 'link')
  await fs.mkdir(target)
  await fs.symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await lstatIfPresent(link)).isSymbolicLink(), true)
  await fs.rmdir(target)
  assert.equal(await pathExists(link), true)
  assert.equal((await lstatIfPresent(link)).isSymbolicLink(), true)
  assert.equal(await lstatIfPresent(target), undefined)
  assert.equal(await pathExists(target), false)
  await assert.rejects(lstatIfPresent(null), { code: 'ERR_INVALID_ARG_TYPE' })
  const failure = Object.assign(new Error('access denied'), { code: 'EACCES' })
  t.mock.method(fs, 'lstat', async () => { throw failure })
  await assert.rejects(pathExists(link), error => error === failure)
})

test('activation reads preserve bytes, reject non-file entries and only tolerate ENOENT for optional files', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'profile-activation-files-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const message = 'activation file required'
  const target = join(root, 'patch')
  const directory = join(root, 'directory')
  const link = join(root, 'link')
  const bytes = Buffer.from([0, 10, 13, 255])
  await fs.writeFile(target, bytes)
  assert.deepEqual(await readRegularProfileFile(target, message), bytes)
  await fs.mkdir(directory)
  await fs.symlink(directory, link, process.platform === 'win32' ? 'junction' : 'dir')
  for (const optional of [false, true]) {
    await assert.rejects(readRegularProfileFile(directory, message, optional), { message })
    await assert.rejects(readRegularProfileFile(link, message, optional), { message })
  }
  await fs.rmdir(directory)
  await assert.rejects(readRegularProfileFile(link, message, true), { message })
  assert.equal(await readRegularProfileFile(directory, message, true), undefined)
  await assert.rejects(readRegularProfileFile(directory, message), { code: 'ENOENT' })

  // The file may disappear between the entry inspection and the byte read.
  const read = t.mock.method(fs, 'readFile')
  for (const code of ['ENOENT', 'EACCES']) {
    const error = Object.assign(new Error(code), { code })
    read.mock.mockImplementation(async () => { throw error })
    await assert.rejects(readRegularProfileFile(target, message), cause => cause === error)
    if (code === 'ENOENT') assert.equal(await readRegularProfileFile(target, message, true), undefined)
    else await assert.rejects(readRegularProfileFile(target, message, true), cause => cause === error)
  }
})

test('directory flush tolerates unsupported operations, closes handles and surfaces I/O failures', async t => {
  const open = t.mock.method(fs, 'open')
  const operations = []
  open.mock.mockImplementation(async () => ({
    sync: async () => { operations.push('sync') },
    close: async () => { operations.push('close') },
  }))
  await syncDirectory('parent')
  assert.deepEqual(operations, ['sync', 'close'])

  for (const phase of ['open', 'sync']) {
    for (const code of ['EINVAL', 'EPERM', 'EISDIR', 'UNKNOWN', 'EIO', 'ENOENT', 'EACCES']) {
      const error = Object.assign(new Error(code), { code })
      const close = t.mock.fn(async () => { throw new Error('close failure') })
      open.mock.mockImplementation(async (path, flag) => {
        assert.equal(path, 'parent')
        assert.equal(flag, 'r')
        if (phase === 'open') throw error
        return { sync: async () => { throw error }, close }
      })
      const result = syncDirectory('parent')
      if (['EIO', 'ENOENT', 'EACCES'].includes(code)) await assert.rejects(result, failure => failure === error)
      else await result
      assert.equal(close.mock.callCount(), phase === 'sync' ? 1 : 0)
    }
  }
})

test('a checked publish preserves files created or changed after its replacement is flushed', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'profile-checked-publish-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const open = fs.open
  const conflictMessage = 'profile was edited during staging'
  for (const name of ['existing.json', 'absent.json']) {
    const target = join(root, name)
    const expected = name === 'existing.json' ? Buffer.from('previous') : undefined
    if (expected) await fs.writeFile(target, expected)
    const mock = t.mock.method(fs, 'open', async (...args) => {
      const handle = await open(...args)
      if (basename(args[0]).startsWith(name + '.tmp-')) {
        const sync = handle.sync.bind(handle)
        handle.sync = async () => {
          await sync()
          await fs.writeFile(target, 'newer edit')
        }
      }
      return handle
    })
    try {
      await assert.rejects(writeCheckedProfileFile(target, Buffer.from('candidate'), expected, {
        conflictMessage, invalidFileMessage: 'not a regular profile file',
      }), { message: conflictMessage })
    } finally { mock.mock.restore() }
    assert.equal(await fs.readFile(target, 'utf8'), 'newer edit')
    assert.equal((await fs.readdir(root)).some(file => file.startsWith(name + '.tmp-')), false)
  }
})

test('a failed profile publication preserves its primary error through temporary cleanup', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'profile-failed-publish-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = join(root, 'target.json')
  await fs.writeFile(target, 'previous contents')
  const primary = new Error('replacement failed')
  t.mock.method(fs, 'rename', async () => { throw primary })
  const cleanup = t.mock.method(fs, 'rm', async () => { throw new Error('temporary cleanup failed') })
  try {
    await assert.rejects(publishProfileFile(target, 'candidate', { mode: 0o600 }), error => error === primary)
    assert.equal(cleanup.mock.callCount(), 1)
    assert.equal(await fs.readFile(target, 'utf8'), 'previous contents')
  } finally { cleanup.mock.restore() }
})
