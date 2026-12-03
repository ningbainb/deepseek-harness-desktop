const API = '/api/dsh-file-organizer/'
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u
const headers = { 'x-dsh-file-organizer': '1', 'content-type': 'application/json' }
const cleaned = value => typeof value === 'string'
  ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, 240)
  : ''

export function createFileOrganizationUndo({ runtimeProvider, confirmApproval, showConfirmation }) {
  const actionsByRuntime = new WeakMap()

  async function undo(event, runtime, origin, sessionId, journalId) {
    const isCurrentRuntime = () => runtimeProvider.status === runtime && runtime.url === origin
    const request = async (action, body) => {
      const response = await runtimeProvider.fetch(new URL(API + action, origin).href, {
        method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error('File organization undo request failed')
      return response.json()
    }
    try {
      if (!isCurrentRuntime()) return { status: 'failed' }
      const { challengeId, pending, moves } = await request('prepare', { sessionId, journalId })
      if (!isCurrentRuntime()) return { status: 'failed' }
      if (pending === 0) return { status: 'restored', restored: 0 }
      if (typeof challengeId !== 'string' || !ID.test(challengeId) || !Number.isSafeInteger(pending)
        || pending < 1 || pending > 24 || !Array.isArray(moves) || moves.length !== Math.min(6, pending)) {
        return { status: 'failed' }
      }
      const preview = moves.map(move => {
        const from = cleaned(move?.from)
        const to = cleaned(move?.to)
        if (!from || !to) throw new Error('Invalid file move')
        return `${to} → ${from}`
      }).join('\n')
      const approvalProof = await confirmApproval(event, challengeId, () => showConfirmation(pending, preview))
      if (!approvalProof) return { status: 'cancelled' }
      if (!isCurrentRuntime()) return { status: 'failed' }
      const { restored } = await request('restore', { challengeId, approvalProof })
      if (!Number.isSafeInteger(restored) || restored < 0 || restored > pending) return { status: 'failed' }
      return { status: 'restored', restored }
    } catch {
      return { status: 'failed' }
    }
  }

  return async function undoFileOrganization(event, sessionId, journalId) {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 160
      || typeof journalId !== 'string' || !ID.test(journalId)) return { status: 'failed' }
    const runtime = runtimeProvider.status
    const origin = runtime?.url
    if (typeof origin !== 'string' || !origin) return { status: 'failed' }

    // A new runtime can reuse the same named-pipe origin after restarting.
    let inFlight = actionsByRuntime.get(runtime)
    if (!inFlight) {
      inFlight = new Map()
      actionsByRuntime.set(runtime, inFlight)
    }
    const key = JSON.stringify([sessionId, journalId])
    const sender = event?.sender ?? event
    const frame = event?.senderFrame ?? event
    const existing = inFlight.get(key)
    if (existing) {
      // A new preparation would invalidate the challenge shown in the first dialog.
      return sender === existing.sender && frame === existing.frame ? existing.operation : { status: 'failed' }
    }
    const operation = Promise.resolve()
      .then(() => undo(event, runtime, origin, sessionId, journalId))
      .finally(() => inFlight.delete(key))
    inFlight.set(key, { sender, frame, operation })
    return operation
  }
}
