import type { SessionOverrideConfig } from './config.ts'

export interface ConsultationRecord {
  id: string
  timestamp: number
  purpose: 'architecture' | 'plan' | 'debug' | 'review'
  question: string
  summary: string
  tokens: {
    inputTokens: number
    outputTokens: number
  }
  durationMs: number
}

export interface SessionValueModeMetrics {
  executorCalls: number
  expertCalls: number
  executorTokens: {
    inputTokens: number
    outputTokens: number
  }
  expertTokens: {
    inputTokens: number
    outputTokens: number
  }
  manualExpertArmed: boolean
  currentDepth: number
  turnExpertCount: Map<number, number>
  consecutiveFailures: number
  override?: SessionOverrideConfig
  consultations: ConsultationRecord[]
}

const MAX_TRACKED_SESSIONS = 4096
const MAX_TRACKED_TURNS = 64

class ValueModeStateManager {
  private sessions = new Map<string, SessionValueModeMetrics>()
  private globalExecutorCalls = 0
  private globalExpertCalls = 0

  private getSessionState(sessionId: string): SessionValueModeMetrics {
    let state = this.sessions.get(sessionId)
    if (!state) {
      state = {
        executorCalls: 0,
        expertCalls: 0,
        executorTokens: { inputTokens: 0, outputTokens: 0 },
        expertTokens: { inputTokens: 0, outputTokens: 0 },
        manualExpertArmed: false,
        currentDepth: 0,
        turnExpertCount: new Map(),
        consecutiveFailures: 0,
        consultations: [],
      }
    }
    // Touch successful reads as well as writes. Disposal still releases a
    // session immediately, while the LRU protects long-lived Hosts.
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, state)
    if (this.sessions.size > MAX_TRACKED_SESSIONS) {
      const oldest = this.sessions.keys().next()
      if (!oldest.done) this.sessions.delete(oldest.value)
    }
    return state
  }

  recordExecutorCall(sessionId?: string, usage?: { inputTokens?: number; outputTokens?: number }): void {
    this.globalExecutorCalls++
    if (sessionId) {
      const state = this.getSessionState(sessionId)
      state.executorCalls++
      if (usage) {
        state.executorTokens.inputTokens += usage.inputTokens ?? 0
        state.executorTokens.outputTokens += usage.outputTokens ?? 0
      }
    }
  }

  /** Record a delegated child-agent call while retaining the legacy field name. */
  recordSubagentCall(sessionId?: string, usage?: { inputTokens?: number; outputTokens?: number }): void {
    this.recordExecutorCall(sessionId, usage)
  }

  discardUndispatchedSubagentCall(sessionId: string): void {
    this.discardUndispatchedCall(sessionId, 'subagent')
  }

  discardUndispatchedCall(sessionId: string, role: 'main' | 'subagent'): void {
    const state = this.sessions.get(sessionId)
    if (!state) return
    if (role === 'subagent' && state.executorCalls > 0) {
      state.executorCalls--
      this.globalExecutorCalls--
    } else if (role === 'main' && state.expertCalls > 0) {
      state.expertCalls--
      this.globalExpertCalls--
    }
  }

  recordExpertCall(
    sessionId?: string,
    turn?: number,
    usage?: { inputTokens?: number; outputTokens?: number },
  ): void {
    this.globalExpertCalls++
    if (sessionId) {
      const state = this.getSessionState(sessionId)
      state.expertCalls++
      if (usage) {
        state.expertTokens.inputTokens += usage.inputTokens ?? 0
        state.expertTokens.outputTokens += usage.outputTokens ?? 0
      }
      if (turn !== undefined) this.incrementTurnExpertCalls(state, turn)
      // Consume the armed manual flag once an expert call is recorded
      state.manualExpertArmed = false
    }
  }

  /** Record a top-level expert-controller call while retaining model metrics compatibility. */
  recordControllerCall(sessionId?: string, usage?: { inputTokens?: number; outputTokens?: number }): void {
    this.recordExpertCall(sessionId, undefined, usage)
  }

  recordRouteUsage(sessionId: string, role: 'main' | 'subagent', usage: { inputTokens: number; outputTokens: number }): void {
    const { inputTokens, outputTokens } = usage
    if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0) return
    const state = this.getSessionState(sessionId)
    const total = role === 'subagent' ? state.executorTokens : state.expertTokens
    total.inputTokens += inputTokens
    total.outputTokens += outputTokens
  }

  releaseSession(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  recordConsultation(sessionId: string, record: Omit<ConsultationRecord, 'id' | 'timestamp'>): void {
    const state = this.getSessionState(sessionId)
    const entry: ConsultationRecord = {
      ...record,
      id: `consult-${Date.now()}-${state.consultations.length + 1}`,
      timestamp: Date.now(),
    }
    state.consultations.unshift(entry)
    if (state.consultations.length > 20) {
      state.consultations.length = 20
    }
  }

  getConsultationHistory(sessionId: string): ConsultationRecord[] {
    return this.getSessionState(sessionId).consultations
  }

  recordExecutorFailure(sessionId: string): void {
    const state = this.getSessionState(sessionId)
    state.consecutiveFailures++
  }

  resetExecutorFailure(sessionId: string): void {
    const state = this.getSessionState(sessionId)
    state.consecutiveFailures = 0
  }

  getConsecutiveFailures(sessionId: string): number {
    return this.getSessionState(sessionId).consecutiveFailures
  }

  setSessionOverride(sessionId: string, override?: SessionOverrideConfig): void {
    const state = this.getSessionState(sessionId)
    state.override = override ? { ...override } : undefined
  }

  getSessionOverride(sessionId: string): SessionOverrideConfig | undefined {
    return this.getSessionState(sessionId).override
  }

  clearSessionOverride(sessionId: string): void {
    const state = this.getSessionState(sessionId)
    state.override = undefined
  }

  getTurnExpertCalls(sessionId: string, turn: number): number {
    const state = this.getSessionState(sessionId)
    return state.turnExpertCount.get(turn) ?? 0
  }

  reserveTurnExpertCall(sessionId: string, turn: number, limit: number): boolean {
    const state = this.getSessionState(sessionId)
    if ((state.turnExpertCount.get(turn) ?? 0) >= limit) return false
    this.incrementTurnExpertCalls(state, turn)
    return true
  }

  private incrementTurnExpertCalls(state: SessionValueModeMetrics, turn: number): void {
    const count = state.turnExpertCount.get(turn) ?? 0
    state.turnExpertCount.delete(turn)
    state.turnExpertCount.set(turn, count + 1)
    if (state.turnExpertCount.size > MAX_TRACKED_TURNS) {
      const oldest = state.turnExpertCount.keys().next()
      if (!oldest.done) state.turnExpertCount.delete(oldest.value)
    }
  }

  getDepth(sessionId: string): number {
    return this.getSessionState(sessionId).currentDepth
  }

  enterExpertCall(sessionId: string): void {
    const state = this.getSessionState(sessionId)
    state.currentDepth++
  }

  exitExpertCall(sessionId: string): void {
    const state = this.getSessionState(sessionId)
    state.currentDepth = Math.max(0, state.currentDepth - 1)
  }

  setManualExpertArmed(sessionId: string, armed: boolean): void {
    const state = this.getSessionState(sessionId)
    state.manualExpertArmed = armed
  }

  isManualExpertArmed(sessionId: string): boolean {
    return this.getSessionState(sessionId).manualExpertArmed
  }

  getSessionMetrics(sessionId: string): {
    controllerCalls: number
    subagentCalls: number
    executorCalls: number
    expertCalls: number
    controllerTokens: { inputTokens: number; outputTokens: number }
    subagentTokens: { inputTokens: number; outputTokens: number }
    executorTokens: { inputTokens: number; outputTokens: number }
    expertTokens: { inputTokens: number; outputTokens: number }
    inputTokens: number
    outputTokens: number
    manualExpertArmed: boolean
    consecutiveFailures: number
    consultationsCount: number
    estimatedSavingsPercent: number
  } {
    const state = this.getSessionState(sessionId)
    const totalCalls = state.executorCalls + state.expertCalls
    const estimatedSavingsPercent = totalCalls > 0
      ? Math.min(99, Math.round((state.executorCalls / totalCalls) * 100))
      : 0
    return {
      controllerCalls: state.expertCalls,
      subagentCalls: state.executorCalls,
      executorCalls: state.executorCalls,
      expertCalls: state.expertCalls,
      controllerTokens: { ...state.expertTokens },
      subagentTokens: { ...state.executorTokens },
      executorTokens: { ...state.executorTokens },
      expertTokens: { ...state.expertTokens },
      inputTokens: state.expertTokens.inputTokens + state.executorTokens.inputTokens,
      outputTokens: state.expertTokens.outputTokens + state.executorTokens.outputTokens,
      manualExpertArmed: state.manualExpertArmed,
      consecutiveFailures: state.consecutiveFailures,
      consultationsCount: state.consultations.length,
      estimatedSavingsPercent,
    }
  }

  getGlobalMetrics(): {
    controllerCalls: number
    subagentCalls: number
    executorCalls: number
    expertCalls: number
    activeSessions: number
  } {
    return {
      controllerCalls: this.globalExpertCalls,
      subagentCalls: this.globalExecutorCalls,
      executorCalls: this.globalExecutorCalls,
      expertCalls: this.globalExpertCalls,
      activeSessions: this.sessions.size,
    }
  }

  resetAll(): void {
    this.sessions.clear()
    this.globalExecutorCalls = 0
    this.globalExpertCalls = 0
  }
}

export const valueModeState = new ValueModeStateManager()
