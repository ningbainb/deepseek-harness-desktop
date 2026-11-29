import { describe, expect, it } from 'vitest'
import { defaultRules, redactDlp, scanDlp } from '../src/core/dlp-scanner.ts'
import { sensitivePath } from '../src/core/sensitive-paths.ts'
import { foldHome } from '../src/prompt-privacy.ts'

describe('content privacy', () => {
  const scope = { home: '/home/alex', cwd: '/home/alex/work', dshHome: '/srv/dsh' }
  it.each(['~/.ssh/id_test', '~/.aws/config', '~/.docker/config.json', '/srv/dsh/.credentials.yaml', './.env.local', 'test-data/x', 'key.pem', 'server.key',
    'id_rsa', 'id_ed25519', 'chrome/Default/Network/Cookies', 'chrome/Profile 1/Login Data'])('identifies %s', path => {
    expect(sensitivePath(path, scope)).toBeTruthy()
  })
  it.each(['./.env.example', '.env.template', '/var/www/index.html', '/home/alex-other/.ssh/id'])('allows %s', path => {
    expect(sensitivePath(path, scope)).toBeUndefined()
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
    expect(scanDlp(entropyFixture)).toHaveLength(1)
    expect(scanDlp(entropyFixture, { ...defaultRules, highEntropy: false })).toEqual([])
    expect(scanDlp('Ready on 192.168.1.12')).toEqual([])
    expect(scanDlp('Ready on 192.168.1.12', { ...defaultRules, piiAndInternalNet: true })).toHaveLength(1)
    expect(scanDlp('Built 3 files successfully in 24 ms')).toEqual([])
  })
})
