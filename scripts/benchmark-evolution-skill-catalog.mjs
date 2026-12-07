import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { compareEvolutionWorkloads } from './compare-evolution-workloads.mjs'

const WORKLOADS = [
  { id: 'ordered-mixed-roots', counts: [29, 71, 45], bodyLines: 7, wideHeader: true },
  { id: 'large-bodies-with-shadow', counts: [1, 17, 289], bodyLines: 920, wideHeader: false },
]
const SOURCES = ['project-dsh', 'custom', 'user-dsh']
const RANKS = [100, 300, 400]
const BODY_MARKER = 'fixture body intentionally absent from skill summaries'
const REPETITIONS = 7

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const sameTree = (root, target) => {
  const child = relative(root, target)
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child)
}

async function createCorpus(outputDir, workload) {
  const root = join(outputDir, 'corpus', workload.id)
  const roots = SOURCES.map((source, index) => ({ source, rank: RANKS[index], path: join(root, source) }))
  const records = []
  const diagnostics = []
  const files = []
  let primaryShared
  for (const [rootIndex, entry] of roots.entries()) {
    await mkdir(entry.path, { recursive: true })
    for (let slot = 0; slot < workload.counts[rootIndex]; ++slot) {
      const label = String(slot).padStart(4, '0')
      const name = slot === 0 ? 'shared-handbook' : `fixture-${entry.source}-${label}`
      const description = workload.wideHeader && rootIndex === 0 && slot === 0
        ? '示例工作区说明'.repeat(1_050)
        : `Fixture description for ${entry.source} ${label}`
      const container = join(entry.path, `entry-${label}`)
      const path = join(container, 'SKILL.md')
      const newline = slot % 2 ? '\r\n' : '\n'
      const contents = ['---', 'name: ' + name, 'description: ' + JSON.stringify(description), '---', '',
        (BODY_MARKER + newline).repeat(workload.bodyLines)].join(newline)
      const shadowedBy = name === 'shared-handbook' ? primaryShared : undefined
      if (name === 'shared-handbook' && !primaryShared) primaryShared = path
      records.push({ name, description, path, container, source: entry.source, rank: entry.rank, shadowedBy })
      if (shadowedBy) diagnostics.push({ path,
        error: 'duplicate skill name "shared-handbook" is shadowed by the higher-precedence project-dsh entry' })
      files.push({ path, digest: sha256(contents) })
      await mkdir(container)
      await writeFile(path, contents, { flag: 'wx' })
    }
  }
  const missing = join(roots.at(-1).path, 'missing-manifest')
  await mkdir(missing)
  diagnostics.push({ path: join(missing, 'SKILL.md'), error: 'skill directory is missing SKILL.md' })

  const fingerprint = {
    ...workload, bodyMarker: BODY_MARKER,
    files: files.map(file => [relative(root, file.path).split(sep).join('/'), file.digest]),
  }
  return { workload, roots, records, diagnostics, files, inputSha256: sha256(JSON.stringify(fingerprint)) }
}

async function measure(module, corpus, repetition) {
  const start = performance.now()
  const result = await module.discoverSkills({ roots: corpus.roots })
  const latencyMs = performance.now() - start
  const quality = isDeepStrictEqual(result, { skills: corpus.records, diagnostics: corpus.diagnostics })
  const ownership = result.skills.every(skill => corpus.roots.some(root => root.source === skill.source
    && sameTree(root.path, skill.path) && sameTree(root.path, skill.container)))
    && result.diagnostics.every(diagnostic => corpus.roots.some(root => sameTree(root.path, diagnostic.path)))
  const serialized = JSON.stringify(result)
  const privacy = !serialized.includes(BODY_MARKER)
  let integrity = true
  for (const file of corpus.files) {
    if (sha256(await readFile(file.path)) !== file.digest) {
      integrity = false
      break
    }
  }
  return { caseId: corpus.workload.id, repetition, inputSha256: corpus.inputSha256, sourceSha256: sha256(serialized),
    gates: { quality, ownership, privacy, integrity }, metrics: { latencyMs } }
}

const [, , baselineModule, outputDirectory, extra] = process.argv
if (!baselineModule || !outputDirectory || extra) {
  throw new Error('Usage: node scripts/benchmark-evolution-skill-catalog.mjs <baseline-skills.mjs> <new-output-directory>')
}
const outputDir = resolve(outputDirectory)
await mkdir(outputDir)
const corpora = await Promise.all(WORKLOADS.map(workload => createCorpus(outputDir, workload)))
const manifest = JSON.stringify({
  schemaVersion: 1, id: 'skill-catalog-holdout-v1', metrics: ['latencyMs'],
  cases: corpora.map(corpus => ({ id: corpus.workload.id, inputSha256: corpus.inputSha256, repetitions: REPETITIONS })),
}, null, 2) + '\n'
await writeFile(join(outputDir, 'manifest.json'), manifest, { flag: 'wx' })

const baselineUrl = pathToFileURL(resolve(baselineModule))
const candidateUrl = new URL('../apps/dsh-desktop/src/extensions/skills.mjs', import.meta.url)
const variants = await Promise.all([
  ['baseline', baselineUrl], ['candidate', candidateUrl],
].map(async ([id, url]) => ({
  id, module: await import(url), moduleSha256: sha256(await readFile(url)), samples: [],
})))
for (const corpus of corpora) {
  for (let repetition = 0; repetition < REPETITIONS; ++repetition) {
    const order = repetition % 2 ? variants.toReversed() : variants
    for (const variant of order) variant.samples.push(await measure(variant.module, corpus, repetition))
  }
}
const report = {
  schemaVersion: 1, manifestSha256: sha256(manifest), baseline: 'baseline', node: process.versions.node,
  platform: process.platform, variants: variants.map(({ id, moduleSha256, samples }) => ({ id, moduleSha256, samples })),
}
await writeFile(join(outputDir, 'evidence.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
const comparison = compareEvolutionWorkloads(manifest, report)
await writeFile(join(outputDir, 'comparison.json'), JSON.stringify(comparison, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify(comparison, null, 2))
