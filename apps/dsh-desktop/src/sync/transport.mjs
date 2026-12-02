import { createHash, createHmac } from 'node:crypto'
import { isRecord, MAX_SYNC_ENVELOPE, SyncError } from './envelope.mjs'

const SHA256 = value => createHash('sha256').update(value).digest('hex')
const HMAC = (key, value) => createHmac('sha256', key).update(value).digest()
const SAFE_PATH = /^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]+\.dshsync$/u
const REGION = /^[a-z0-9][a-z0-9-]{0,39}$/u
const TIMEOUT_MS = 30_000

function exactFields(record, keys) {
  return isRecord(record) && Object.keys(record).every(key => keys.includes(key))
}

export function parseSyncDestination(destination) {
  const invalid = () => new SyncError('invalid-destination', 'Enter the exact HTTPS URL of a .dshsync file.')
  if (!isRecord(destination) || !['webdav', 's3'].includes(destination.kind)
    || !exactFields(destination, destination.kind === 's3' ? ['kind', 'url', 'region'] : ['kind', 'url'])
    || typeof destination.url !== 'string' || destination.url.length > 2_048) throw invalid()
  const parts = /^https:\/\/([^/?#@\\\s]+)(\/[^?#]*)$/u.exec(destination.url)
  if (!parts || !SAFE_PATH.test(parts[2]) || parts[2].split('/').some(segment => segment === '.' || segment === '..')) throw invalid()
  let url
  try { url = new URL(destination.url) } catch { throw invalid() }
  if (url.username || url.password || url.pathname !== parts[2]) throw invalid()
  const { kind, region } = destination
  if (kind === 's3' && (typeof region !== 'string' || !REGION.test(region))) {
    throw new SyncError('invalid-destination', 'Enter the S3 signing region.')
  }
  return Object.freeze({ kind, url: url.href, origin: url.origin, host: url.host, path: url.pathname, ...(region ? { region } : {}) })
}

function safeHeaderText(text, limit = 4_096) {
  return typeof text === 'string' && text.length <= limit && text.trim() === text && !!text && !/[\u0000-\u001f\u007f]/u.test(text)
}

export function parseSyncCredentials({ kind }, credentials) {
  const invalid = () => new SyncError('invalid-credentials', 'Enter credentials for the selected backup provider.')
  if (kind === 'webdav') {
    if (!exactFields(credentials, ['username', 'password']) || !safeHeaderText(credentials.username, 256)
      || credentials.username.includes(':') || !safeHeaderText(credentials.password)) throw invalid()
    return { username: credentials.username, password: credentials.password }
  }
  if (!exactFields(credentials, ['accessKeyId', 'secretAccessKey', 'sessionToken'])
    || typeof credentials.accessKeyId !== 'string' || !/^[a-zA-Z0-9_-]{3,128}$/u.test(credentials.accessKeyId)
    || !safeHeaderText(credentials.secretAccessKey, 256)
    || (credentials.sessionToken !== undefined && (typeof credentials.sessionToken !== 'string'
      || !/^[a-zA-Z0-9_+=/.-]{1,4096}$/u.test(credentials.sessionToken)))) throw invalid()
  return { accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey, sessionToken: credentials.sessionToken }
}

// Header-based S3 SigV4, restricted to the exact URL and a single hashed payload.
export function signedS3Headers(method, destination, credentials, body, now = new Date()) {
  const date = now.toISOString().replaceAll(/[-:]|\.\d{3}/gu, '')
  const day = date.slice(0, 8)
  const payloadHash = SHA256(body ?? '')
  const headers = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': date }
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken
  const signed = { host: destination.host, ...headers }
  const names = Object.keys(signed).sort()
  const signedNames = names.join(';')
  const canonicalHeaders = names.map(name => name + ':' + signed[name] + '\n').join('')
  const canonical = [method, destination.path, '', canonicalHeaders, signedNames, payloadHash].join('\n')
  const scope = [day, destination.region, 's3', 'aws4_request'].join('/')
  const message = ['AWS4-HMAC-SHA256', date, scope, SHA256(canonical)].join('\n')
  let key = Buffer.from('AWS4' + credentials.secretAccessKey)
  try {
    for (const value of [day, destination.region, 's3', 'aws4_request']) {
      const next = HMAC(key, value)
      key.fill(0)
      key = next
    }
    const signature = HMAC(key, message).toString('hex')
    headers.authorization = 'AWS4-HMAC-SHA256 Credential=' + credentials.accessKeyId + '/' + scope
      + ', SignedHeaders=' + signedNames + ', Signature=' + signature
    return headers
  } finally {
    key.fill(0)
  }
}

async function readResponse(response) {
  const length = Number(response.headers.get('content-length'))
  if (length > MAX_SYNC_ENVELOPE) {
    await response.body?.cancel().catch(() => {})
    throw new SyncError('oversized-backup', 'Remote backup exceeds the size limit.')
  }
  const buffer = []
  let received = 0
  if (response.body) {
    for await (const chunk of response.body) {
      received += chunk.byteLength
      if (received > MAX_SYNC_ENVELOPE) throw new SyncError('oversized-backup', 'Remote backup exceeds the size limit.')
      buffer.push(chunk)
    }
  }
  return Buffer.concat(buffer, received)
}

export async function transferSyncBackup(request, destination, credentials, method, body) {
  const headers = destination.kind === 's3'
    ? signedS3Headers(method, destination, credentials, body)
    : { authorization: 'Basic ' + Buffer.from(credentials.username + ':' + credentials.password).toString('base64') }
  if (body) Object.assign(headers, { 'content-type': 'application/octet-stream', 'if-none-match': '*' })
  try {
    const response = await request(destination.url, {
      method, headers, body, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (method === 'GET' && response.status === 200) return await readResponse(response)
    await response.body?.cancel().catch(() => {})
    if ([400, 401, 403, 404, 409, 412].includes(response.status)) {
      if (response.status === 409) {
        if (destination.kind === 'webdav') {
          throw new SyncError('webdav-conflict', 'WebDAV reported a conflict. Check that the parent folder exists and verify the file URL before retrying.')
        }
        throw new SyncError('s3-conflict', 'S3 reported a conflict. Check for concurrent changes to the backup object before retrying.')
      }
      if (method === 'PUT' && response.status === 412) {
        throw new SyncError('remote-conflict', 'A backup already exists at this URL. Use a new file name.')
      }
      throw new SyncError('remote-rejected', 'The backup provider rejected the request (HTTP ' + response.status + ').')
    }
    if (method !== 'PUT' || ![200, 201, 204].includes(response.status)) {
      throw new SyncError('remote-failed', 'The backup provider did not complete the request.')
    }
  } catch (error) {
    if (error instanceof SyncError) throw error
    throw new SyncError('remote-unreachable', 'The backup provider could not be reached securely.')
  }
}
