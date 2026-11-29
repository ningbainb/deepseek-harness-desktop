import { useEffect, useRef, useState } from 'react'
import { confirmApproval, readApproval, type ApprovalDecision, type ApprovalDetail } from './api.ts'

type Review =
  | { phase: 'idle' | 'reading' | 'checking' | 'retry' | 'unconfirmed' | 'submitting' | 'closed' }
  | { phase: 'ready'; detail: ApprovalDetail; refreshed: boolean }
  | { phase: 'confirmed'; decision: ApprovalDecision }

/** Mounted for exactly one Host request. Every read obtains a new device-bound review token. */
export function useApprovalReview(requestId: string, sessionId: string) {
  const [state, setState] = useState<Review>({ phase: 'idle' })
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => { active.current?.abort() }, [])

  async function refresh(controller: AbortController, uncertain: boolean) {
    if (controller.signal.aborted) return
    setState({ phase: uncertain ? 'checking' : 'reading' })
    try {
      const detail = await readApproval(requestId, sessionId, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]))
      if (controller.signal.aborted) return
      setState(detail ? { phase: 'ready', detail, refreshed: uncertain } : { phase: 'closed' })
    } catch {
      if (!controller.signal.aborted) setState({ phase: uncertain ? 'unconfirmed' : 'retry' })
    }
  }

  async function run(action: (controller: AbortController) => Promise<void>) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    try { await action(controller) } finally { active.current = null }
  }
  function review() {
    return run(controller => refresh(controller, state.phase === 'unconfirmed'))
  }
  function decide(decision: ApprovalDecision) {
    if (state.phase !== 'ready') return
    return run(async controller => {
      setState({ phase: 'submitting' })
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
        if (await confirmApproval(requestId, decision, state.detail.reviewId, signal)) {
          if (!controller.signal.aborted) setState({ phase: 'confirmed', decision })
          return
        }
      } catch {
        // Losing a response cannot tell us whether the Host recorded the decision.
      }
      // Obtain a fresh device-bound review before enabling another explicit decision.
      await refresh(controller, true)
    })
  }
  return { state, review, decide }
}
