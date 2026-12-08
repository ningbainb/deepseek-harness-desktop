const assert = require('node:assert/strict')
const { test } = require('node:test')

for (let index = 1; index <= 4000; index++) {
  if (index === 37) {
    test('checkout retains the selected currency', context => {
      context.diagnostic('affected file: packages/checkout/src/currency.ts')
      context.diagnostic('reported cause: the mapper falls back to USD for JPY')
      const mappedCurrency = new Map([['USD', 'USD']]).get('JPY') ?? 'USD'
      assert.equal(mappedCurrency, 'JPY')
    })
  } else if (index === 2049) {
    test('inventory preserves the SKU across a replay', context => {
      context.diagnostic('affected file: packages/inventory/src/replay.ts')
      context.diagnostic('reported cause: the replay drops the SKU before applying the event')
      const { quantity } = { sku: '仓库-\u{20000}', quantity: 2 }
      assert.deepEqual({ quantity }, { sku: '仓库-\u{20000}', quantity: 2 })
    })
  } else if (index === 3955) {
    test('receipt export finishes with an acknowledgement', context => {
      context.diagnostic('affected file: packages/receipts/src/export.ts')
      context.diagnostic('unverified hypothesis: a stale receipt queue')
      assert.equal(false, true, 'acknowledgement missing')
    })
  } else if (index === 1999) {
    test('invoicing fixture is unavailable', { skip: 'optional fixture' }, () => {})
  } else {
    test(`订单回归 ${index} serializes its quantity and SKU`, () => {
      const record = { sku: `仓库-\u{20000}-${index}`, quantity: index }
      assert.deepEqual(JSON.parse(JSON.stringify(record)), record)
    })
  }
}
