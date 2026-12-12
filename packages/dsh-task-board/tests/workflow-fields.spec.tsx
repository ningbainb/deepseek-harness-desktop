// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import {
  buildWorkflowFromDraft, validateWorkflowDraft, workflowDraftFromDefinition,
  WorkflowRuleFields, type WorkflowDraftState,
} from '../src/client/board/WorkflowFields.tsx'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('reports the first visible problem and never builds a rule with omitted or coerced values', () => {
  const draft = workflowDraftFromDefinition()
  const invalid = (change: Partial<WorkflowDraftState>, field: keyof WorkflowDraftState) => {
    const edited = { ...draft, ...change }
    expect(validateWorkflowDraft(edited)?.field).toBe(field)
    expect(buildWorkflowFromDraft(edited)).toBeUndefined()
  }
  invalid({ triggerKind: 'cron', cron: '0 9 31 2 *' }, 'cron')
  invalid({ triggerKind: 'folder-change', folderPath: '  ', maxRequests: '0' }, 'folderPath')
  for (const webUrl of ['http://example.com', 'https://', 'https://example.com/?token=private']) {
    invalid({ triggerKind: 'web-change', webUrl }, 'webUrl')
  }
  invalid({ triggerKind: 'web-change', webUrl: 'https://example.com', intervalMinutes: '14' }, 'intervalMinutes')
  invalid({ maxRequests: '2.5' }, 'maxRequests')
  invalid({ maxRetries: '6' }, 'maxRetries')
  for (const maxCostUsd of ['0', '0.00001', '1001', '0.12abc']) invalid({ maxCostUsd }, 'maxCostUsd')
})

it('keeps compiled limits and recovery settings when editing another field', () => {
  const original = {
    trigger: { kind: 'cron', cron: '0 9 * * 1-5' },
    budget: { maxRequests: 500, maxCostUsd: 0.0001, maxTokens: 64000 },
    approval: { mode: 'before-run' },
    recovery: { maxRetries: 0, backoffSeconds: 180, onFailure: 'fallback-prompt', fallbackPrompt: 'Manual checklist' },
  } as const
  const edited = { ...workflowDraftFromDefinition(original), cron: '0 14 * * 1-5', webUrl: 'unused' }
  expect(buildWorkflowFromDraft(edited)).toMatchObject({ ...original, trigger: { kind: 'cron', cron: edited.cron } })
})

it('focuses and describes the rejected input while leaving the optional amount editable', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const draft = { ...workflowDraftFromDefinition(), maxCostUsd: '0.5e' }
  const error = validateWorkflowDraft(draft)
  try {
    await act(async () => root.render(<WorkflowRuleFields draft={draft} onChange={() => {}} error={error} />))
    const input = host.querySelector<HTMLInputElement>('[aria-invalid="true"]')!
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('0.5e')
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe(error?.message)
  } finally { await act(async () => root.unmount()); host.remove() }
})
