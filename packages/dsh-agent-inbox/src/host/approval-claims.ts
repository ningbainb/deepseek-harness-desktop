import type { ApprovalOutcome, ApprovalRequestEvent, Session, SessionEvent } from './sdk-adapter.ts'

interface Claim {
  decision?: ApprovalOutcome
  listeners: Set<(outcome: ApprovalOutcome) => void>
  audit?: Ask
}
interface Ask {
  facts: Pick<ApprovalRequestEvent, 'toolName' | 'callId' | 'reason'>
  claim?: Claim
  outcome?: ApprovalOutcome
  receipts?: Set<(outcome: ApprovalOutcome) => void>
}

/** Public Host waterfall shares a borrowed request object. The SDK alone writes its decision journal. */
export function createApprovalClaims() {
  const claims = new WeakMap<object, Claim>()
  const journals = new WeakMap<Session, Map<string, Ask>>()
  function complete(claim: Claim, outcome: ApprovalOutcome) {
    if (claim.decision !== undefined) return false
    claim.decision = outcome
    for (const listener of claim.listeners) {
      try { listener(outcome) } catch { /* Other registered surfaces must still close. */ }
    }
    claim.listeners.clear()
    return true
  }
  function journal(session: Session, event: SessionEvent) {
    if (event.type === 'approval/asked') {
      let asks = journals.get(session)
      if (!asks) { asks = new Map(); journals.set(session, asks) }
      asks.set(event.data.id, { facts: event.data })
    } else if (event.type === 'approval/decided') {
      const asks = journals.get(session)
      const ask = asks?.get(event.data.id)
      asks?.delete(event.data.id)
      if (ask) {
        ask.outcome = event.data.outcome
        if (ask.claim) complete(ask.claim, event.data.outcome)
        for (const receipt of ask.receipts ?? []) receipt(event.data.outcome)
      }
    }
  }
  function resolve(request: object): Claim | undefined {
    const req = request as Partial<ApprovalRequestEvent>
    const session = req.agent?.session
    if (!session || typeof req.toolName !== 'string') return
    const matches = Array.from(journals.get(session)?.values() ?? []).filter(({ facts }) =>
      facts.toolName === req.toolName && facts.callId === req.callId && facts.reason === req.reason)
    if (matches.length > 1) return
    const audit = matches[0]
    const previous = claims.get(request)
    if (previous && (!audit || previous.audit === audit)) return previous
    if (audit?.claim) return
    const claim: Claim = { listeners: new Set(), ...(audit && { audit }) }
    claims.set(request, claim)
    if (audit) audit.claim = claim
    return claim
  }
  const service = {
    canReview: (request: object) => !!resolve(request)?.audit,
    claim(request: object, decision: 'allowed-once' | 'rejected') {
      const entry = resolve(request)
      return !!entry?.audit && !(request as ApprovalRequestEvent).signal?.aborted && complete(entry, decision)
    },
    async confirm(request: object, decision: 'allowed-once' | 'rejected') {
      const entry = claims.get(request)
      const audit = entry?.audit
      if (!audit || entry.decision !== decision) return false
      if (audit.outcome !== undefined) return audit.outcome === decision
      const receipts = audit.receipts ??= new Set()
      return new Promise<boolean>(resolve => {
        const done = (outcome?: ApprovalOutcome) => {
          clearTimeout(timer)
          receipts.delete(done)
          resolve(outcome === decision)
        }
        const timer = setTimeout(done, 3000).unref()
        receipts.add(done)
      })
    },
    observe(request: object, listener: (outcome: ApprovalOutcome) => void) {
      const entry = resolve(request)
      if (!entry) return () => {}
      if (entry.decision !== undefined) listener(entry.decision)
      else entry.listeners.add(listener)
      return () => { entry.listeners.delete(listener) }
    },
  }
  return { service, journal, completion(request: object) {
    const entry = claims.get(request)
    return (decision: ApprovalOutcome) => { if (entry) complete(entry, decision) }
  } }
}
