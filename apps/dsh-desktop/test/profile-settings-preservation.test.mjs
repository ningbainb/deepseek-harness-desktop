import assert from 'node:assert/strict'
import test from 'node:test'
import { parse, parseDocument } from 'yaml'
import { DESKTOP_PATCH_CONFIG, DESKTOP_PATCH_START, DESKTOP_PATCH_END, mergeDesktopPatch } from '../src/profile.mjs'
import { stripLegacySkinLoaderRows } from '../src/profile-legacy-skin-loaders.mjs'
import { mergeQqBotPatch, QQBOT_PATCH_START, QQBOT_PATCH_END, readQqBotPatchEnabled } from '../src/extensions/qqbot.mjs'

const bootstrap = () => mergeQqBotPatch(DESKTOP_PATCH_CONFIG, false)
const rebuild = patch => mergeQqBotPatch(mergeDesktopPatch(patch), readQqBotPatchEnabled(patch) ?? false)

test('SDK YAML serialization preserves accepted preferences even inside managed comment boundaries', () => {
  const document = parseDocument(bootstrap())
  const preference = { id: 'personal-prompt', name: '@ningbainb/dsh-personal-prompt', config: {
    enabled: true, profiles: [{ id: 'synthetic-prompt', name: 'Packaged Prompt', content: 'Synthetic preference', enabled: true, scope: 'global', updatedAt: 1 }],
  } }
  document.add(document.createNode(preference))
  const saved = String(document)
  assert.ok(saved.indexOf('personal-prompt') < saved.indexOf(QQBOT_PATCH_END))
  assert.deepEqual(parse(rebuild(saved)).find(row => row.id === preference.id), preference)
  assert.equal(rebuild(rebuild(saved)), rebuild(saved))
})

test('SDK in-place provider and retry configuration edits survive repeated startup reconciliation', () => {
  const document = parseDocument(bootstrap())
  const index = document.contents.items.findIndex((_item, position) => document.getIn([position, 'id']) === 'llm-pi-ai')
  const providers = { 'synthetic-relay': { baseURL: 'http://127.0.0.1:12345/v1', apiKeyEnv: 'SYNTHETIC_ONLY_KEY', models: [{ id: 'synthetic-model' }] } }
  document.setIn([index, 'config', 'providers'], document.createNode(providers))
  const retryIndex = document.contents.items.findIndex((_item, position) => document.getIn([position, 'id']) === 'llm-deepseek')
  document.setIn([retryIndex, 'config', 'retryPolicy', 'maxRetries'], 9)
  const saved = String(document)
  const rebuilt = parse(rebuild(saved))
  assert.deepEqual(rebuilt.find(row => row.id === 'llm-pi-ai').config.providers, providers)
  assert.equal(rebuilt.find(row => row.id === 'llm-deepseek').config.retryPolicy.maxRetries, 9)
  assert.equal(rebuilt.filter(row => row.id === 'llm-pi-ai').length, 1)
  assert.equal(rebuild(rebuild(saved)), rebuild(saved))
})

test('a customized managed live-stats row never takes precedence over a later user opt-out on upgrade', () => {
  const options = { minimalDefaults: true, migrateMinimalV1: true }
  const saved = mergeDesktopPatch('', undefined, options).replace(DESKTOP_PATCH_END,
    `- id: live-stats\n  disabled: false\n  config: { retained: true }\n${DESKTOP_PATCH_END}`)
    + '\n- id: live-stats\n  disabled: true\n'
  const rebuilt = mergeDesktopPatch(saved, undefined, options)
  assert.deepEqual(parse(rebuilt).filter(row => row.id === 'live-stats'), [
    { id: 'live-stats', disabled: false, config: { retained: true } },
    { id: 'live-stats', disabled: true },
  ])
})

test('managed inserts preserve changed and additional children without double mounting', () => {
  const document = parseDocument(bootstrap())
  const index = document.contents.items.findIndex((_item, position) => document.getIn([position, 'insert', 0, 'id']) === 'directory-picker-desktop-host')
  document.setIn([index, 'insert', 0, 'config'], document.createNode({ synthetic: true }))
  document.addIn([index, 'insert'], document.createNode({ id: 'user-insert', name: '@example/synthetic' }))
  const saved = String(document)
  const inserts = parse(rebuild(saved)).flatMap(row => row.insert ?? [])
  assert.equal(inserts.filter(row => row.id === 'directory-picker-desktop-host').length, 1)
  assert.deepEqual(inserts.find(row => row.id === 'directory-picker-desktop-host').config, { synthetic: true })
  assert.equal(inserts.filter(row => row.id === 'user-insert').length, 1)
  assert.equal(rebuild(rebuild(saved)), rebuild(saved))
})

test('QQ Bot switching preserves user options and unrelated disabled rows', () => {
  const document = parseDocument(bootstrap())
  const index = document.contents.items.findIndex((_item, position) => document.getIn([position, 'id']) === 'im-qqbot')
  document.setIn([index, 'config'], document.createNode({ synthetic: true }))
  document.add(document.createNode({ id: 'unrelated', disabled: true }))
  const saved = String(document)
  const enabled = mergeQqBotPatch(saved, true)
  assert.equal(readQqBotPatchEnabled(enabled), true)
  assert.deepEqual(parse(enabled).find(row => row.id === 'im-qqbot').config, { synthetic: true })
  assert.deepEqual(parse(enabled).find(row => row.id === 'unrelated'), { id: 'unrelated', disabled: true })
  const disabled = mergeQqBotPatch(enabled, false)
  assert.equal(readQqBotPatchEnabled(disabled), false)
  assert.equal(mergeQqBotPatch(disabled, false), disabled)
})

test('unknown rows, comments, and YAML tags survive reconciliation', () => {
  const saved = bootstrap().replace(QQBOT_PATCH_END, `- id: synthetic-tagged\n  config: !!map\n    value: synthetic\n  # user note\n${QQBOT_PATCH_END}`)
  const rebuilt = rebuild(saved)
  assert.match(rebuilt, /!!map/u)
  assert.match(rebuilt, /# user note/u)
  assert.deepEqual(parse(rebuilt).find(row => row.id === 'synthetic-tagged').config, { value: 'synthetic' })
  assert.equal(rebuild(rebuilt), rebuilt)
})

test('marker text inside a YAML value stays user data during Desktop and QQ Bot reconciliation', () => {
  const notes = [DESKTOP_PATCH_START, DESKTOP_PATCH_END, QQBOT_PATCH_START, QQBOT_PATCH_END].join('\n') + '\n'
  const userPatch = `- id: synthetic-notes\n  config:\n    notes: |\n${notes.trimEnd().split('\n').map(line => `      ${line}`).join('\n')}\n`
  assert.equal(readQqBotPatchEnabled(userPatch), undefined)
  const rebuilt = rebuild(userPatch + '\n' + bootstrap())
  assert.equal(parse(rebuilt).find(row => row.id === 'synthetic-notes').config.notes, notes)
  assert.equal(readQqBotPatchEnabled(rebuilt), false)
  assert.equal(rebuild(rebuilt), rebuilt)
})

test('only complete top-level marker lines delimit a managed patch', () => {
  const userComment = `${QQBOT_PATCH_START} example text\n`
  const source = userComment + '\n' + bootstrap().replace(/\r?\n/gu, '\r\n')
  const rebuilt = rebuild(source)
  assert.ok(rebuilt.includes(userComment))
  assert.equal(readQqBotPatchEnabled(rebuilt), false)
  assert.throws(() => rebuild(`${QQBOT_PATCH_END}\n${bootstrap()}`), /boundaries are ambiguous/u)
})

test('comment-only changes on managed rows survive repeated reconciliation', () => {
  const source = bootstrap().replace('  disabled: true\n' + QQBOT_PATCH_END,
    '  # Keep the local toggle note\n  disabled: true # Keep the inline note\n# Keep the section tail\n' + QQBOT_PATCH_END)
  const rebuilt = rebuild(source)
  assert.match(rebuilt, /# Keep the local toggle note/u)
  assert.match(rebuilt, /# Keep the inline note/u)
  assert.match(rebuilt, /# Keep the section tail/u)
  assert.equal(rebuild(rebuilt), rebuilt)
})

test('reconciliation preserves trailing newlines in user and managed YAML values', () => {
  const user = '- id: user-note\n  config:\n    note: |+\n      alpha\n\n\n\n'
  const managed = mergeQqBotPatch('', true).replace(QQBOT_PATCH_END,
    '  config:\n    note: |+\n      beta\n\n\n\n' + QQBOT_PATCH_END)
  const source = user + managed
  const originally = parse(source)
  const rebuilt = rebuild(source)
  const projected = parse(rebuilt)
  for (const id of ['user-note', 'im-qqbot']) {
    assert.equal(projected.find(row => row.id === id).config.note, originally.find(row => row.id === id).config.note)
  }
  assert.equal(rebuild(rebuilt), rebuilt)
})

test('legacy loader removal retains YAML when surviving rows still use its anchor', () => {
  const source = '- id: ui-skin-xp\n  config: &shared {value: 2}\n- id: user\n  config: *shared\n'
  assert.equal(stripLegacySkinLoaderRows(source), source)
  assert.deepEqual(parse(stripLegacySkinLoaderRows(source))[1].config, { value: 2 })
})

test('legacy loader removal cannot rebind a surviving YAML alias', () => {
  const sources = [
    '- insert: [&x {id: ui-skin-xp}, {id: other}, {id: consumer, config: *x}]\n',
    '- id: prior\n  config: &x {value: 1}\n- id: ui-skin-xp\n  config: &x {value: 2}\n- id: consumer\n  config: *x\n',
  ]
  for (const source of sources) assert.equal(stripLegacySkinLoaderRows(source), source)
})

test('malformed, duplicate, or cross-boundary alias content fails closed', () => {
  const invalid = [
    bootstrap().replace(DESKTOP_PATCH_END, ''),
    bootstrap() + DESKTOP_PATCH_START,
    bootstrap().replace(DESKTOP_PATCH_END, `- id: llm-pi-ai\n  config: {}\n${DESKTOP_PATCH_END}`),
    bootstrap().replace(QQBOT_PATCH_END, `- id: broken\n  config: [\n${QQBOT_PATCH_END}`),
    `- id: anchor\n  config: &external { value: synthetic }\n${bootstrap().replace(QQBOT_PATCH_END, `- id: alias\n  config: *external\n${QQBOT_PATCH_END}`)}`,
  ]
  for (const source of invalid) assert.throws(() => rebuild(source))
})
