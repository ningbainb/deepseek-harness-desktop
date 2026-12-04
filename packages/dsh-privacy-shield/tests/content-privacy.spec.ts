import { describe, expect, it } from 'vitest'
import { defaultRules, redactDlp, scanDlp } from '../src/core/dlp-scanner.ts'
import { sensitivePath } from '../src/core/sensitive-paths.ts'
import { foldHome } from '../src/prompt-privacy.ts'

describe('content privacy', () => {
  const scope = { home: '/home/alex', cwd: '/home/alex/work', dshHome: '/srv/dsh' }
  it.each(['~/.ssh/id_test', '~/.aws/config', '~/.docker/config.json', '/srv/dsh/.credentials.yaml', './.env.local', '/srv/dsh/test-data/x', 'key.pem', 'server.key',
    'id_rsa', 'id_ed25519', 'chrome/Default/Network/Cookies', 'chrome/Profile 1/Login Data'])('identifies %s', path => {
    expect(sensitivePath(path, scope)).toBeTruthy()
  })
  it.each(['./.env.example', '.env.template', '/var/www/index.html', '/home/alex-other/.ssh/id', 'test-data/x'])('allows %s', path => {
    expect(sensitivePath(path, scope)).toBeUndefined()
  })
  it('protects connector credential files only in Desktop storage and the legacy SSH Home', () => {
    expect(sensitivePath('/srv/dsh/im-hub.json', scope)).toBe('dsh-credentials')
    expect(sensitivePath('/srv/dsh/desktop-credential-key.json', scope)).toBe('dsh-credentials')
    expect(sensitivePath('~/.dsh/dsh-ssh.json', scope)).toBe('dsh-credentials')
    expect(sensitivePath('./dsh-ssh.json', scope)).toBeUndefined()
    expect(sensitivePath('./im-hub.json', scope)).toBeUndefined()
  })
  it('protects a staged Desktop test-data directory and both of its data stores', () => {
    const staged = { ...scope, dshHome: '/opt/desktop-test/test-data/dsh-home' }
    expect(sensitivePath('/opt/desktop-test/test-data', staged)).toBe('test-data')
    expect(sensitivePath('/opt/desktop-test/test-data/user-data/preferences.json', staged)).toBe('test-data')
    expect(sensitivePath('/opt/other/test-data/preferences.json', staged)).toBeUndefined()
  })
  it('matches Windows canonical forms and folds JSON escaped home prefixes', () => {
    const home = 'C:\\Users\\Alex'
    const win = { home, cwd: home, dshHome: 'D:\\profile', windows: true }
    expect(sensitivePath('c:\\USERS\\Alex\\work\\..\\.ssh\\id', win)).toBe('ssh')
    expect(sensitivePath('D:\\profile\\.credentials.yaml', win)).toBe('dsh-credentials')
    const text = JSON.stringify(home + '\\work')
    expect(foldHome(text, home)).toBe(JSON.stringify('~\\work'))
    expect(foldHome('/home/alexander /home/alex/work', scope.home)).toBe('/home/alexander ~/work')
  })
  it('redacts overlapping findings with recoverable placeholders and keeps surrounding code', () => {
    const values = ['sk-' + 'example'.repeat(5), 'postgres://' + 'test:illustration@db.invalid/x',
      ['-----BEGIN RSA PRIVATE KEY-----', 'fixture data', '-----END RSA PRIVATE KEY-----'].join('\n')]
    const text = values.join('\n')
    const hits = scanDlp(text)
    expect(hits.map(h => h.rule)).toEqual(['apiKeys', 'connectionStrings', 'privateKeys'])
    const map = new Map<string, string>()
    expect(redactDlp(text, hits, map)).toBe([...map.keys()].join('\n'))
    expect([...map.values()]).toEqual(values)
  })
  it('gates entropy and optional PII independently', () => {
    const entropyFixture = Array.from({length: 48}, (_, i) => '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[(i * 17) % 62]).join('')
    expect(scanDlp(entropyFixture)).toEqual([])
    expect(scanDlp(entropyFixture, { ...defaultRules, highEntropy: true })).toHaveLength(1)
    expect(scanDlp('Ready on 192.168.1.12')).toEqual([])
    expect(scanDlp('Ready on 192.168.1.12', { ...defaultRules, piiAndInternalNet: true })).toHaveLength(1)
    expect(scanDlp('Built 3 files successfully in 24 ms')).toEqual([])
  })
  it.each([
    'const token = process.env.FIXTURE_TOKEN',
    'let apiKey = process.env.FIXTURE_API_KEY;',
    'const options = { password: process.env.FIXTURE_PASSWORD, retry: true }',
  ])('allows a JavaScript environment reference in %s', text => {
    expect(scanDlp(text)).toEqual([])
  })
  it.each([
    'const token = "process.env.FIXTURE_TOKEN"',
    'const token = process.env.FIXTURE_TOKEN.literal',
    'token=process.env.FIXTURE_TOKEN',
    'authentication failed, password: process.env.FIXTURE_PASSWORD, retrying',
    'const options = { password: "process.env.FIXTURE_PASSWORD" }',
  ])('continues screening literal values in %s', text => {
    expect(scanDlp(text)).toMatchObject([{ rule: 'apiKeys' }])
  })
  it.each([
    'Show how to use `Authorization: Bearer YOUR_ACCESS_TOKEN` in the README.',
    '{apiKey: "YOUR_API_KEY", password: "YOUR_PASSWORD"}',
    'secret: YOUR_CLIENT_SECRET',
  ])('keeps an exact documentation placeholder intact in %s', text => {
    expect(scanDlp(text)).toEqual([])
  })
  it.each([
    'Authorization: Bearer YOUR_ACCESS_TOKEN_abc123',
    'Authorization: "Bearer YOUR_ACCESS_TOKEN more"',
    'password: YOUR_PASSWORD!abc123',
    'password: "YOUR_PASSWORD;abc123"',
    'password: YOUR_PASSWORD`abc123',
    'apiKey: sk-' + 'privacyfixture'.repeat(3),
    'secret: exampleSecret12345',
  ])('continues screening complete or suffixed credential values in %s', text => {
    expect(scanDlp(text)).toMatchObject([{ rule: 'apiKeys' }])
  })
  it('passes prose that describes an isolated PEM header or footer', () => {
    expect(scanDlp('Explain the literal -----BEGIN PRIVATE KEY----- marker and keep these instructions.')).toEqual([])
    expect(scanDlp('Compare -----BEGIN PRIVATE KEY----- with -----END PRIVATE KEY----- in the manual.')).toEqual([])
  })
  it('protects an incomplete PEM body without consuming later plain-text instructions', () => {
    const body = '-----BEGIN PRIVATE KEY-----\n' + 'SyntheticAbcdef'.repeat(3)
    const text = body + '\nKeep the remaining instructions intact.'
    const mapping = new Map<string, string>()
    const output = redactDlp(text, scanDlp(text), mapping)
    expect([...mapping.values()]).toEqual([body])
    expect(output).toMatch(/\nKeep the remaining instructions intact\.$/u)
  })
})
