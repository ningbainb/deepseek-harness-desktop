import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Client, Tool } from '@modelcontextprotocol/client'
import { TENCENT_DOCS_ENDPOINT, TENCENT_DOCS_SERVER } from './conversation-connector.ts'

type ReadAuthorization = (revision: string) => Promise<string | undefined>
type StillOwned = (agent: Agent) => boolean
const timeout = 15_000
const maxTools = 48
const maxResultBytes = 512 * 1024

export async function withTencentDocsClient<T>(
  authorization: string, signal: AbortSignal, run: (client: Client, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')
  const endpoint = new URL(TENCENT_DOCS_ENDPOINT)
  const client = new Client({ name: 'dsh-desktop-conversation', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { Authorization: authorization } },
    onInsufficientScope: 'throw',
    fetch(input, options) {
      const target = input instanceof Request ? input.url : String(input)
      if (target !== endpoint.href) throw new Error('Unexpected Tencent Docs endpoint.')
      const budget = AbortSignal.timeout(options?.method === 'DELETE' ? 2000 : timeout)
      const fetchSignal = options?.signal ? AbortSignal.any([budget, options.signal]) : budget
      return fetch(input, { ...options, signal: fetchSignal, redirect: 'error' })
    },
  })
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  try {
    lifetime.throwIfAborted()
    await client.connect(transport, { signal: lifetime, timeout })
    return await run(client, lifetime)
  } catch {
    signal.throwIfAborted()
    throw new Error('Tencent Docs did not complete the authorized request.')
  } finally {
    try { await transport.terminateSession() } catch { /* Server may not keep session IDs. */ }
    await client.close().catch(() => {})
  }
}

function privateResult(result: unknown, authorization: string): unknown {
  const encoded = JSON.stringify(result)
  if (!encoded || Buffer.byteLength(encoded) > maxResultBytes) throw new Error('Tencent Docs response is too large.')
  const token = JSON.stringify(authorization.slice('Bearer '.length)).slice(1, -1)
  return JSON.parse(encoded.replaceAll(token, '[redacted]'))
}

function publicName(tool: Tool): string | undefined {
  const name = 'mcp__' + TENCENT_DOCS_SERVER + '__' + tool.name
  return /^[A-Za-z0-9_-]{1,64}$/u.test(name) && tool.name !== 'load_tools'
    && tool.execution?.taskSupport !== 'required' ? name : undefined
}

export async function tencentDocsDefinitions(
  ctx: Context, agent: Agent, revision: string, signal: AbortSignal,
  authorizationFor: ReadAuthorization, stillOwned: StillOwned, withClient = withTencentDocsClient,
): Promise<ToolDefinition[]> {
  const authorization = await authorizationFor(revision)
  signal.throwIfAborted()
  if (!authorization || !stillOwned(agent)) throw new Error('Tencent Docs authorization changed.')
  const offered = await withClient(authorization, signal, async (client, lifetime) => {
    const { tools } = await client.listTools(undefined, { signal: lifetime, timeout })
    if (tools.length > maxTools) throw new Error('Tencent Docs offers too many tools.')
    return tools
  })
  const { createMcpToolDefinition } = await import('@deepseek-ai/dsh-mcp-client')
  const definitions: ToolDefinition[] = []
  const names = new Set<string>()
  for (const tool of offered) {
    const name = publicName(tool)
    if (!name) continue
    if (names.has(name)) throw new Error('Tencent Docs returned a duplicate tool.')
    names.add(name)
    definitions.push(createMcpToolDefinition(ctx, {
      name, rawName: tool.name, description: tool.description?.slice(0, 600) ?? '',
      inputSchema: tool.inputSchema, outputSchema: tool.outputSchema,
      async call(args, exec) {
        exec.signal.throwIfAborted()
        if (exec.agent !== agent || !stillOwned(agent)) throw new Error('Tencent Docs requires its approved conversation.')
        const credential = await authorizationFor(revision)
        if (!credential || !stillOwned(agent)) throw new Error('Tencent Docs authorization changed.')
        return withClient(credential, exec.signal, async (client, lifetime) => {
          const result = await client.callTool({ name: tool.name, arguments: args }, { signal: lifetime, timeout })
          return privateResult(result, credential)
        })
      },
    }))
  }
  if (definitions.length === 0) throw new Error('Tencent Docs offered no supported tools.')
  return definitions
}
