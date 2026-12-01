import { describe, expect, it } from 'vitest'
import { currentSessionId } from '../src/client/current-session.ts'
import { currentMainSessionId } from '../src/client/session-selection.ts'

describe('AionUI main Session selection', () => {
  it('follows the official mainView owner, not catalog order or background retention', () => {
    const list = { byId: {
      background: { id: 'background', retainedBy: { plugin: 1 } },
      selected: { id: 'selected', retainedBy: { mainView: 1 } },
    } }
    expect(currentMainSessionId(list as never)).toBe('selected')
  })

  it('does not attach panels to an unselected Session', () => {
    expect(currentMainSessionId({ byId: {
      background: { id: 'background', retainedBy: { plugin: 1 } },
    } } as never)).toBeUndefined()
  })

  it('prefers a positive mainView retention count over the legacy current session', () => {
    const snapshot = { current: 'legacy', byId: {
      missing: { id: 'missing' },
      released: { id: 'released', retainedBy: { mainView: 0 } },
      selected: { id: 'selected', retainedBy: { mainView: 2 } },
    } }
    expect(currentSessionId(snapshot as never)).toBe('selected')
  })

  it('falls back to the legacy current session when no main view retains a session', () => {
    const snapshot = { current: 'legacy', byId: {
      background: { id: 'background', retainedBy: { plugin: 1 } },
    } }
    expect(currentSessionId(snapshot as never)).toBe('legacy')
    expect(currentSessionId({ current: 'legacy' } as never)).toBe('legacy')
    expect(currentSessionId({ byId: {} } as never)).toBeUndefined()
  })
})
