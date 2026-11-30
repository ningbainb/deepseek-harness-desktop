import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { bindDesktopBundleInventory, DESKTOP_COMMUNITY_INDEX_URL, installDesktopWorkshopInventory } from '../src/runtime-community-index.mjs'

class Inventory extends Service {
  reads = 0
  constructor(ctx) { super(ctx, 'pluginManager') }
  async listBundles() {
    this.reads++
    return [{ name: '@linxin666/dsh-desktop-repair', rows: [], invocation: this.ctx.invocation }]
  }
}

class Market extends Service {
  constructor(ctx) { super(ctx, 'pluginMarket') }
  async search() { return this.ctx.get('pluginManager').listBundles() }
}

test('scoped Cordis calls keep the gateway receiver, and unloading restores both inherited methods', async () => {
  const ctx = new Context()
  try {
    installDesktopWorkshopInventory(ctx, fileURLToPath(new URL('../', import.meta.url)))
    const inventoryPlugin = await ctx.plugin({ apply(scope) { new Inventory(scope) } })
    const marketPlugin = await ctx.plugin({ apply(scope) { new Market(scope) } })
    const market = ctx.get('pluginMarket')
    const caller = ctx.extend({ invocation: 'native-inventory' })
    const inventory = caller.get('pluginManager')
    const [bundle] = await inventory.listBundles()
    assert.equal(bundle.invocation, 'native-inventory')
    assert.equal(bundle.meta.title.en, 'Plugin Repair')
    await caller.get('pluginMarket').search(DESKTOP_COMMUNITY_INDEX_URL)
    assert.equal(inventory.reads, 1, 'the Workshop reuses the same inventory')
    await marketPlugin.dispose()
    assert.equal(Object.hasOwn(market, 'search'), false)
    assert.equal((await caller.get('pluginManager').listBundles())[0].meta.title.en, 'Plugin Repair')
    await inventoryPlugin.dispose()
    assert.equal(Object.hasOwn(inventory, 'listBundles'), false)
    assert.equal((await inventory.listBundles())[0].meta, undefined)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('late Cordis method replacements remain owned by the replacing service', async () => {
  const ctx = new Context()
  const inventory = new Inventory(ctx)
  const market = new Market(ctx)
  const binding = bindDesktopBundleInventory(ctx.get('pluginManager'), () => undefined)
  const detach = binding.attachMarket(ctx.get('pluginMarket'))
  const replacement = async () => []
  inventory.listBundles = replacement
  market.search = replacement
  detach()
  binding.dispose()
  assert.equal(inventory.listBundles, replacement)
  assert.equal(market.search, replacement)
  await ctx.fiber.dispose()
})
