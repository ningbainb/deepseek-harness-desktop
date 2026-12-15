import { installNingbaiuse } from '../../packages/dsh-desktop-compat/src/ningbaiuse-tool.ts'

/** Only supply the Host registration and already accepted native tool result. */
export function modelView(nativeTools, { goal, install = installNingbaiuse } = {}) {
  const tools = new Map(nativeTools.map(tool => [tool.name, tool]))
  const hooks = new Map()
  const guards = []
  const activation = new Map()
  const registries = new Set()
  const session = { id: 'local-ui-fixture' }
  const agent = { session }
  const admission = { agent, signal: new AbortController().signal }
  const getAll = owner => owner === agent ? [
    ...[...tools.values()].filter(tool => activation.get(tool.name)?.(admission) ?? true),
    ...[...registries].flatMap(registry => registry.getAll(owner)),
  ] : []
  install({
    get: name => name === 'agents' ? { list: () => [agent] } : undefined,
    tools: {
      include(registry) { registries.add(registry); return () => registries.delete(registry) },
      get: (name, owner) => getAll(owner).find(tool => tool.name === name),
      getAll,
      // Previous installers supplied to --compare use the pre-RC registry contract.
      register(tool, options) { tools.set(tool.name, tool); activation.set(tool.name, options?.when) },
      definitions: () => [...tools.values()],
      guard: fn => { guards.push(fn); return () => guards.splice(guards.indexOf(fn), 1) },
    },
    on: (event, hook) => hooks.set(event, hook),
  })
  const visibleTools = () => getAll(agent).map(tool => tool.name)
  const message = { source: { kind: 'user' }, content: [{ type: 'text', text: goal ?? '' }] }
  if (goal) hooks.get('agent/inbox/claimed')?.({ agent, message, turn: 1 })
  const initialTools = visibleTools()
  if (goal) hooks.get('session/event')?.(session, { type: 'user/message', seq: 1, turn: 1, data: message })
  const helper = tools.get('ningbaiuse') ?? [...registries].flatMap(registry => registry.getAll()).find(tool => tool.name === 'ningbaiuse')
  function invocationFor(name, args) {
    return { name, token: {}, agent, arguments: args, signal: admission.signal }
  }
  async function render(native, payload, nativeArgs, options) {
    const invocation = invocationFor(native.name, nativeArgs)
    const hint = options && await helper.execute(options, { ...invocation, name: 'ningbaiuse' })
    await hooks.get('tools/execute')(invocation, async () => {})
    const result = { content: payload.content, value: payload, isError: false }
    const decision = await hooks.get('tools/post-execute')(invocation, result, async () => ({ kind: 'accept' }))
    hooks.get('tools/result')(invocation, result)
    const content = decision.content ?? result.content
    if (content.length !== 1 || content[0].type !== 'text') throw Error('Expected a tree-only observation')
    return { hint, text: content[0].text }
  }
  async function act(name, args, nativeDispatch) {
    const invocation = invocationFor(name, args)
    for (const guard of guards) {
      const denied = guard(invocation)
      if (denied) {
        hooks.get('tools/result')?.(invocation, { isError: true })
        return { dispatched: false, reason: typeof denied === 'string' ? denied : denied.reason }
      }
    }
    let dispatched = false
    try {
      const result = await hooks.get('tools/execute')(invocation, async () => {
        dispatched = true
        return nativeDispatch()
      })
      hooks.get('tools/result')?.(invocation, result ?? { isError: false })
      return { dispatched, result }
    } catch (error) {
      hooks.get('tools/result')?.(invocation, { isError: true })
      throw error
    }
  }
  return { helper, render, act, initialTools, visibleTools }
}
