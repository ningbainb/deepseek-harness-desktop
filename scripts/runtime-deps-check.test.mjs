import test from 'node:test'
import assert from 'node:assert/strict'
import { checkFastOpsNativePackaging, checkLocalSearchNativePackaging, checkRuntimeImports, checkTrackedRuntimeDependencies } from './runtime-deps-check.mjs'

test('assigns tracked compiled files to their package and audits reachable type-build JavaScript', () => {
  const inputs = {
    'packages/skins/sample/package.json': JSON.stringify({
      name: 'sample',
      exports: { '.': './lib/index.js', './worker': './lib/types/worker.js', './types': { types: './lib/types/index.d.ts' } },
      devDependencies: { 'dev-only': '1.0.0' },
    }),
    'packages/skins/sample/lib/index.js': "import './types/shared.js'; export * from 'undeclared'",
    'packages/skins/sample/lib/types/shared.js': "require('dev-only')",
    'packages/skins/sample/lib/types/worker.js': "await import('worker-dependency')",
    'packages/skins/sample/lib/types/compiler-input.js': "import 'compile-only'",
    'packages/skins/sample/lib/types/index.d.ts': "export type { T } from 'type-only'",
  }
  const reports = checkTrackedRuntimeDependencies(Object.keys(inputs), file => inputs[file])
  assert.deepEqual(reports.map(({ name, violations }) => [name, violations.map(entry => entry.specifier)]), [
    ['sample', ['undeclared', 'worker-dependency', 'dev-only']],
  ])
})

test('syntax-aware checks accept declared peers and ignore quoted examples and comments', () => {
  const input = [
    "/* import('documented-example') */",
    "const example = \"from 'another-example'\"",
    "import { useState } from 'react'",
    "require('path')",
    "import 'missing-side-effect'",
  ].join('\n')
  assert.deepEqual(checkRuntimeImports({ peerDependencies: { react: '^18.0.0' } }, { 'lib/index.js': input }), [
    { file: 'lib/index.js', specifier: 'missing-side-effect' },
  ])
})

test('flags a runtime import of a devDependencies-only package (issue #70)', () => {
  const violations = checkRuntimeImports(
    { dependencies: {}, devDependencies: { schemastery: '^3.18.0' } },
    { 'packages/skins/skin-center/lib/index.js': "import z from 'schemastery'" },
  )
  assert.equal(violations.length, 1)
  assert.equal(violations[0].specifier, 'schemastery')
})

test('accepts specifiers declared in dependencies', () => {
  const violations = checkRuntimeImports(
    { dependencies: { schemastery: '^3.18.0' } },
    { 'lib/index.js': "import z from 'schemastery'" },
  )
  assert.equal(violations.length, 0)
})

test('accepts runtime-provided @deepseek-ai/* specifiers', () => {
  const violations = checkRuntimeImports(
    { dependencies: {} },
    { 'lib/index.js': "import { Context } from '@deepseek-ai/cordis'" },
  )
  assert.equal(violations.length, 0)
})

test('accepts node: builtins and relative imports', () => {
  const violations = checkRuntimeImports(
    { dependencies: {} },
    { 'lib/index.js': "import { join } from 'node:path'\nimport x from './local.js'" },
  )
  assert.equal(violations.length, 0)
})

test('accepts package subpath imports when the parent package is a dependency', () => {
  const violations = checkRuntimeImports(
    { dependencies: { ssh2: '^1.17.0' } },
    { 'lib/index.js': "import { Client } from 'ssh2/lib/client'" },
  )
  assert.equal(violations.length, 0)
})

test('flags dynamic import() of a devDependencies-only package', () => {
  const violations = checkRuntimeImports(
    { dependencies: {} },
    { 'lib/index.js': "await import('some-optional-runtime-dep')" },
  )
  assert.equal(violations.length, 1)
  assert.equal(violations[0].specifier, 'some-optional-runtime-dep')
})

test('accepts the optional native dependency while requiring its ASAR and prebuild contracts', () => {
  const optional = { optionalDependencies: { '@ast-grep/napi': '0.51.3', '@ast-grep/lang-python': '0.0.6' } }
  assert.deepEqual(checkRuntimeImports(optional, { 'lib/index.js': "await import('@ast-grep/napi')" }), [])
  const unpack = ['**/node_modules/@ast-grep/napi-*/**/*.node', '**/node_modules/@ast-grep/lang-*/prebuilds/**/*']
  assert.deepEqual(checkFastOpsNativePackaging(optional, unpack, { '@ast-grep/lang-python': false }), [])
  assert.equal(checkFastOpsNativePackaging(optional, [], { '@ast-grep/lang-python': true }).length, 2)
})

test('requires optional sqlite-vec and its platform ASAR rule', () => {
  const unpack = ['**/node_modules/sqlite-vec*/**/*.{dll,so,dylib}']
  assert.deepEqual(checkLocalSearchNativePackaging({ optionalDependencies: { 'sqlite-vec': '0.1.9' } }, unpack), [])
  assert.equal(checkLocalSearchNativePackaging({ dependencies: { 'sqlite-vec': '0.1.9' } }, []).length, 2)
})
