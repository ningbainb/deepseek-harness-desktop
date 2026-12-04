import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { ConnectorRegistryService, ConnectorSecretVault } from '@ningbainb/dsh-desktop-compat'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const worker = `
  import fs from 'node:fs/promises'
  import { syncBuiltinESMExports } from 'node:module'
  import { join } from 'node:path'
  import { Context } from '@deepseek-ai/cordis'
  import { ConnectorRegistryService } from '@ningbainb/dsh-desktop-compat'

  const [home, phase] = process.argv.slice(1)
  const config = join(home, 'connectors', 'config.json')
  const vault = join(home, 'connectors', 'secrets.enc.json')
  const rename = fs.rename
  let vaultWrites = 0
  fs.rename = async (source, destination) => {
    if (destination === vault) vaultWrites++
    if ((phase === 'staged' && destination === config) || (phase === 'committed' && destination === vault && vaultWrites === 2)) {
      process.send('publication held')
      await new Promise(() => {})
    }
    return rename(source, destination)
  }
  syncBuiltinESMExports()
  process.on('message', () => {})
  await new ConnectorRegistryService(new Context(), { dshHome: home }).configure('tencent-docs', {
    accountLabel: 'candidate', secretFields: { token: 'synthetic-candidate-token' },
  })
`

for (const phase of ['staged', 'committed']) {
  test(`connector credentials follow the saved config after a process dies during ${phase} publication`, { timeout: 12_000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-connector-publication-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    await new ConnectorRegistryService(new Context(), { dshHome: home }).configure('tencent-docs', {
      accountLabel: 'before', secretFields: { token: 'synthetic-original-token' },
    })
    const rawVault = join(home, 'connectors', 'secrets.enc.json')
    const child = spawn(process.execPath, ['--input-type=module', '-e', worker, home, phase], {
      cwd: appDir, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
    })
    const exited = once(child, 'exit')
    try {
      const started = await Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(6_000) }),
        exited.then(() => { throw new Error('Connector fixture exited before reaching its publication boundary') }),
      ])
      assert.equal(started[0], 'publication held')
      const file = await readFile(rawVault, 'utf8')
      assert.equal(Object.hasOwn(JSON.parse(file).staged.entries, 'tencent-docs/default/token'), true)
      assert.doesNotMatch(file, /synthetic-(original|candidate)-token/u)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
    }

    const service = new ConnectorRegistryService(new Context(), { dshHome: home })
    const vault = new ConnectorSecretVault(home)
    const committed = phase === 'committed'
    const item = (await service.snapshot()).items.find(item => item.entry.id === 'tencent-docs')
    assert.equal(item?.config.profiles.default.accountLabel, committed ? 'candidate' : 'before')
    const expected = committed ? 'synthetic-candidate-token' : 'synthetic-original-token'
    assert.equal(await vault.getSecret('tencent-docs', 'default', 'token'), expected)
    await service.configure('tencent-docs', { accountLabel: 'label-only' })
    assert.equal(await vault.getSecret('tencent-docs', 'default', 'token'), expected)
    await service.configure('tencent-docs', { secretFields: { token: 'synthetic-retry-token' } })
    assert.equal(await vault.getSecret('tencent-docs', 'default', 'token'), 'synthetic-retry-token')
    assert.equal(JSON.parse(await readFile(rawVault, 'utf8')).staged, undefined)
  })
}
