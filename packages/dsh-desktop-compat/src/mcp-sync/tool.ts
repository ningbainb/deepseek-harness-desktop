import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { includeConversationTools } from '../conversation-tool-registry.ts'
import { approveOnce, localConversationOwner, requireLocalOwner } from './authorization.ts'
import { CLI_TARGETS, McpSyncError } from './formats.ts'
import { McpSync } from './transaction.ts'

const TOOL = 'desktop_mcp_sync'
const actions = ['preview', 'apply', 'recovery', 'rollback'] as const
const labels = { 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }
const cli = { type: 'string', enum: CLI_TARGETS } as const
const messages: Readonly<Record<string, string>> = {
  'ambiguous-config': 'Both OpenCode JSON and JSONC configuration files exist. Select a single active file in OpenCode before retrying.',
  'apply-failed': 'MCP synchronization stopped and the earlier file changes were rolled back.',
  'config-changed': 'A configuration file changed while the plan was open. Review a new preview.',
  'entry-conflict': 'A destination already contains a different server with that name. Review it in the destination CLI first.',
  'entry-not-portable': 'The selected server is missing or its entry is outside the supported public HTTPS format.',
  'invalid-selection': 'Select a source, server name, and one or two different CLI destinations.',
  'journal-unavailable': 'The MCP synchronization journal is unavailable.',
  'plan-expired': 'The plan is no longer active. Request a new preview.',
  'recovery-required': 'MCP synchronization needs recovery. Check the recovery status before retrying.',
  'transaction-busy': 'Another MCP configuration transaction is running.',
  'unsafe-path': 'A configuration path is outside the supported local profile location or is unsafe.',
  'unsupported-config': 'A configuration file uses an unsupported or invalid format.',
}

export function createDesktopMcpSyncTool(ctx: Context, sync: McpSync) {
  return defineTool({
    name: TOOL,
    description: 'Only when requested, transfer one named public HTTPS MCP server between Claude Code, Codex and OpenCode user configurations. Ask the user for any missing source, name or destinations. Preview shows which CLI configurations would change. Apply and rollback require one-time approval. Servers with tokens, headers, environment variables, credentials or local commands are ineligible. Use recovery to find an interrupted transaction and rollback with its ID.',
    parameters: {
      action: { type: 'string', enum: actions, required: true },
      source: cli,
      name: { type: 'string', description: 'Exact server name from the source CLI.' },
      targets: { type: 'array', items: cli, description: 'One or two distinct destinations.' },
      transactionId: { type: 'string', description: 'Identifier returned by apply or recovery.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        status: { type: 'string', enum: ['preview', 'applied', 'unchanged', 'recovery-required', 'ready', 'rolled-back'], required: true },
        source: cli,
        targets: { type: 'array', items: cli },
        changed: { type: 'integer' },
        transactionId: { type: 'string' },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    presentCall: ({ action }) => ({
      card: 'generic',
      title: action === 'rollback' ? 'Restore MCP configurations'
        : action === 'apply' ? 'Synchronize MCP configurations' : 'Review MCP configuration changes',
    }),
    async execute(input, exec) {
      const authorize = () => { requireLocalOwner(ctx, exec) }
      authorize()
      if (Object.keys(input).some(key => !['action', 'source', 'name', 'targets', 'transactionId'].includes(key))) {
        throw new Error(messages['invalid-selection'])
      }
      try {
        if (input.action === 'recovery') {
          const transactionId = await sync.pendingTransaction()
          authorize()
          return transactionId === undefined ? { status: 'ready' as const } : { status: 'recovery-required' as const, transactionId }
        }
        if (input.action === 'rollback') {
          if (!input.transactionId) throw new McpSyncError('journal-unavailable')
          const plan = await sync.prepareRollback(input.transactionId)
          const files = plan.files.map(({ target, path }) => labels[target] + '   ' + path).join('\n')
          await approveOnce(ctx, exec, TOOL,
            'Restore the previous MCP configuration in these files? The restore requires each file to match its journal.\n' + files,
            '要恢复以下文件中的旧 MCP 配置吗？每个文件须与事务记录一致。\n' + files)
          const result = await sync.rollback(plan, authorize)
          return { status: 'rolled-back' as const, changed: result.restored }
        }
        if ((input.action !== 'preview' && input.action !== 'apply') || !input.source || !input.name || !input.targets) {
          throw new McpSyncError('invalid-selection')
        }
        const plan = await sync.prepare(input.source, input.name, input.targets)
        authorize()
        const { source, name, url, files } = plan.preview
        const targets = files.map(file => file.target)
        if (input.action === 'preview') return { status: 'preview' as const, source, targets }
        if (files.length) {
          const details = [labels[source] + '   ' + name, url, ...files.map(({ target, path }) => labels[target] + '   ' + path)].join('\n')
          await approveOnce(ctx, exec, TOOL,
            'Copy this public MCP endpoint to the following user configuration files?\n' + details,
            '要将以下公开 MCP 端点复制到这些用户配置文件吗？\n' + details)
        }
        const result = await sync.apply(plan, authorize)
        return {
          status: result.changed === 0 ? 'unchanged' as const : 'applied' as const,
          source, targets, changed: result.changed, ...(result.transactionId ? { transactionId: result.transactionId } : {}),
        }
      } catch (error) {
        if (error instanceof McpSyncError) throw new Error(messages[error.code] ?? 'MCP configuration is unavailable.')
        if (error instanceof Error && error.message === 'The change was not approved.') throw error
        exec.signal.throwIfAborted()
        throw new Error('MCP configuration is unavailable or the current conversation is no longer authorized.')
      }
    },
  })
}

export function registerDesktopMcpSyncTool(ctx: Context): () => void {
  const sync = McpSync.desktop()
  return includeConversationTools(ctx, [createDesktopMcpSyncTool(ctx, sync)], agent => Boolean(localConversationOwner(ctx, agent)))
}
