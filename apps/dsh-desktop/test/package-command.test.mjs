import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { runPackageCommand } from '../scripts/package-command.mjs'

test('a successful package command receives the desktop cwd, environment and literal arguments', async () => {
  const desktopDirectory = resolve(import.meta.dirname, '..')
  const literal = 'a b & c'
  const script = [
    "const assert = require('node:assert/strict')",
    'assert.equal(process.cwd(), process.argv[1])',
    'assert.equal(process.env.DSH_PACK_COMMAND_TEST, process.argv[2])',
  ].join('\n')
  await runPackageCommand(process.execPath, ['-e', script, desktopDirectory, literal], {
    ...process.env, DSH_PACK_COMMAND_TEST: literal,
  })
})

test('a failed package command reports its command, arguments and exit code', async () => {
  const args = ['-e', 'process.exit(7)']
  await assert.rejects(runPackageCommand(process.execPath, args), {
    message: `${process.execPath} ${args.join(' ')} exited with code 7`,
  })
})

test('a missing package executable preserves the spawn error', async () => {
  const command = join(import.meta.dirname, 'missing-' + randomUUID())
  await assert.rejects(runPackageCommand(command, []), { code: 'ENOENT', path: command })
})

test('a terminated package command reports the signal name', async () => {
  const args = ['-e', 'setTimeout(() => {}, 5000)']
  function spawnAndTerminate(command, argv, options) {
    assert.equal(options.stdio, 'inherit')
    assert.equal(options.shell, false)
    const child = spawn(command, argv, options)
    child.once('spawn', () => child.kill('SIGTERM'))
    return child
  }
  await assert.rejects(runPackageCommand(process.execPath, args, process.env, spawnAndTerminate), {
    message: `${process.execPath} ${args.join(' ')} exited with SIGTERM`,
  })
})
