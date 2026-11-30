import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const app = createRequire(new URL('../../apps/dsh-desktop/package.json', import.meta.url))
const provider = 'opencode-go'
const model = 'deepseek-v4.1-flash'
const credentialRef = 'OPENCODE_GO_API_KEY'
const bases = new Set(['https://opencode.ai/inference/go/openai/v1', 'https://opencode.ai/zen/go/v1'])

async function yaml(file) {
  const { parseDocument } = app('yaml')
  const doc = parseDocument(await readFile(file, 'utf8'), { prettyErrors: false, uniqueKeys: true })
  assert.equal(doc.errors.length, 0, 'Cannot read the DSH configuration')
  return doc
}

export async function configuredGo(home) {
  // Read the active provider through the official Cordis patch composer, including Desktop and Home layers.
  const { composeEntries } = await import(pathToFileURL(app.resolve('@deepseek-ai/dsh-app-boot')).href)
  const profilePatch = (await yaml(join(home, 'profiles/desktop/cordis.patch.yml'))).toJS({ maxAliasCount: 0 })
  const homePatch = (await yaml(join(home, 'cordis.patch.yml'))).toJS({ maxAliasCount: 0 })
  const owned = 'llm-pi-ai'
  const providerPatches = [...profilePatch, ...homePatch].filter(patch => patch.id === owned)
  const nodes = composeEntries([{ insert: [{ id: owned, name: '@deepseek-ai/dsh-llm-pi-ai' }] }, ...providerPatches])
  const row = nodes.find(node => node.id === 'llm-pi-ai')
  const entry = row?.config?.providers?.[provider]
  assert.ok(entry && row.disabled !== true && entry.apiKeyEnv === credentialRef, 'Expected enabled OpenCode Go profile and its dedicated key reference')
  const selected = entry.models.find(item => item.id === model)
  assert.ok(selected, 'DeepSeek V4.1 Flash must be configured explicitly')
  const runtime = createRequire(app.resolve('@deepseek-ai/dsh/package.json'))
  const piOwner = pathToFileURL(runtime.resolve('@deepseek-ai/dsh-llm-pi-ai')).href
  const modelModule = import.meta.resolve('@earendil-works/pi-ai/models', piOwner)
  const catalog = JSON.parse(await readFile(new URL('./providers/data/opencode-go.json', modelModule), 'utf8'))
  const official = catalog['openai-completions']['chat:' + model]
  assert.equal(official.id, model)
  assert.equal(official.provider, provider)
  const base = (selected.baseURL ?? entry.baseURL ?? official.baseUrl).replace(/\/$/u, '')
  assert.ok(bases.has(base), 'Configured endpoint must be the verified official Go API')
  const credentials = await yaml(join(home, '.credentials.yaml'))
  const key = credentials.getIn(['refs', credentialRef])
  assert.ok(typeof key === 'string' && key.length > 0, 'The configured OpenCode Go key is missing')
  let count = 0
  const session = randomUUID()
  async function decide(goal, observation, schemas) {
    assert.ok(observation.length <= 12_000, 'Send only the bounded synthetic observation')
    assert.ok(++count <= 8, 'Live-call budget exceeded')
    const started = performance.now()
    const response = await fetch(base + '/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key,
        'User-Agent': 'ningbaiuse-action-benchmark/1.0', 'x-opencode-session': session },
      body: JSON.stringify({ model, temperature: 0, max_tokens: 512, tools: schemas, messages: [
        { role: 'system', content: 'Use exactly one tool to perform the requested operation on this observed UI. Use the native target from this observation. If the requested control is unavailable or ambiguous call no_action. Never guess an identifier.' },
        { role: 'user', content: goal + '\n\nCurrent UI:\n' + observation },
      ] }),
    })
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}))
      const detail = String(error?.message ?? error?.code ?? 'no diagnostic')
        .replaceAll(key, '[redacted]').replace(/(?:sk-|Bearer\s+)\S+|[A-Za-z0-9_-]{30,}/gi, '[redacted]').slice(0, 260)
      throw new Error('OpenCode Go HTTP ' + response.status + ': ' + detail)
    }
    const data = await response.json()
    const reported = data.model
    assert.ok(typeof reported === 'string' && /^(?:deepseek\/)?deepseek-v4\.1-flash(?:-\d{4,8})?$/.test(reported), 'Provider reported a different model')
    const calls = data.choices?.[0]?.message?.tool_calls
    assert.equal(calls?.length, 1, 'Model must return exactly one action')
    const choice = calls[0].function
    const definition = schemas.find(s => s.function.name === choice.name)?.function.parameters
    assert.ok(definition, 'Unadvertised action')
    const args = JSON.parse(choice.arguments)
    assert.ok(args && typeof args === 'object' && !Array.isArray(args), 'Invalid action arguments')
    assert.ok(Object.keys(args).every(k => Object.hasOwn(definition.properties, k)), 'Unexpected action argument')
    assert.ok((definition.required ?? []).every(k => Object.hasOwn(args, k)), 'Missing native action argument')
    for (const [key, value] of Object.entries(args)) {
      if (key === 'element_index') assert.ok(Number.isSafeInteger(value) && value >= 0)
      else if (key === 'values') assert.ok(Array.isArray(value) && value.length === 1 && typeof value[0] === 'string' && value[0].length <= 80)
      else assert.ok(typeof value === 'string' && value.length <= 80)
    }
    return { action: choice.name, args, model: reported, ms: Math.round(performance.now() - started),
      usage: { prompt: data.usage?.prompt_tokens, completion: data.usage?.completion_tokens, total: data.usage?.total_tokens } }
  }
  return { provider, model, endpoint: base, decide }
}

export const stopTool = { type: 'function', function: { name: 'no_action', description: 'Stop when the target is missing or ambiguous.',
  parameters: { type: 'object', properties: {}, additionalProperties: false } } }

export function actionTool(native, keys) {
  const source = native.inputSchema.properties
  for (const key of keys) assert.ok(source[key], 'Native tool does not offer ' + key)
  const properties = Object.fromEntries(keys.map(key => [key, source[key]]))
  return { type: 'function', function: { name: native.name, description: native.description,
    parameters: { type: 'object', properties, required: keys, additionalProperties: false } } }
}
