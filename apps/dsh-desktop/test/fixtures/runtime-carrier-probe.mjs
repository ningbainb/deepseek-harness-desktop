// Executed by the real Electron binary in Node mode. The loader checks a
// matching Node/V8 pair as well as the npm engine range.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { PluginPackages, createRuntimeResolution } from '@deepseek-ai/dsh-app-boot'

const require = createRequire(import.meta.url)
const installAnchor = require.resolve('@deepseek-ai/dsh/package.json')
const resolution = await createRuntimeResolution({ installAnchor, home: process.env.DSH_HOME })
const ctx = new Context()
try {
  await ctx.plugin(PluginPackages, { resolution })
  assert.equal(ctx.pluginPackages.resolution, resolution)
  process.stdout.write(JSON.stringify({ electron: process.versions.electron, dsh: require(installAnchor).version }))
} finally {
  await ctx.fiber.dispose()
}
