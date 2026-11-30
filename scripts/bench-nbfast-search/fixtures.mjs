import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const sha = value => createHash('sha256').update(value).digest('hex')
const pattern = 'SearchEvidenceMarker'
const target = 'unit-047.ts'

export const tasks = {
  inventory: { query: pattern, prompt: '列出 SearchEvidenceMarker 在每个匹配文件中的命中行数和首行。' },
  deep: {
    query: pattern, path: target, inner: 'DispatchInvoice',
    prompt: '列出 SearchEvidenceMarker 在每个匹配文件中的命中行数和首行，然后在 unit-047.ts 找出 DispatchInvoice 的位置、完整源码行和该文件 SHA-256。',
  },
  project: {
    query: 'sessionId', path: 'packages/dsh-task-board/src/core/controller.ts',
    prompt: '列出任务看板 TypeScript 源码中 sessionId 在各匹配文件中的行数和首行，并返回 core/controller.ts 的首个对应源码行以及文件 SHA-256。',
  },
  short: { query: '唯一验收项', prompt: '找到唯一验收项，给出所在路径、行号和这行代码。' },
  none: { query: 'DoesNotAppearAnywhere', prompt: '确认是否存在 DoesNotAppearAnywhere。' },
  known: { path: target, prompt: '直接读取 unit-047.ts 第 6 行并返回该行及文件 SHA-256。' },
}

export async function createFixtures(directory, git, baseline) {
  const fixture = { root: join(directory, 'fixture'), files: new Map() }
  const project = { root: join(directory, 'task-board-snapshot'), files: new Map() }
  async function add(scope, path, contents) {
    await mkdir(dirname(join(scope.root, path)), { recursive: true })
    await writeFile(join(scope.root, path), contents)
    scope.files.set(path, { lines: contents.toString().split(/\r?\n/), revision: sha(contents) })
  }

  // Reuse the earlier nbfast fixture. The second marker begins at UTF-16 column 405.
  for (let file = 0; file < 60; file++) {
    const path = 'unit-' + String(file).padStart(3, '0') + '.ts'
    const lines = Array.from({ length: file % 9 + 1 }, (_, i) => '// Header ' + i)
    const count = file === 0 ? 1900 : file < 36 ? 17 : file < 48 ? 3 : 0
    for (let row = 0; row < count; row++) {
      let line = '// ' + pattern + ' file-' + file + ' row-' + row + ' ' + 'sample evidence '.repeat(5)
      if (file === 47 && row === 1) {
        line = 'const longEvidence = "' + '细节'.repeat(180) + ' ' + pattern + ':DispatchInvoice"'
      } else if (row % 8 === 0) {
        line += pattern
      }
      lines.push(line, '// Intervening context ' + row)
    }
    await add(fixture, path, lines.join(file % 3 === 0 ? '\r\n' : '\n') + '\n')
  }
  await add(fixture, 'control.txt', 'const 唯一验收项 = true\n')

  const tracked = git('ls-tree', '-r', '--name-only', baseline, 'packages/dsh-task-board/src')
  for (const path of tracked.toString().trim().split('\n').filter(path => path.endsWith('.ts'))) {
    await add(project, path, git('show', baseline + ':' + path))
  }
  return { fixture, project }
}

export const sortFiles = entries => entries.sort(([a], [b]) => a.localeCompare(b, 'en'))

export function expectedFiles(scope, query) {
  const results = []
  for (const [path, file] of scope.files) {
    const matches = file.lines.flatMap((line, i) => line.toLowerCase().includes(query.toLowerCase()) ? [i + 1] : [])
    if (matches.length) results.push([path, matches.length, matches[0]])
  }
  return sortFiles(results)
}
