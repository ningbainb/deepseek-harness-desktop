import { installNingbaiuse } from '../../packages/dsh-desktop-compat/src/ningbaiuse-tool.ts'

/** Only supply the Host registration and already accepted native tool result. */
export function modelView(nativeTools) {
  const tools = new Map(nativeTools.map(tool => [tool.name, tool]))
  const hooks = new Map()
  installNingbaiuse({
    tools: { register: tool => tools.set(tool.name, tool), definitions: () => [...tools.values()] },
    on: (event, hook) => hooks.set(event, hook),
  })
  const helper = tools.get('ningbaiuse')
  async function render(native, payload, nativeArgs, options) {
    const agent = {}
    const invocation = { name: native.name, token: {}, agent, args: nativeArgs, signal: AbortSignal.timeout(5000) }
    const hint = options && await helper.execute(options, { ...invocation, name: 'ningbaiuse' })
    await hooks.get('tools/execute')(invocation, async () => {})
    const result = { content: payload.content, value: payload, isError: false }
    const decision = await hooks.get('tools/post-execute')(invocation, result, async () => ({ kind: 'accept' }))
    hooks.get('tools/result')(invocation, result)
    const content = decision.content ?? result.content
    if (content.length !== 1 || content[0].type !== 'text') throw Error('Expected a tree-only observation')
    return { hint, text: content[0].text }
  }
  return { helper, render }
}
