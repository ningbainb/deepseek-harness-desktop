import { execFileSync } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FileOrganizer, type OrganizeScope } from '../src/host/file-organizer.ts'

let home: string
let workspace: string
let profile: string
let scope: OrganizeScope

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-organizer-')))
  workspace = join(home, 'workspace')
  profile = join(home, 'profile')
  await Promise.all([mkdir(workspace), mkdir(profile)])
  scope = { root: workspace, principalId: 'principal-one', workspaceId: 'workspace-one', sessionId: 'session-one' }
})

afterEach(async () => { await rm(home, { recursive: true, force: true }) })

describe('workspace file organization', () => {
  it('accepts relative folder notation and shows canonical paths throughout the move', async () => {
    const organizer = new FileOrganizer(profile)
    const inbox = join(workspace, 'Inbox')
    await mkdir(inbox)
    await writeFile(join(inbox, 'report.pdf'), 'report')
    for (const folder of ['./Inbox/', '.\\Inbox\\', 'Inbox/.']) {
      const plan = await organizer.plan(scope, folder)
      expect(plan.moves).toEqual([{ from: 'Inbox/report.pdf', to: 'Inbox/Documents/report.pdf' }])
      await expect(organizer.apply(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, moved: 1 })
      await expect(organizer.undo(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 1 })
      await expect(readFile(join(inbox, 'report.pdf'), 'utf8')).resolves.toBe('report')
    }
    for (const folder of ['', '/Inbox', '\\\\host\\Inbox', '../Inbox', 'Inbox/../Inbox', 'C:Inbox', '.hidden']) {
      await expect(organizer.plan(scope, folder)).rejects.toThrow(/relative folder path/i)
    }
  })

  it('previews regular files, moves without copying, and undoes after a restart', async () => {
    await Promise.all([
      writeFile(join(workspace, 'paper.pdf'), 'paper'),
      writeFile(join(workspace, 'budget.csv'), 'budget'),
      writeFile(join(workspace, '.hidden.pdf'), 'hidden'),
      writeFile(join(workspace, 'launcher.exe'), 'ignored'),
    ])
    const organizer = new FileOrganizer(profile)
    const plan = await organizer.plan(scope, '.')
    expect(plan.moves).toEqual([
      { from: 'budget.csv', to: 'Spreadsheets/budget.csv' },
      { from: 'paper.pdf', to: 'Documents/paper.pdf' },
    ])
    expect(plan.beforeTree).toBe('.\n├── budget.csv\n└── paper.pdf')
    expect(plan.afterTree).toBe('.\n├── Documents\n│   └── paper.pdf\n└── Spreadsheets\n    └── budget.csv')
    await expect(readFile(join(workspace, 'Documents', 'paper.pdf'))).rejects.toHaveProperty('code', 'ENOENT')
    await expect(organizer.apply(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, moved: 2 })
    await expect(readFile(join(workspace, 'paper.pdf'))).rejects.toHaveProperty('code', 'ENOENT')
    await expect(readFile(join(workspace, 'Documents', 'paper.pdf'), 'utf8')).resolves.toBe('paper')
    const reopened = new FileOrganizer(profile)
    const reopenedScope = { ...scope, sessionId: 'session-two' }
    await expect(reopened.undo(reopenedScope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 2 })
    await expect(reopened.undo(reopenedScope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 0 })
    await expect(readFile(join(workspace, 'budget.csv'), 'utf8')).resolves.toBe('budget')
    await expect(readFile(join(workspace, 'Spreadsheets', 'budget.csv'))).rejects.toHaveProperty('code', 'ENOENT')
  })

  it('does not overwrite a destination created after preview, or touch the rest of the batch', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    await writeFile(join(workspace, 'b.pdf'), 'b')
    const plan = await organizer.plan(scope, '.')
    await mkdir(join(workspace, 'Documents'))
    await writeFile(join(workspace, 'Documents', 'b.pdf'), 'existing')
    await expect(organizer.apply(scope, plan.id!, () => {})).rejects.toThrow(/changed|occupied/i)
    await expect(readFile(join(workspace, 'a.pdf'), 'utf8')).resolves.toBe('a')
    await expect(readFile(join(workspace, 'Documents', 'b.pdf'), 'utf8')).resolves.toBe('existing')
  })

  it('rolls back a batch when write admission is revoked partway through', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    await writeFile(join(workspace, 'b.pdf'), 'b')
    const plan = await organizer.plan(scope, '.')
    let checks = 0
    await expect(organizer.apply(scope, plan.id!, () => {
      if (++checks === 7) throw new Error('Permission revoked')
    })).rejects.toThrow('Permission revoked')
    for (const name of ['a', 'b']) {
      await expect(readFile(join(workspace, `${name}.pdf`), 'utf8')).resolves.toBe(name)
      await expect(readFile(join(workspace, 'Documents', `${name}.pdf`))).rejects.toHaveProperty('code', 'ENOENT')
    }
    await expect(organizer.undo(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 0 })
  })

  it('rejects link traversal and scopes plan and journal identifiers to their owner', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    await symlink(profile, join(workspace, 'alias'), 'junction')
    await expect(organizer.plan(scope, '../profile')).rejects.toThrow(/path/i)
    await expect(organizer.plan(scope, 'alias')).rejects.toThrow(/directory/i)
    await symlink(profile, join(workspace, 'Documents'), 'junction')
    const blocked = await organizer.plan(scope, '.')
    expect(blocked.moves).toEqual([])
    expect(blocked.skipped).toBe(1)
    await rm(join(workspace, 'Documents'))
    const plan = await organizer.plan(scope, '.')
    await expect(organizer.apply({ ...scope, sessionId: 'session-two' }, plan.id!, () => {})).rejects.toThrow(/unavailable/i)
    await organizer.apply(scope, plan.id!, () => {})
    await expect(organizer.undo({ ...scope, principalId: 'other' }, plan.id!, () => {})).rejects.toThrow(/unavailable/i)
  })

  it('recovers an interrupted restore and refuses to replace a later file', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    const plan = await organizer.plan(scope, '.')
    await organizer.apply(scope, plan.id!, () => {})
    await writeFile(join(workspace, 'a.pdf'), 'later')
    await expect(organizer.undo(scope, plan.id!, () => {})).rejects.toThrow(/changed|occupied/i)
    await expect(readFile(join(workspace, 'a.pdf'), 'utf8')).resolves.toBe('later')
    await rm(join(workspace, 'a.pdf'))
    await link(join(workspace, 'Documents', 'a.pdf'), join(workspace, 'a.pdf'))
    await expect(organizer.undo(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 1 })
    await expect(readFile(join(workspace, 'Documents', 'a.pdf'))).rejects.toHaveProperty('code', 'ENOENT')
  })

  it('retries a frozen plan after rolling back an interrupted move', async () => {
    const organizer = new FileOrganizer(profile)
    const original = join(workspace, 'a.pdf')
    const destination = join(workspace, 'Documents', 'a.pdf')
    await writeFile(original, 'a')
    const plan = await organizer.plan(scope, '.')
    await expect(organizer.apply(scope, plan.id!, () => {
      if (existsSync(destination)) throw new Error('Permission revoked')
    })).rejects.toThrow('Permission revoked')
    await writeFile(join(workspace, 'later.pdf'), 'later')
    await expect(organizer.apply(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, moved: 1 })
    await expect(readFile(destination, 'utf8')).resolves.toBe('a')
    await expect(readFile(join(workspace, 'later.pdf'), 'utf8')).resolves.toBe('later')
  })

  it('does not undo a later successful move through an earlier rolled-back journal', async () => {
    const organizer = new FileOrganizer(profile)
    const original = join(workspace, 'a.pdf')
    const organized = join(workspace, 'Documents', 'a.pdf')
    await writeFile(original, 'a')
    const first = await organizer.plan(scope, '.')
    await expect(organizer.apply(scope, first.id!, () => {
      if (existsSync(organized)) throw new Error('Cancelled')
    })).rejects.toThrow('Cancelled')
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
    expect(existsSync(organized)).toBe(false)
    const second = await organizer.plan(scope, '.')
    await organizer.apply(scope, second.id!, () => {})
    const reopened = new FileOrganizer(profile)
    await expect(reopened.pendingUndoMoves(scope, first.id!)).resolves.toEqual([])
    await expect(reopened.undo(scope, first.id!, () => {})).resolves.toEqual({ id: first.id, restored: 0 })
    await expect(readFile(organized, 'utf8')).resolves.toBe('a')
    await expect(reopened.undo(scope, second.id!, () => {})).resolves.toEqual({ id: second.id, restored: 1 })
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
  })

  it('returns a durable recovery journal when a partially applied batch cannot roll back', async () => {
    const organizer = new FileOrganizer(profile)
    const original = join(workspace, 'a.pdf')
    const destination = join(workspace, 'Documents', 'a.pdf')
    await writeFile(original, 'a')
    await writeFile(join(workspace, 'b.pdf'), 'b')
    const plan = await organizer.plan(scope, '.')
    await expect(organizer.apply(scope, plan.id!, () => {
      if (existsSync(destination) && !existsSync(original)) {
        writeFileSync(original, 'later', { flag: 'wx' })
        throw new Error('Permission revoked')
      }
    })).resolves.toEqual({ id: plan.id, moved: 1, recoveryRequired: true })
    const reopened = new FileOrganizer(profile)
    await expect(reopened.undo(scope, plan.id!, () => {})).rejects.toThrow(/occupied/i)
    await expect(readFile(original, 'utf8')).resolves.toBe('later')
    await expect(readFile(destination, 'utf8')).resolves.toBe('a')
    await rm(original)
    await expect(reopened.undo(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 1 })
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
    await expect(readFile(join(workspace, 'b.pdf'), 'utf8')).resolves.toBe('b')
  })

  it('preserves the original when the destination hard link disappears before unlinking', async () => {
    const organizer = new FileOrganizer(profile)
    const original = join(workspace, 'a.pdf')
    const destination = join(workspace, 'Documents', 'a.pdf')
    await writeFile(original, 'a')
    const plan = await organizer.plan(scope, '.')
    await expect(organizer.apply(scope, plan.id!, () => {
      if (existsSync(destination)) unlinkSync(destination)
    })).rejects.toThrow(/changed|unavailable/i)
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
  })

  it('recovers a pre-upgrade journal with both hard links present after interruption', async () => {
    const id = '42000000-0000-4000-8000-000000000001'
    const original = join(workspace, 'a.pdf')
    const destination = join(workspace, 'Documents', 'a.pdf')
    const journalRoot = join(profile, 'move_journal')
    await writeFile(original, 'a')
    const { dev, ino, size, mtimeNs } = await lstat(original, { bigint: true })
    await mkdir(join(workspace, 'Documents'))
    await mkdir(journalRoot)
    await writeFile(join(journalRoot, `${id}.json`), JSON.stringify({
      version: 1, root: workspace, principalId: scope.principalId, workspaceId: scope.workspaceId, folder: '.',
      moves: [{ name: 'a.pdf', revision: `${dev}:${ino}:${size}:${mtimeNs}` }],
    }))
    await link(original, destination)
    const reopened = new FileOrganizer(profile)
    await expect(reopened.undo(scope, id, () => {})).resolves.toEqual({ id, restored: 1 })
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
    await expect(readFile(destination)).rejects.toHaveProperty('code', 'ENOENT')
  })

  it('restores the journal after a process exits between linking and unlinking', async () => {
    const original = join(workspace, 'a.pdf')
    const destination = join(workspace, 'Documents', 'a.pdf')
    await writeFile(original, 'a')
    const script = `
      import { existsSync, writeSync } from 'node:fs'
      const [moduleUrl, profile, scopeJson, destination] = process.argv.slice(1)
      const { FileOrganizer } = await import(moduleUrl)
      const organizer = new FileOrganizer(profile)
      const scope = JSON.parse(scopeJson)
      const plan = await organizer.plan(scope, '.')
      await organizer.apply(scope, plan.id, () => {
        if (existsSync(destination)) {
          writeSync(1, plan.id)
          process.exit(73)
        }
      })
    `
    let id: string | undefined
    try {
      execFileSync(process.execPath, [
        '--experimental-transform-types', '--input-type=module', '--eval', script,
        new URL('../src/host/file-organizer.ts', import.meta.url).href, profile, JSON.stringify(scope), destination,
      ], { encoding: 'utf8', timeout: 5000, stdio: 'pipe' })
    } catch (error) {
      const exit = error as { status?: number; stdout?: string }
      if (exit.status !== 73) throw error
      id = exit.stdout
    }
    expect(id).toMatch(/^[0-9a-f-]{36}$/u)
    expect((await lstat(original)).nlink).toBe(2)
    const reopened = new FileOrganizer(profile)
    await expect(reopened.undo(scope, id!, () => {})).resolves.toEqual({ id, restored: 1 })
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
    await expect(readFile(destination)).rejects.toHaveProperty('code', 'ENOENT')
  })

  it('rejects a replaced registered workspace even when it contains the same source file', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    const plan = await organizer.plan(scope, '.')
    const oldWorkspace = join(home, 'old-workspace')
    await rename(workspace, oldWorkspace)
    await mkdir(workspace)
    await rename(join(oldWorkspace, 'a.pdf'), join(workspace, 'a.pdf'))
    await expect(organizer.apply(scope, plan.id!, () => {})).rejects.toThrow(/workspace|directory/i)
    await expect(readFile(join(workspace, 'a.pdf'), 'utf8')).resolves.toBe('a')
  })

  it('rejects a replaced selected directory when reopening a journal', async () => {
    const organizer = new FileOrganizer(profile)
    const folder = join(workspace, 'files')
    const oldFolder = join(workspace, 'old-files')
    await mkdir(folder)
    await writeFile(join(folder, 'a.pdf'), 'a')
    const plan = await organizer.plan(scope, 'files')
    await organizer.apply(scope, plan.id!, () => {})
    await rename(folder, oldFolder)
    await mkdir(folder)
    await rename(join(oldFolder, 'Documents'), join(folder, 'Documents'))
    const reopened = new FileOrganizer(profile)
    await expect(reopened.undo(scope, plan.id!, () => {})).rejects.toThrow(/directory/i)
    await expect(readFile(join(folder, 'Documents', 'a.pdf'), 'utf8')).resolves.toBe('a')
  })

  it('restores only the approved pending moves', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    await writeFile(join(workspace, 'b.pdf'), 'b')
    const plan = await organizer.plan(scope, '.')
    await organizer.apply(scope, plan.id!, () => {})
    const approved = await organizer.pendingUndoMoves(scope, plan.id!, new AbortController().signal)
    await rename(join(workspace, 'Documents', 'b.pdf'), join(workspace, 'b.pdf'))
    await expect(organizer.undo(scope, plan.id!, () => {}, approved)).rejects.toThrow(/changed/i)
    await expect(readFile(join(workspace, 'Documents', 'a.pdf'), 'utf8')).resolves.toBe('a')
  })

  it.each([false, true])('preserves a manually returned and edited file (category path reused: %s)', async reused => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    await writeFile(join(workspace, 'b.pdf'), 'b')
    const plan = await organizer.plan(scope, '.')
    await organizer.apply(scope, plan.id!, () => {})
    const returned = join(workspace, 'b.pdf')
    await rename(join(workspace, 'Documents', 'b.pdf'), returned)
    await writeFile(returned, 'user edits after moving this file back')
    const categoryPath = join(workspace, 'Documents', 'b.pdf')
    if (reused) await writeFile(categoryPath, 'different document')
    const reopened = new FileOrganizer(profile)
    const remaining = [{ from: 'a.pdf', to: 'Documents/a.pdf' }]
    await expect(reopened.pendingUndoMoves(scope, plan.id!)).resolves.toEqual(remaining)
    await expect(reopened.undo(scope, plan.id!, () => {}, remaining)).resolves.toEqual({ id: plan.id, restored: 1 })
    await expect(readFile(returned, 'utf8')).resolves.toBe('user edits after moving this file back')
    if (reused) await expect(readFile(categoryPath, 'utf8')).resolves.toBe('different document')
    await expect(readFile(join(workspace, 'a.pdf'), 'utf8')).resolves.toBe('a')
  })

  it('continues undo after the user returns a file and removes its empty category folder', async () => {
    const organizer = new FileOrganizer(profile)
    const documents = join(workspace, 'Documents')
    await mkdir(documents)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    await writeFile(join(workspace, 'b.png'), 'b')
    const plan = await organizer.plan(scope, '.')
    await organizer.apply(scope, plan.id!, () => {})
    await rename(join(documents, 'a.pdf'), join(workspace, 'a.pdf'))
    await rmdir(documents)
    const reopened = new FileOrganizer(profile)
    const remaining = [{ from: 'b.png', to: 'Images/b.png' }]
    await expect(reopened.pendingUndoMoves(scope, plan.id!)).resolves.toEqual(remaining)
    await expect(reopened.undo(scope, plan.id!, () => {}, remaining)).resolves.toEqual({ id: plan.id, restored: 1 })
    await expect(readFile(join(workspace, 'b.png'), 'utf8')).resolves.toBe('b')
    await expect(readFile(join(workspace, 'a.pdf'), 'utf8')).resolves.toBe('a')
    expect(existsSync(documents)).toBe(false)
  })

  it.each([false, true])('leaves a new file at the vacated destination when undoing the rest (replaced category: %s)', async replaceFolder => {
    const organizer = new FileOrganizer(profile)
    const documents = join(workspace, 'Documents')
    const original = join(workspace, 'a.pdf')
    const vacated = join(documents, 'a.pdf')
    await mkdir(documents)
    await writeFile(original, 'original')
    await writeFile(join(workspace, 'b.png'), 'remaining')
    const plan = await organizer.plan(scope, '.')
    await organizer.apply(scope, plan.id!, () => {})
    await rename(vacated, original)
    if (replaceFolder) {
      await rename(documents, join(workspace, 'old-documents'))
      await mkdir(documents)
    }
    await writeFile(vacated, 'new unrelated file')
    const reopened = new FileOrganizer(profile)
    const remaining = [{ from: 'b.png', to: 'Images/b.png' }]
    await expect(reopened.pendingUndoMoves(scope, plan.id!)).resolves.toEqual(remaining)
    await expect(reopened.undo(scope, plan.id!, () => {}, remaining)).resolves.toEqual({ id: plan.id, restored: 1 })
    await expect(readFile(vacated, 'utf8')).resolves.toBe('new unrelated file')
    await expect(readFile(original, 'utf8')).resolves.toBe('original')
    await expect(readFile(join(workspace, 'b.png'), 'utf8')).resolves.toBe('remaining')
  })

  it('still rejects a replaced category while a file remains there to be restored', async () => {
    const organizer = new FileOrganizer(profile)
    const documents = join(workspace, 'Documents')
    const previous = join(workspace, 'previous')
    await mkdir(documents)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    const plan = await organizer.plan(scope, '.')
    await organizer.apply(scope, plan.id!, () => {})
    await rename(documents, previous)
    await mkdir(documents)
    await rename(join(previous, 'a.pdf'), join(documents, 'a.pdf'))
    await expect(organizer.pendingUndoMoves(scope, plan.id!)).rejects.toThrow(/destination directory changed/i)
    await expect(organizer.undo(scope, plan.id!, () => {})).rejects.toThrow(/destination directory changed/i)
    await expect(readFile(join(documents, 'a.pdf'), 'utf8')).resolves.toBe('a')
    expect(existsSync(join(workspace, 'a.pdf'))).toBe(false)
  })

  it('keeps the revision check for every file the organizer would actually move', async () => {
    const organizer = new FileOrganizer(profile)
    const original = join(workspace, 'a.pdf')
    await writeFile(original, 'initial')
    const stale = await organizer.plan(scope, '.')
    await writeFile(original, 'edit after preview')
    await expect(organizer.apply(scope, stale.id!, () => {})).rejects.toThrow(/changed/i)
    const fresh = await organizer.plan(scope, '.')
    await organizer.apply(scope, fresh.id!, () => {})
    const organized = join(workspace, 'Documents', 'a.pdf')
    await writeFile(organized, 'edit after organization')
    await expect(organizer.undo(scope, fresh.id!, () => {})).rejects.toThrow(/changed/i)
    await expect(readFile(organized, 'utf8')).resolves.toBe('edit after organization')
    expect(existsSync(original)).toBe(false)
  })

  it('recognizes a completed undo after the user renames the selected folder', async () => {
    const organizer = new FileOrganizer(profile)
    const folder = join(workspace, 'drafts')
    await mkdir(folder)
    await writeFile(join(folder, 'a.pdf'), 'a')
    const plan = await organizer.plan(scope, 'drafts')
    await organizer.apply(scope, plan.id!, () => {})
    await organizer.undo(scope, plan.id!, () => {})
    const renamed = join(workspace, 'finished')
    await rename(folder, renamed)

    const reopened = new FileOrganizer(profile)
    await expect(reopened.pendingUndoMoves(scope, plan.id!)).resolves.toEqual([])
    await expect(reopened.undo(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 0 })
    await expect(readFile(join(renamed, 'a.pdf'), 'utf8')).resolves.toBe('a')
    expect(existsSync(folder)).toBe(false)
  })

  it('keeps undo idempotent across restart and a later organization of the same file', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    const first = await organizer.plan(scope, '.')
    await organizer.apply(scope, first.id!, () => {})
    await organizer.undo(scope, first.id!, () => {})
    const second = await organizer.plan(scope, '.')
    await organizer.apply(scope, second.id!, () => {})
    const reopened = new FileOrganizer(profile)
    await expect(reopened.undo(scope, first.id!, () => {})).resolves.toEqual({ id: first.id, restored: 0 })
    await expect(readFile(join(workspace, 'Documents', 'a.pdf'), 'utf8')).resolves.toBe('a')
  })

  it('only undoes the files a later organization has not moved again after a manual return', async () => {
    const organizer = new FileOrganizer(profile)
    for (const name of ['a.pdf', 'b.pdf']) await writeFile(join(workspace, name), name)
    const first = await organizer.plan(scope, '.')
    await organizer.apply(scope, first.id!, () => {})
    await rename(join(workspace, 'Documents', 'a.pdf'), join(workspace, 'a.pdf'))
    const second = await organizer.plan(scope, '.')
    await organizer.apply(scope, second.id!, () => {})
    const reopened = new FileOrganizer(profile)
    const earlier = [{ from: 'b.pdf', to: 'Documents/b.pdf' }]
    await expect(reopened.pendingUndoMoves(scope, first.id!)).resolves.toEqual(earlier)
    await expect(reopened.undo(scope, first.id!, () => {}, earlier)).resolves.toEqual({ id: first.id, restored: 1 })
    await expect(readFile(join(workspace, 'Documents', 'a.pdf'), 'utf8')).resolves.toBe('a.pdf')
    await expect(readFile(join(workspace, 'b.pdf'), 'utf8')).resolves.toBe('b.pdf')
    await expect(reopened.undo(scope, second.id!, () => {})).resolves.toEqual({ id: second.id, restored: 1 })
  })

  it('allows only one of two simultaneous organizers to claim the same original file', async () => {
    const first = new FileOrganizer(profile)
    const second = new FileOrganizer(profile)
    const original = join(workspace, 'a.pdf')
    await writeFile(original, 'a')
    const previews = await Promise.all([first.plan(scope, '.'), second.plan(scope, '.')])
    const attempts = await Promise.allSettled([first.apply(scope, previews[0]!.id!, () => {}),
      second.apply(scope, previews[1]!.id!, () => {})])
    const winners = attempts.filter(attempt => attempt.status === 'fulfilled')
    expect(winners).toHaveLength(1)
    const winner = winners[0]!.value.id
    await expect(new FileOrganizer(profile).undo(scope, winner, () => {})).resolves.toEqual({ id: winner, restored: 1 })
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
  })

  it('refuses a damaged ownership index without moving files or replacing its contents', async () => {
    const organizer = new FileOrganizer(profile)
    const original = join(workspace, 'a.pdf')
    await writeFile(original, 'a')
    const plan = await organizer.plan(scope, '.')
    const journals = join(profile, 'move_journal')
    await mkdir(journals)
    const invalid = join(journals, 'organizer-ownership.sqlite')
    await writeFile(invalid, 'unrecognized existing contents')
    await expect(organizer.apply(scope, plan.id!, () => {})).rejects.toThrow()
    await expect(readFile(original, 'utf8')).resolves.toBe('a')
    await expect(readFile(invalid, 'utf8')).resolves.toBe('unrecognized existing contents')
  })

  it('recognizes a completed undo without opening a subsequently damaged ownership index', async () => {
    const organizer = new FileOrganizer(profile)
    await writeFile(join(workspace, 'a.pdf'), 'a')
    const plan = await organizer.plan(scope, '.')
    await organizer.apply(scope, plan.id!, () => {})
    await organizer.undo(scope, plan.id!, () => {})
    const file = join(profile, 'move_journal', 'organizer-ownership.sqlite')
    await writeFile(file, 'damaged since the completed operation')
    const reopened = new FileOrganizer(profile)
    await expect(reopened.pendingUndoMoves(scope, plan.id!)).resolves.toEqual([])
    await expect(reopened.undo(scope, plan.id!, () => {})).resolves.toEqual({ id: plan.id, restored: 0 })
    await expect(readFile(file, 'utf8')).resolves.toBe('damaged since the completed operation')
  })

  it('retains the newer recovery journal when applying the overlapping move only partially succeeds', async () => {
    const organizer = new FileOrganizer(profile)
    for (const name of ['a.pdf', 'b.pdf']) await writeFile(join(workspace, name), name)
    const first = await organizer.plan(scope, '.')
    await organizer.apply(scope, first.id!, () => {})
    const a = join(workspace, 'a.pdf')
    const organized = join(workspace, 'Documents', 'a.pdf')
    await rename(organized, a)
    const second = await organizer.plan(scope, '.')
    await expect(organizer.apply(scope, second.id!, () => {
      if (existsSync(organized) && !existsSync(a)) {
        writeFileSync(a, 'later', { flag: 'wx' })
        throw new Error('Cancelled')
      }
    })).resolves.toEqual({ id: second.id, moved: 1, recoveryRequired: true })
    const reopened = new FileOrganizer(profile)
    await expect(reopened.undo(scope, first.id!, () => {})).resolves.toEqual({ id: first.id, restored: 1 })
    await expect(readFile(a, 'utf8')).resolves.toBe('later')
    await expect(readFile(organized, 'utf8')).resolves.toBe('a.pdf')
    await rm(a)
    await expect(reopened.undo(scope, second.id!, () => {})).resolves.toEqual({ id: second.id, restored: 1 })
  })
})
