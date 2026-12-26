import { DESKTOP_PROFILE_NAME, desktopProfileDirectory } from './desktop-profile-identity.mjs'
import { watch } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { nativeWorkspaceWatch, WorkspaceWatchRegistry } from './folder-watch-native.ts'
import { FolderWatchRules } from './folder-watch-rules.ts'
import { availableWorkspaceDirectory } from './available-workspace-directory.ts'
import { desktopWorkspaceAllowed, routineScope } from './personal-routines.ts'

const NAME = 'watcher_folder_rule'
// Watch the state directory so replacing the rule file keeps the subscription live.
const stateWatch = new WorkspaceWatchRegistry((path, _options, listener) => watch(path, { persistent: false }, listener))

interface FolderWatchApproval {
  request(input: Pick<ToolRunContext, 'agent' | 'callId' | 'signal'> & {
    toolName: string
    reason: string
    displayReason: Record<string, string>
  }): Promise<string>
}

export function registerFolderWatcher(ctx: Context): () => void {
  const profile = process.env.DSH_PROFILE ?? DESKTOP_PROFILE_NAME
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(profile)) return () => {}
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const rules = new FolderWatchRules(
    join(desktopProfileDirectory(home, profile), 'state', 'task-board', 'folder-watch.json'),
    async (owner, workspaceId) => {
      if (!desktopWorkspaceAllowed(ctx, owner, workspaceId)) return undefined
      const workspace = ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
      return availableWorkspaceDirectory(ctx.workspaceRegistry, workspace)
    },
    {
      subscribe: (root, change, fault) => nativeWorkspaceWatch.subscribe(root, change, fault),
      subscribeState: stateWatch.subscribe.bind(stateWatch),
      onError: () => ctx.logger?.warn?.('dsh-desktop-compat: folder watch state is unavailable'),
      onChange: event => {
        ctx.workflowTriggerCoordinator?.dispatchEvent({
          kind: 'folder-change',
          path: event.path,
          detail: `${event.source} -> ${event.archive}`,
        })
      },
    },
  )
  const disposeApproval = ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== NAME) return next()
    if (!routineScope(ctx, exec)) return { kind: 'deny', reason: 'Folder rules require an authorized Desktop owner session.' }
    const args = exec.arguments as { action?: unknown } | null
    if (args?.action !== 'remove') return next()
    const en = 'Remove this folder watch rule?'
    const zh = '要删除这条文件夹守望规则吗？'
    return { kind: 'ask', reason: en, displayReason: { en, zh, 'zh-CN': zh } }
  }, { prepend: true })
  const disposeTool = ctx.tools.register(defineTool({
    name: NAME,
    description: 'List, create, or remove local folder archive rules. Create moves new, stable, non-hidden regular files from one existing subdirectory of the current registered workspace into another on the same volume. Creation and removal need approval. Runs locally while Desktop background automation is active. It never overwrites existing files.',
    parameters: {
      action: { type: 'string', enum: ['list', 'create', 'remove'] as const, required: true },
      source: { type: 'string', description: 'Existing source subdirectory relative to this session workspace. Required for create.' },
      archive: { type: 'string', description: 'Existing archive subdirectory relative to this session workspace. Required for create.' },
      id: { type: 'string', description: 'Rule ID returned by list. Required for remove.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          rules: { type: 'array', items: {
            type: 'object', additionalProperties: false, properties: {
              id: { type: 'string', required: true },
              workspaceId: { type: 'string', required: true },
              source: { type: 'string', required: true },
              archive: { type: 'string', required: true },
              problem: { type: 'string' },
            },
          } },
          removed: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const scope = routineScope(ctx, exec)
      if (!scope || !exec.agent) throw new Error('The authorized Desktop session is no longer available.')
      if (args.action === 'list') return { rules: await rules.list(scope.principalId) }
      if (args.action === 'remove') {
        if (!args.id || args.id.length > 128) throw new Error('A folder watch rule ID is required.')
        return { removed: await rules.remove(scope.principalId, args.id, exec.signal) }
      }
      const sessionId = exec.agent.session.id
      const workspace = ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(sessionId))
      if (!workspace || !args.source || !args.archive) throw new Error('Choose two existing directories in the current registered workspace.')
      const approval = ctx.get('approval' as never, false) as FolderWatchApproval | undefined
      if (!approval) throw new Error('Approval is unavailable for this Desktop session.')
      const rule = await rules.create(scope.principalId, String(workspace.id), args.source, args.archive, exec.signal, async folders => {
        const en = 'Archive new files from ' + folders.source + ' into ' + folders.archive + '? Existing files stay in place. Existing archive names are preserved.'
        const zh = '要将“' + folders.source + '”中的新文件自动归档到“' + folders.archive + '”吗？原有文件继续留在原处，同名归档文件会原样保留。'
        const result = await approval.request({ agent: exec.agent, callId: exec.callId, signal: exec.signal, toolName: NAME, reason: en, displayReason: { en, zh, 'zh-CN': zh } })
        return result === 'allowed-once' && routineScope(ctx, exec)?.principalId === scope.principalId
      })
      return { rules: [rule] }
    },
  }))
  rules.start()
  return () => { rules.stop(); disposeTool(); disposeApproval() }
}
