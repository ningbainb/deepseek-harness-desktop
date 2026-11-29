import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { HostIdentityError, verifyKnownHost } from '../src/engine/known-hosts.ts'

let dir: string
let path: string
const rawKey = randomBytes(48)
const otherKey = randomBytes(48)
const encoded = rawKey.toString('base64')
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ssh-identity-')); path = join(dir, 'known_hosts') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const check = (key = rawKey) => verifyKnownHost(path, join(dir, 'pins'), 'EXAMPLE.test', 2222, key)
it('matches OpenSSH hashed, port-qualified hostnames and rejects changes, revoked keys and unmatched certificates', () => {
  const salt = randomBytes(20)
  const hashed = '|1|' + salt.toString('base64') + '|' + createHmac('sha1', salt).update('[example.test]:2222').digest('base64')
  writeFileSync(path, `${hashed} ssh-ed25519 ${encoded}\n`)
  check()
  expect(() => check(otherKey)).toThrow(/changed/u)
  writeFileSync(path, `@revoked ${hashed} ssh-ed25519 ${encoded}\n`, { flag: 'a' })
  expect(() => check()).toThrow(/revoked/u)
  writeFileSync(path, `@cert-authority ${hashed} ssh-ed25519 ${encoded}\n`)
  expect(() => check()).toThrow(/certificate/u)
})
it('preserves the first pin on a changed key, even when a stale approval arrives later', () => {
  const pins = join(dir, 'pins')
  let first: HostIdentityError
  try { check(); throw new Error('expected unknown key') } catch (error) {
    expect(error).toBeInstanceOf(HostIdentityError)
    first = error as HostIdentityError
  }
  verifyKnownHost(path, pins, 'example.test', 2222, rawKey, first)
  check()
  expect(() => verifyKnownHost(path, pins, 'example.test', 2222, otherKey, first)).toThrow(/changed/u)
  expect(() => verifyKnownHost(path, pins, 'example.test', 22, rawKey, first)).toThrow(/unknown/u)
  writeFileSync(path, `@revoked [example.test]:2222 ssh-ed25519 ${encoded}\n`)
  expect(() => check()).toThrow(/revoked/u)
})
