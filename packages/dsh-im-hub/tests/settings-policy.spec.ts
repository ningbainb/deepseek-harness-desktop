import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SECRET_MASK,
  SETTINGS_FILE,
  defaultAccessPolicy,
  defaultSettings,
  evaluateAccess,
  isApprovalAuthorized,
  normalizeSettings,
  readSettings,
  redactSettingsForClient,
  writeSettingsAtomic,
} from '../src/index.ts'
import { loadSettings } from '../src/host/settings-store.ts'
import { replacePrivateJson } from '../src/host/private-settings-file.ts'

describe('dsh-im-hub settings and access policy', () => {
  it('keeps the legacy IM file in place when Windows denies atomic migration', async () => {
    const home = await mkdtemp(join(tmpdir(), 'im-hub-migration-rollback-'))
    const path = join(home, SETTINGS_FILE)
    const original = '{"version":1,"busyMode":"steer"}'
    try {
      await writeFile(path, original, 'utf8')
      let moves = 0
      const blocked = Object.assign(new Error('synthetic sharing violation'), { code: 'EBUSY' })
      const envelope = { format: 'dsh-desktop-credentials', version: 1, payload: 'synthetic ciphertext' }
      await expect(replacePrivateJson(path, envelope, 'win32', async () => {
        moves += 1
        throw blocked
      }, { backupOnWindows: false })).rejects.toThrow('synthetic sharing violation')
      expect(moves).toBe(1)
      expect(await readFile(path, 'utf8') === original).toBe(true)
      expect(await readdir(home)).toEqual([SETTINGS_FILE])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('migrates legacy settings atomically and preserves masked edits behind the storage service', async () => {
    const home = await mkdtemp(join(tmpdir(), 'im-hub-desktop-migration-'))
    const path = join(home, SETTINGS_FILE)
    const credential = 'synthetic-im-migration-value'
    const legacy = JSON.stringify({ version: 1, channels: { webhook: { signingSecret: credential } } })
    let available = false
    let sealedValue: unknown
    const desktop = {
      seal(_scope: string, value: unknown) {
        if (!available) throw new Error('Desktop credential storage is unavailable')
        sealedValue = value
        return { format: 'dsh-desktop-credentials', version: 1, payload: 'synthetic ciphertext' }
      },
      open: () => structuredClone(sealedValue),
    }
    try {
      await writeFile(path, legacy, 'utf8')
      await expect(loadSettings(home, desktop)).rejects.toThrow(/unavailable/i)
      expect(await readFile(path, 'utf8') === legacy).toBe(true)
      available = true
      expect((await loadSettings(home, desktop)).channels.webhook.signingSecret === credential).toBe(true)
      expect((await readFile(path, 'utf8')).includes(credential)).toBe(false)
      await expect(writeSettingsAtomic({ enabled: true }, home)).rejects.toThrow(/Desktop credential/i)
      const saved = await writeSettingsAtomic({ channels: { webhook: { signingSecret: SECRET_MASK } }, busyMode: 'steer' }, home, process.platform, desktop)
      expect(saved.settings.channels.webhook.signingSecret === credential).toBe(true)
      expect(saved.settings.busyMode).toBe('steer')
      expect(await readdir(home)).toEqual([SETTINGS_FILE])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('defaults to fail-closed allowlist and disabled channels', () => {
    const s = defaultSettings()
    expect(s.enabled).toBe(false)
    expect(s.dualApproval).toBe(true)
    expect(s.busyMode).toBe('queue')
    expect(s.channels.feishu.enabled).toBe(false)
    expect(s.channels.feishu.access.mode).toBe('allowlist')
    expect(s.channels.feishu.access.groupMentionOnly).toBe(true)
  })

  it('masks secrets for client and preserves stored secrets when masked round-trips', async () => {
    const home = await mkdtemp(join(tmpdir(), 'im-hub-settings-'))
    try {
      const initial = defaultSettings()
      initial.enabled = true
      initial.channels.feishu.enabled = true
      initial.channels.feishu.appId = 'cli_123'
      initial.channels.feishu.appSecret = 'super-secret-feishu'
      initial.channels.wecom.webhookUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=my-secret-key'
      initial.channels.webhook.signingSecret = 'hmac-top-secret'

      const saved = await writeSettingsAtomic(initial, home)
      expect(saved.problems).toEqual([])

      const redacted = redactSettingsForClient(saved.settings)
      expect(redacted.channels.feishu.appSecret).toBe(SECRET_MASK)
      expect(redacted.channels.wecom.webhookUrl).toContain(`key=${SECRET_MASK}`)
      expect(redacted.channels.webhook.signingSecret).toBe(SECRET_MASK)

      // Client edits busyMode and sends back redacted secrets -> stored secrets remain intact!
      redacted.busyMode = 'steer'
      const updated = await writeSettingsAtomic(redacted, home)
      expect(updated.settings.busyMode).toBe('steer')
      expect(updated.settings.channels.feishu.appSecret).toBe('super-secret-feishu')
      expect(updated.settings.channels.wecom.webhookUrl).toBe(
        'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=my-secret-key',
      )
      expect(updated.settings.channels.webhook.signingSecret).toBe('hmac-top-secret')

      const reread = await readSettings(home)
      expect(reread.channels.feishu.appSecret).toBe('super-secret-feishu')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it.each(['{ broken', 'null', '[]'])('preserves an invalid settings document on save (%s)', async (content) => {
    const home = await mkdtemp(join(tmpdir(), 'im-hub-invalid-'))
    const path = join(home, SETTINGS_FILE)
    try {
      await writeFile(path, content)
      await expect(writeSettingsAtomic({ busyMode: 'steer' }, home)).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(content)
      expect(await readdir(home)).toEqual([SETTINGS_FILE])
      expect(await readSettings(home)).toEqual(defaultSettings())
      await writeFile(path, '{}')
      expect((await writeSettingsAtomic({ busyMode: 'steer' }, home)).settings.busyMode).toBe('steer')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('leaves an unreadable settings target and its contents in place', async () => {
    const home = await mkdtemp(join(tmpdir(), 'im-hub-read-error-'))
    const path = join(home, SETTINGS_FILE)
    try {
      await mkdir(path)
      await writeFile(join(path, 'sentinel'), 'preserve')
      await expect(writeSettingsAtomic({ enabled: true }, home)).rejects.toThrow()
      expect(await readFile(join(path, 'sentinel'), 'utf8')).toBe('preserve')
      expect(await readdir(home)).toEqual([SETTINGS_FILE])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('merges concurrent partial saves with the last stored settings and secret', async () => {
    const home = await mkdtemp(join(tmpdir(), 'im-hub-concurrent-'))
    try {
      await writeSettingsAtomic({ channels: { webhook: { signingSecret: 'original' } } }, home)
      await Promise.all([
        writeSettingsAtomic({ busyMode: 'steer', channels: { webhook: { signingSecret: 'rotated' } } }, home),
        writeSettingsAtomic({ maxReplyChars: 713, channels: { webhook: { signingSecret: SECRET_MASK } } }, home),
      ])
      expect(await readSettings(home)).toMatchObject({
        busyMode: 'steer', maxReplyChars: 713, channels: { webhook: { signingSecret: 'rotated' } },
      })
      expect(await readdir(home)).toEqual([SETTINGS_FILE])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('clamps maxReplyChars and replayWindowSec and flags missing credentials', () => {
    const { settings, problems } = normalizeSettings({
      enabled: true,
      maxReplyChars: 999999,
      channels: {
        webhook: { enabled: true, replayWindowSec: 5 },
      },
    })
    expect(settings.maxReplyChars).toBe(16000)
    expect(settings.channels.webhook.replayWindowSec).toBe(30)
    expect(problems.some((p) => p.includes('signingSecret'))).toBe(true)
  })

  it('enforces direct allowlist, group allowlist, and mention gate fail-closed', () => {
    const policy = defaultAccessPolicy()
    policy.allowUsers = ['u1']
    policy.allowGroups = ['g1']

    expect(
      evaluateAccess(
        {
          channel: 'feishu',
          messageId: 'm1',
          conversationId: 'c1',
          chatType: 'direct',
          senderId: 'u2',
          text: 'hi',
          receivedAt: Date.now(),
        },
        policy,
      ),
    ).toEqual({ allowed: false, reason: 'sender-not-allowed' })

    expect(
      evaluateAccess(
        {
          channel: 'feishu',
          messageId: 'm2',
          conversationId: 'c1',
          chatType: 'direct',
          senderId: 'u1',
          text: 'hi',
          receivedAt: Date.now(),
        },
        policy,
      ),
    ).toEqual({ allowed: true })

    expect(
      evaluateAccess(
        {
          channel: 'feishu',
          messageId: 'm3',
          conversationId: 'g1',
          chatType: 'group',
          senderId: 'u1',
          text: 'hi',
          mentioned: false,
          receivedAt: Date.now(),
        },
        policy,
      ),
    ).toEqual({ allowed: false, reason: 'mention-required' })

    expect(
      evaluateAccess(
        {
          channel: 'feishu',
          messageId: 'm4',
          conversationId: 'g2',
          chatType: 'group',
          senderId: 'u1',
          text: 'hi',
          mentioned: true,
          receivedAt: Date.now(),
        },
        policy,
      ),
    ).toEqual({ allowed: false, reason: 'group-not-allowed' })

    expect(isApprovalAuthorized('u1', policy)).toBe(true)
    expect(isApprovalAuthorized('u2', policy)).toBe(false)
  })
})
