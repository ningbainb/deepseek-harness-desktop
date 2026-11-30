/**
 * Unit tests for the pure link-state decision logic in link-profile.mjs.
 *
 * Importing link-profile.mjs must not execute main() (it is guarded by the
 * entry-script check), so these tests never touch the real ~/.dsh profile.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decideLinkAction } from './link-profile.mjs'

test('a dry run enumerates current and published package names without creating a profile', t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-link-profile-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('./link-profile.mjs', import.meta.url))
  const output = execFileSync(process.execPath, [script, '--dry-run'], { env: { ...process.env, HOME: directory }, encoding: 'utf8' })
  for (const scope of ['ningbainb', 'linxin666']) assert.ok(output.includes('would link @' + scope + '/dsh-desktop-compat ->'))
  assert.ok(output.includes('would link @linxin666/dsh-client-ui-skin-minecraft ->'))
  assert.equal(existsSync(join(directory, '.dsh')), false)
})

const TARGET = '../../dsh-web-ui/packages/dsh-web-ui'

test('missing -> create', () => {
  assert.equal(decideLinkAction('missing', TARGET, null), 'create')
})

test('symlink to target -> keep', () => {
  assert.equal(decideLinkAction('symlink', TARGET, TARGET), 'keep')
})

test('symlink to other -> replace', () => {
  assert.equal(decideLinkAction('symlink', TARGET, '../something-else'), 'replace')
})

test('broken symlink -> replace', () => {
  assert.equal(decideLinkAction('symlink', TARGET, null), 'replace')
})

test('real file -> skip', () => {
  assert.equal(decideLinkAction('file', TARGET, null), 'skip-report')
})

test('real dir -> skip', () => {
  assert.equal(decideLinkAction('dir', TARGET, null), 'skip-report')
})
