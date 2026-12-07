import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import ts from 'typescript'
import { visitSourceImports } from './source-imports.mjs'

const run = promisify(execFile)
const stableCommit = '4d22449f594d823d652aa1256c53c86d114c63a2'
const stableVersion = '6.2.3'
const memoryPackage = 'packages/dsh-memory'
const desktopManifest = 'apps/dsh-desktop/package.json'
const entries = {
  cache: 'packages/nbfast/src/host/result-cache.ts',
  pipe: 'apps/dsh-desktop/src/runtime-pipe.mjs',
  memory: `${memoryPackage}/lib/index.js`,
}
const packageManifests = [
  'package.json', desktopManifest, 'packages/nbfast/package.json', `${memoryPackage}/package.json`,
]
// The bundle constructs these SQLite worker URLs from names at runtime.
const memoryWorkerFiles = ['sqlite-worker-runtime.js', 'memory-sqlite-endpoint.js']
  .map(name => `${memoryPackage}/lib/${name}`)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function isWithin(root, path) {
  const child = relative(root, path)
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

async function assertEmptyOutput(path) {
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (info && (!info.isDirectory() || (await readdir(path)).length > 0)) {
    throw new Error(`Expected an empty output directory at ${path}`)
  }
}

async function trackedSource(git, repository, commit, path, verifyCheckout) {
  const entry = (await git('ls-tree', '-z', commit, '--', path)).toString('utf8')
  const match = /^100(?:644|755) blob ([a-f0-9]{40})\t([^\0]+)\0$/u.exec(entry)
  if (match?.[2] !== path) throw new Error(`Expected a tracked regular file at ${commit}:${path}`)
  const [, oid] = match
  if (verifyCheckout) {
    const checkout = join(repository, path)
    const info = await lstat(checkout)
    if (!info.isFile() || relative(checkout, await realpath(checkout)) !== '') {
      throw new Error(`Expected a regular checkout file at ${path}`)
    }
    // Apply Git's configured clean conversion when checking the working copy.
    const current = await git('hash-object', `--path=${path}`, '--', path)
    if (current.toString().trim() !== oid) throw new Error(`Checkout differs from ${commit}:${path}`)
  }
  return git('cat-file', 'blob', oid)
}

async function verifySdk(repository, name, manifest) {
  const nodeModules = join(repository, memoryPackage, 'node_modules')
  const target = await realpath(join(nodeModules, name))
  if (!isWithin(join(repository, 'node_modules'), target) && !isWithin(nodeModules, target)) {
    throw new Error(`Expected ${name} to be installed in the current worktree`)
  }
  const packageBytes = await readFile(join(target, 'package.json'))
  const installed = JSON.parse(packageBytes)
  const expected = manifest.dependencies?.[name] ?? manifest.devDependencies?.[name] ?? manifest.peerDependencies?.[name]
  if (!expected || installed.name !== name || installed.version !== expected) {
    throw new Error(`Expected installed SDK ${name}@${expected}, received ${installed.name}@${installed.version}`)
  }
  return { target, record: { name, version: installed.version, manifestSha256: sha256(packageBytes) } }
}

async function planRevision(git, repository, commit, verifyCheckout) {
  const blobs = new Map()
  const sdk = new Set()
  const paths = new Set([...packageManifests, ...Object.values(entries), ...memoryWorkerFiles])
  for (const path of paths) {
    const bytes = await trackedSource(git, repository, commit, path, verifyCheckout)
    blobs.set(path, bytes)
    if (path.endsWith('.json')) continue
    const source = ts.createSourceFile(path, bytes.toString('utf8'), ts.ScriptTarget.Latest)
    visitSourceImports(source, (_node, specifier, _kind, typeOnly) => {
      if (typeOnly || isBuiltin(specifier)) return
      if (/^\.\.?\//u.test(specifier)) {
        const dependency = posix.join(posix.dirname(path), specifier)
        if (dependency.startsWith('../') || dependency === '..' || specifier.includes('\\')) {
          throw new Error(`Relative import escapes the repository in ${commit}:${path}`)
        }
        paths.add(dependency)
        return
      }
      const name = specifier.split('/').slice(0, 2).join('/')
      if (!/^@deepseek-ai\/[a-z0-9][a-z0-9.-]*$/u.test(name)) {
        throw new Error(`Unexpected package import in ${commit}:${path}: ${specifier}`)
      }
      sdk.add(name)
    })
  }
  if (commit === stableCommit && [desktopManifest, 'package.json'].some(path => {
    return JSON.parse(blobs.get(path)).version !== stableVersion
  })) throw new Error(`Expected ${stableCommit} to be desktop ${stableVersion}`)
  const manifest = JSON.parse(blobs.get(`${memoryPackage}/package.json`))
  const dependencies = await Promise.all([...sdk].sort().map(name => verifySdk(repository, name, manifest)))
  return { commit, blobs, dependencies }
}

async function writeRevision(output, { commit, blobs, dependencies }) {
  await mkdir(output)
  const files = []
  for (const path of [...blobs.keys()].sort()) {
    const bytes = blobs.get(path)
    const destination = join(output, path)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, bytes, { flag: 'wx' })
    const staged = await readFile(destination)
    if (!staged.equals(bytes)) throw new Error(`Staged bytes differ from ${commit}:${path}`)
    files.push({ path, sha256: sha256(staged) })
  }
  for (const { target, record } of dependencies) {
    const link = join(output, memoryPackage, 'node_modules', record.name)
    await mkdir(dirname(link), { recursive: true })
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
  }
  return {
    commit,
    ...Object.fromEntries(Object.entries(entries).map(([key, path]) => [key, join(output, path)])),
    files,
    dependencies: dependencies.map(({ record }) => record),
  }
}

export async function stageHistorySources(repository, output) {
  const root = await realpath(repository)
  const destination = resolve(output)
  await assertEmptyOutput(destination)
  const git = async (...args) => (await run('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
    cwd: root, encoding: 'buffer', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  })).stdout
  const toplevel = (await git('rev-parse', '--show-toplevel')).toString().trim()
  if (relative(root, await realpath(toplevel)) !== '') throw new Error(`Expected a repository root at ${root}`)
  const readHead = async () => (await git('rev-parse', '--verify', 'HEAD^{commit}')).toString().trim()
  const currentCommit = await readHead()
  const assertCurrentHead = async () => {
    const status = (await git('status', '--porcelain=v1', '--untracked-files=no')).toString()
    if (status || await readHead() !== currentCommit) {
      throw new Error(`Expected the tracked checkout to match current HEAD ${currentCommit}`)
    }
  }
  await assertCurrentHead()
  const [stable, current] = await Promise.all([
    planRevision(git, root, stableCommit, false),
    planRevision(git, root, currentCommit, true),
  ])

  await mkdir(destination, { recursive: true })
  await assertEmptyOutput(destination)
  const result = {
    stable: await writeRevision(join(destination, 'stable'), stable),
    current: await writeRevision(join(destination, 'current'), current),
  }
  await assertCurrentHead()
  return result
}
