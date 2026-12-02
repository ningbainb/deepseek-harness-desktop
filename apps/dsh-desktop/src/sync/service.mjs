import { decryptSyncSnapshot, encryptSyncSnapshot, SYNC_DOMAINS, SyncError, validateSyncPassphrase } from './envelope.mjs'
import { parseSyncCredentials, parseSyncDestination, transferSyncBackup } from './transport.mjs'

const countRows = snapshot => Object.fromEntries(SYNC_DOMAINS.map(domain => [domain, snapshot[domain].length]))

export class EncryptedSyncService {
  #busy = false
  #stores
  #confirm
  #request

  constructor({ stores, confirm, request = globalThis.fetch }) {
    if (typeof confirm !== 'function' || typeof request !== 'function'
      || SYNC_DOMAINS.some(domain => typeof stores?.[domain]?.read !== 'function' || typeof stores[domain].prepare !== 'function')) {
      throw new TypeError('Encrypted sync requires an owner confirmation and three scoped stores.')
    }
    this.#stores = stores
    this.#confirm = confirm
    this.#request = request
  }

  backup(args) { return this.#run('backup', args) }
  restore(args) { return this.#run('restore', args) }

  async #run(operation, args) {
    if (this.#busy) throw new SyncError('busy', 'Another backup or restore is in progress.')
    this.#busy = true
    try {
      const { destination: input, credentials: supplied, passphrase } = args ?? {}
      const destination = parseSyncDestination(input)
      const credentials = parseSyncCredentials(destination, supplied)
      validateSyncPassphrase(passphrase)
      return operation === 'backup'
        ? await this.#backup(destination, credentials, passphrase)
        : await this.#restore(destination, credentials, passphrase)
    } finally {
      this.#busy = false
    }
  }

  async #backup(destination, credentials, passphrase) {
    const snapshot = {}
    try {
      for (const domain of SYNC_DOMAINS) snapshot[domain] = await this.#stores[domain].read()
    } catch {
      throw new SyncError('invalid-store-data', 'A local store could not be read safely.')
    }
    const body = await encryptSyncSnapshot(snapshot, passphrase, [
      credentials.password, credentials.accessKeyId, credentials.secretAccessKey, credentials.sessionToken,
    ])
    const counts = countRows(snapshot)
    if (await this.#confirm(Object.freeze({ operation: 'backup', url: destination.url, counts: Object.freeze(counts) })) !== true) {
      return { status: 'cancelled' }
    }
    await transferSyncBackup(this.#request, destination, credentials, 'PUT', body)
    return { status: 'backed-up', counts, bytes: body.length }
  }

  async #restore(destination, credentials, passphrase) {
    const body = await transferSyncBackup(this.#request, destination, credentials, 'GET')
    const snapshot = await decryptSyncSnapshot(body, passphrase)
    const plans = {}
    try {
      for (const domain of SYNC_DOMAINS) {
        plans[domain] = await this.#stores[domain].prepare(snapshot[domain])
        if (typeof plans[domain] !== 'function') throw new TypeError('Expected a restore plan.')
      }
    } catch {
      throw new SyncError('invalid-store-data', 'This backup contains invalid or unavailable local data.')
    }
    if (await this.#confirm(Object.freeze({ operation: 'restore', url: destination.url, counts: Object.freeze(countRows(snapshot)) })) !== true) {
      return { status: 'cancelled' }
    }
    const domains = {}
    for (const domain of SYNC_DOMAINS) {
      try {
        domains[domain] = await plans[domain]()
      } catch {
        const label = { memory: 'memories', plays: 'verified scripts', apps: 'private apps' }[domain]
        throw new SyncError('restore-incomplete', 'Could not finish restoring ' + label
          + '. Check the local data before retrying. Completed records are kept.', { domains, failedDomain: domain })
      }
    }
    return { status: 'restored', domains }
  }
}
