import { createHmac, randomBytes } from 'node:crypto'
import { runOrderedFileTransaction, writePrivateJson } from './atomic-write-adapter.mjs'
import { readJsonIfPresent } from './read-file-if-present.mjs'

const STATE_SCHEMA_VERSION = 1
const SECRET_BYTES = 32
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u

function normalizeState(value) {
  if (
    value === null
    || typeof value !== 'object'
    || Array.isArray(value)
    || Object.keys(value).length !== 2
    || value.schemaVersion !== STATE_SCHEMA_VERSION
    || typeof value.secret !== 'string'
    || !SECRET_PATTERN.test(value.secret)
  ) return undefined
  const secret = Buffer.from(value.secret, 'base64url')
  return secret.length === SECRET_BYTES ? secret : undefined
}

async function readIdentitySecret(path) {
  try {
    return normalizeState(await readJsonIfPresent(path))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}

function periodActor(secret, period) {
  return createHmac('sha256', secret).update(`dsh-desktop-product-analytics-v1:${period}`, 'utf8').digest('hex')
}

export class ProductAnalyticsIdentity {
  #secret

  constructor(secret) {
    if (!Buffer.isBuffer(secret) || secret.length !== SECRET_BYTES) {
      throw new TypeError('product analytics secret is invalid')
    }
    this.#secret = Buffer.from(secret)
  }

  actorsAt(date = new Date()) {
    if (!(date instanceof Date) || !Number.isFinite(date.valueOf())) {
      throw new TypeError('product analytics actor date is invalid')
    }
    const day = date.toISOString().slice(0, 10)
    const month = day.slice(0, 7)
    return Object.freeze({
      installationActor: periodActor(this.#secret, 'installation'),
      dailyActor: periodActor(this.#secret, `day:${day}`),
      monthlyActor: periodActor(this.#secret, `month:${month}`),
    })
  }
}

export class ProductAnalyticsIdentityStore {
  #operation

  constructor({ path } = {}) {
    if (typeof path !== 'string' || path.length === 0) {
      throw new TypeError('product analytics state path is required')
    }
    this.path = path
  }

  loadOrCreate() {
    this.#operation ??= this.#loadOrCreate().catch(error => {
      this.#operation = undefined
      throw error
    })
    return this.#operation
  }

  async #loadOrCreate() {
    const secret = await readIdentitySecret(this.path) ?? await runOrderedFileTransaction(this.path, async path => {
      const existing = await readIdentitySecret(path)
      if (existing !== undefined) return existing
      const generated = randomBytes(SECRET_BYTES)
      await writePrivateJson(path, {
        schemaVersion: STATE_SCHEMA_VERSION,
        secret: generated.toString('base64url'),
      })
      return generated
    }, { dirMode: 0o700 })
    return new ProductAnalyticsIdentity(secret)
  }
}
