import { workspaceDirectory } from './workspace-directory.ts'
import { availableWorkspaceDirectory } from './available-workspace-directory.ts'
import { DESKTOP_PROFILE_NAME } from './desktop-profile-identity.mjs'
import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'

type Scope = { principalId: string; source: string }
interface DesktopUserScope {
  availabilityState(): string
  localPrincipal(): { id: string }
  currentScope(): Scope | undefined
  desktopScope(): Scope | undefined
  canAccess(scope: Scope, resource: { kind: 'session'; sessionId: string } | { kind: 'workspace'; workspaceId: string }): { allowed: boolean }
}
interface PersonalRoutineService {
  create(owner: string, args: { title: string; prompt: string; time: string; timezone?: string }, signal: AbortSignal): Promise<{
    taskId: string
    nextRunAt: number
    timezone: string
  }>
}

function getService<T>(ctx: Context, name: string): T | undefined {
  return ctx.get(name as never, false) as T | undefined
}

export function routineScope(ctx: Context, exec: Pick<ToolExecution, 'agent'>): Scope | undefined {
  const authority = getService<DesktopUserScope>(ctx, 'userScope')
  if (authority?.availabilityState() !== 'ready' || !exec.agent) return undefined
  const scope = authority.currentScope() ?? authority.desktopScope()
  if (!scope || scope.source !== 'desktop' || scope.principalId !== authority.localPrincipal().id) return undefined
  return authority.canAccess(scope, { kind: 'session', sessionId: String(exec.agent.session.id) }).allowed ? scope : undefined
}

export function desktopWorkspaceAllowed(ctx: Context, owner: string, workspaceId: string): boolean {
  const authority = getService<DesktopUserScope>(ctx, 'userScope')
  if (authority?.availabilityState() !== 'ready' || authority.localPrincipal().id !== owner) return false
  const scope = authority.desktopScope()
  return scope !== undefined && scope.principalId === owner
    && authority.canAccess(scope, { kind: 'workspace', workspaceId }).allowed
}

export function createPersonalRoutineWorkspaceResolver(ctx: Context): (owner: string) => Promise<{ id: string; path: string } | undefined> {
  return async owner => {
    const authority = getService<DesktopUserScope>(ctx, 'userScope')
    if (authority?.availabilityState() !== 'ready' || authority.localPrincipal().id !== owner) return undefined
    const profile = process.env.DSH_PROFILE ?? DESKTOP_PROFILE_NAME
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(profile)) return undefined
    const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
    const key = createHash('sha256').update(profile).update('\u0000').update(owner).digest('hex')
    const base = join(home, 'personal-routines')
    const folder = join(base, key)
    await mkdir(base, { recursive: true, mode: 0o700 })
    if (!(await lstat(base)).isDirectory()) return undefined
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const [homePath, folderPath, stat] = await Promise.all([realpath(home), realpath(folder), lstat(folder)])
    if (!stat.isDirectory() || relative(homePath, folderPath) !== join('personal-routines', key)) return undefined
    const existing = ctx.workspaceRegistry.list().find(workspace => {
      const path = workspaceDirectory(ctx.workspaceRegistry, workspace)
      return path !== undefined && relative(path, folderPath) === ''
    })
    const workspace = existing ?? await ctx.workspaceRegistry.create(folderPath, 'Personal routines')
    const path = await availableWorkspaceDirectory(ctx.workspaceRegistry, workspace)
    return path && relative(path, folderPath) === '' ? { id: String(workspace.id), path } : undefined
  }
}

export function preparePersonalRoutinePrompt(ctx: Context, selection: { provider: string; model: string }, prompt: string): string | undefined {
  const dlp = getService<{ prepare(route: typeof selection, texts: readonly string[], options: { unattended: boolean }): readonly string[] | undefined }>(ctx, 'outboundPromptDlp')
  return dlp === undefined ? prompt : dlp.prepare(selection, [prompt], { unattended: true })?.[0]
}

export function registerPersonalRoutineTool(ctx: Context): () => void {
  if (!getService<PersonalRoutineService>(ctx, 'taskBoardPersonalRoutines')) return () => {}
  const name = 'schedule_personal_routine'
  const disposeApproval = ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== name) return next()
    if (!routineScope(ctx, exec)) return { kind: 'deny', reason: 'Personal routines require an authorized Desktop owner session.' }
    const en = 'Create a daily background routine in this Desktop profile? Each run uses the configured model. Review the prompt and local time before approving.'
    const zh = '要在当前桌面配置中创建每日后台例行任务吗？每次执行会使用已配置的模型。确认前请核对提示词和当地时间。'
    return { kind: 'ask', reason: en, displayReason: { en, zh, 'zh-CN': zh } }
  }, { prepend: true })
  const disposeTool = ctx.tools.register(defineTool({
    name,
    description: 'Create a daily personal text-generation routine after one-time user approval. Requires desktop background automation. It uses no project or external actions, and the result appears as a transcript under Personal routines and in Task Board. Ask the user for a time or prompt if missing.',
    parameters: {
      title: { type: 'string', required: true },
      prompt: { type: 'string', required: true },
      time: { type: 'string', required: true, description: '24-hour local time in HH:MM format.' },
      timezone: { type: 'string', description: 'IANA zone such as Asia/Shanghai. Default to the device zone.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', required: true },
          nextRunAt: { type: 'number', required: true },
          timezone: { type: 'string', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const scope = routineScope(ctx, exec)
      const service = getService<PersonalRoutineService>(ctx, 'taskBoardPersonalRoutines')
      if (!scope || !service) throw new Error('The personal routine owner or Desktop scheduler is no longer available.')
      if (args.title.length > 128 || args.prompt.length > 4000 || (args.timezone?.length ?? 0) > 128
        || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/u.test(args.time)) {
        throw new Error('Invalid routine title, prompt, timezone, or local time.')
      }
      return service.create(scope.principalId, args, exec.signal)
    },
  }))
  return () => { disposeTool(); disposeApproval() }
}
