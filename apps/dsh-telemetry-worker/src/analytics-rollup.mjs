const DATASET = 'dsh_desktop_events'
const GROUPS = 'event,app_version,channel,os_family,language,outcome,detail,bucket,model,error_type,country_code,source,position,strategy'
const GROUP_FIELDS = GROUPS.split(',')
const PAGE_SIZE = 1200
export const MAX_ROLLUP_PAGES = 16
const PAGE_BYTES = 1_500_000

export function rollupQuery(day, offset = 0, cutoff) {
  if (!/^\d{4}-\d\d-\d\d$/u.test(day)) throw new TypeError('invalid rollup day')
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > PAGE_SIZE * MAX_ROLLUP_PAGES) throw new TypeError('invalid rollup offset')
  if (cutoff !== undefined && !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u.test(cutoff)) throw new TypeError('invalid rollup cutoff')
  const before = cutoff ? ` AND timestamp < toDateTime('${cutoff}')` : ''
  return `SELECT blob2 AS event, blob3 AS app_version, blob4 AS channel, blob5 AS os_family, blob6 AS language,
    blob7 AS outcome, blob8 AS detail, blob9 AS bucket, blob10 AS model, blob11 AS error_type, blob12 AS country_code,
    blob13 AS source, blob14 AS position, blob15 AS strategy,
    SUM(_sample_interval * double1) AS count, MAX(_sample_interval) AS sample_interval
    FROM ${DATASET} WHERE blob1 = '${day}' AND timestamp >= toDateTime('${day} 00:00:00')${before}
    GROUP BY ${GROUPS}
    ORDER BY ${GROUPS}
    LIMIT ${PAGE_SIZE} OFFSET ${offset} FORMAT JSON`
}
export async function rollupAnalytics(env, { now = new Date(), fetchImpl = fetch, diagnostic = () => {} } = {}) {
  if (!/^[a-f0-9]{32}$/u.test(env.ANALYTICS_ACCOUNT_ID ?? '') || !env.ANALYTICS_READ_TOKEN) throw new Error('analytics rollup credentials unavailable')
  // Recompute whole UTC days. Absolute snapshots are idempotent on retries;
  // yesterday and the preceding day cover delayed AE ingestion across midnight.
  const failures = []
  for (let offset = 0; offset < 3; offset++) {
    const day = new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10)
    try {
      await rollupDay(env, day, now, fetchImpl, diagnostic)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}

async function rollupDay(env, day, now, fetchImpl, diagnostic) {
  const pages = []
  const groups = new Set()
  const snapshotAt = now.toISOString()
  const cutoff = snapshotAt.slice(0, 19).replace('T', ' ')
  for (let page = 0; page <= MAX_ROLLUP_PAGES; page++) {
    const offset = page * PAGE_SIZE
    const result = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${env.ANALYTICS_ACCOUNT_ID}/analytics_engine/sql`, {
      method: 'POST', headers: { authorization: `Bearer ${env.ANALYTICS_READ_TOKEN}`, 'content-type': 'text/plain' },
      body: rollupQuery(day, offset, cutoff), signal: AbortSignal.timeout(10_000),
    })
    if (!result.ok) throw new Error('analytics query unavailable')
    const body = await result.json(), rows = body.data
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE ||
      rows.length < PAGE_SIZE && body.rows_before_limit_at_least > offset + rows.length ||
      page === MAX_ROLLUP_PAGES && rows.length > 0) throw new Error('analytics rollup incomplete')
    if (!rows.length) break
    for (const row of rows) {
      if (!row || !Number.isFinite(Number(row.count)) || Number(row.count) < 0 ||
        !Number.isFinite(Number(row.sample_interval)) || Number(row.sample_interval) < 1) throw new Error('invalid analytics rollup')
      const key = JSON.stringify(GROUP_FIELDS.map(name => row[name] ?? null))
      if (groups.has(key)) throw new Error('analytics rollup incomplete')
      groups.add(key)
    }
    const json = JSON.stringify(rows)
    if (new TextEncoder().encode(json).byteLength > PAGE_BYTES) throw new Error('analytics rollup page too large')
    pages.push(json)
    if (rows.length < PAGE_SIZE) break
  }
  // Empty queries must not erase previously observed data during an AE outage.
  if (!pages.length) return
  const snapshotKey = crypto.randomUUID()
  const first = env.METRICS.prepare(`INSERT INTO analytics_daily (day, snapshot_at, data, snapshot_key) VALUES (?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET snapshot_at=excluded.snapshot_at, data=excluded.data, snapshot_key=excluded.snapshot_key
    WHERE excluded.snapshot_at > analytics_daily.snapshot_at`).bind(day, snapshotAt, pages[0], snapshotKey)
  if (pages.length === 1) {
    diagnostic(await first.run())
    return
  }
  const rest = pages.slice(1).map((data, index) => env.METRICS.prepare(`INSERT INTO analytics_daily_pages (day, page, snapshot_key, data)
    SELECT ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM analytics_daily WHERE day=? AND snapshot_key=?)
    ON CONFLICT(day, page) DO UPDATE SET snapshot_key=excluded.snapshot_key, data=excluded.data
`).bind(day, index + 1, snapshotKey, data, day, snapshotKey))
  for (const written of await env.METRICS.batch([first, ...rest])) diagnostic(written)
}
