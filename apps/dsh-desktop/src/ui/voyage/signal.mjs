import { runtimeActivityPhase } from '../startup-progress.mjs'

// The sky responds only to Desktop events. In particular, a progress estimate,
// an arbitrary line of stdout and a click can never open the workbench.
export const route = ['shell', 'runtime', 'workspace', 'plugins', 'workbench', 'session', 'ready']
const runtime = new Map([
  ['entry','runtime'], ['environment','runtime'], ['profile','workspace'],
  ['patches','plugins'], ['legacy-settings','plugins'], ['boot','workbench'],
  ['transport','workbench'], ['settings-commit','session'], ['sdk-startup','session'],
  ['hmr-settled','session'],
])
const categories = new Map([
  ['workspace','workspace'], ['plugin','plugins'], ['plugins','plugins'],
  ['skin','plugins'], ['qqbot','plugins'], ['session','session'],
])
const phases = new Map([
  ['runtime-resolve','runtime'], ['runtime-spawn','runtime'], ['runtime-ready','runtime'],
  ['plugin-recovery','recovery'], ['repair','recovery'], ['failed','recovery'],
])
const direct = new Map([
  ['preparing','shell'], ['starting-full','shell'], ['retrying-full','recovery'],
  ['repairing','recovery'], ['verifying','recovery'], ['installation-repair-required','recovery'],
  ['system-startup-failed','recovery'], ['ready-builtins','ready'], ['ready-full','ready'],
])

export function nextSignal(current, { state, phase, directState, activity }) {
  if (directState) return direct.get(directState) ?? current
  if (state==='ready') return 'ready'
  if (state==='crashed') return 'recovery'
  if (state==='stopped' || state==='stopping') return 'shell'
  if (activity && (current==='ready' || current==='recovery')) return current
  if (state==='starting' || state==='restarting') {
    if (current==='ready' || current==='recovery') current='shell'
  }
  const next = activity
    ? runtime.get(runtimeActivityPhase(activity)) ?? categories.get(activity.category)
    : phases.get(phase)
  if (next==='recovery') return next
  return route.indexOf(next)>route.indexOf(current) ? next : current
}
