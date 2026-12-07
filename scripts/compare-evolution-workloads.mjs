import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HARD_GATES = ['quality', 'ownership', 'privacy', 'integrity']
const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/u
const METRIC_ID = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/u
const SHA256 = /^[a-f0-9]{64}$/u

const isId = value => typeof value === 'string' && ID.test(value)
const isDigest = value => typeof value === 'string' && SHA256.test(value)
const isMeasure = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const sha256 = value => createHash('sha256').update(value).digest('hex')

function indexedRows(rows, label) {
  if (!Array.isArray(rows) || !rows.length) throw new Error(`Missing ${label}`)
  const indexed = new Map()
  for (const row of rows) {
    if (!isId(row?.id) || indexed.has(row.id)) throw new Error(`Invalid or duplicate ${label} ID`)
    indexed.set(row.id, row)
  }
  return indexed
}

function median(values) {
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : sorted[middle - 1] / 2 + sorted[middle] / 2
}

function summarizeVariant(variant, cases, metrics) {
  if (!Array.isArray(variant.samples)) throw new Error(`Missing samples for ${variant.id}`)
  const observed = new Map([...cases.keys()].map(id => [id, new Map()]))
  for (const sample of variant.samples) {
    const workload = cases.get(sample?.caseId)
    if (!workload || sample.inputSha256 !== workload.inputSha256) throw new Error(`Wrong fixture digest for ${variant.id}`)
    if (!isDigest(sample.sourceSha256)) throw new Error(`Missing source evidence digest for ${variant.id}`)
    if (workload.expectedSourceSha256 !== undefined
      && (typeof sample.sourceEvidence !== 'string' || sha256(sample.sourceEvidence) !== sample.sourceSha256)) {
      throw new Error(`Wrong source evidence digest for ${variant.id}/${workload.id}`)
    }
    const { repetition } = sample
    const repeats = observed.get(workload.id)
    if (!Number.isSafeInteger(repetition) || repetition < 0 || repetition >= workload.repetitions || repeats.has(repetition)) {
      throw new Error(`Invalid or duplicate repetition for ${variant.id}/${workload.id}`)
    }
    repeats.set(repetition, sample)
  }

  const vector = []
  const summaries = []
  for (const workload of cases.values()) {
    const repeats = observed.get(workload.id)
    const samples = [...repeats.values()]
    const missingRepetitions = Array.from({ length: workload.repetitions }, (_, repetition) => repetition)
      .filter(repetition => !repeats.has(repetition))
    const expectedSource = workload.expectedSourceSha256
    const failedGates = HARD_GATES.filter(gate => samples.some(sample => sample.gates?.[gate] !== true
      || (gate === 'quality' && expectedSource !== undefined && sample.sourceSha256 !== expectedSource)))
    const medians = Object.create(null)
    const missingMetrics = []
    for (const metric of metrics) {
      const values = samples.map(sample => sample.metrics?.[metric])
      if (values.length !== workload.repetitions || !values.every(isMeasure)) {
        missingMetrics.push(metric)
        continue
      }
      const value = median(values)
      medians[metric] = value
      vector.push(value)
    }
    summaries.push({ id: workload.id, medians: { ...medians }, failedGates, missingMetrics, missingRepetitions,
      ...(expectedSource === undefined ? {} : {
        matchesFrozenOutput: missingRepetitions.length === 0 && samples.every(sample => sample.sourceSha256 === expectedSource),
      }),
    })
  }
  const eligible = summaries.every(entry => !entry.failedGates.length && !entry.missingMetrics.length && !entry.missingRepetitions.length)
  return { result: { id: variant.id, eligible, cases: summaries }, vector }
}

function dominates(left, right) {
  return left.some((value, index) => value < right[index]) && left.every((value, index) => value <= right[index])
}

export function compareEvolutionWorkloads(manifestText, evidence) {
  const manifestSha256 = sha256(manifestText)
  const manifest = JSON.parse(manifestText)
  if (manifest?.schemaVersion !== 1 || !isId(manifest.id) || evidence?.schemaVersion !== 1) {
    throw new Error('Unsupported workload manifest or evidence schema')
  }
  if (evidence.manifestSha256 !== manifestSha256) throw new Error('Wrong manifest digest in workload evidence')
  const cases = indexedRows(manifest.cases, 'case')
  for (const workload of cases.values()) {
    if (!isDigest(workload.inputSha256) || (workload.expectedSourceSha256 !== undefined && !isDigest(workload.expectedSourceSha256))
      || !Number.isSafeInteger(workload.repetitions)
      || workload.repetitions < 2 || workload.repetitions > 256) {
      throw new Error(`Invalid fixture digest or repetitions for ${workload.id}`)
    }
  }
  const { metrics } = manifest
  if (!Array.isArray(metrics) || !metrics.length || new Set(metrics).size !== metrics.length
    || !metrics.every(metric => typeof metric === 'string' && METRIC_ID.test(metric))) {
    throw new Error('Invalid workload metrics')
  }
  const variants = indexedRows(evidence.variants, 'variant')
  if (!variants.has(evidence.baseline)) throw new Error('Workload baseline is missing')
  const summaries = [...variants.values()].map(variant => summarizeVariant(variant, cases, metrics))
  const baseline = summaries.find(entry => entry.result.id === evidence.baseline)
  const eligible = baseline.result.eligible ? summaries.filter(entry => entry.result.eligible) : []
  const frontier = eligible.filter(candidate => !eligible.some(other => dominates(other.vector, candidate.vector)))
  return {
    schemaVersion: 1,
    manifest: manifest.id,
    manifestSha256,
    baseline: evidence.baseline,
    baselineEligible: baseline.result.eligible,
    frontier: frontier.map(entry => entry.result.id),
    dominatesBaseline: eligible.filter(entry => dominates(entry.vector, baseline.vector)).map(entry => entry.result.id),
    variants: summaries.map(entry => entry.result),
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , manifestPath, evidencePath, extra] = process.argv
  if (!manifestPath || !evidencePath || extra) throw new Error('Usage: node scripts/compare-evolution-workloads.mjs <manifest.json> <evidence.json>')
  const [manifest, evidence] = await Promise.all([readFile(manifestPath, 'utf8'), readFile(evidencePath, 'utf8')])
  console.log(JSON.stringify(compareEvolutionWorkloads(manifest, JSON.parse(evidence)), null, 2))
}
