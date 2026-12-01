import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import afterPack from './after-pack.cjs'
import { assertSkinLayoutCss } from '../../../scripts/verify-skin-layout-css.mjs'

const appDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function sourceCandidates(bytes) {
  const text = bytes.toString('utf8')
  if (!Buffer.from(text).equals(bytes)) return []
  const normalized = text.replaceAll('\r\n', '\n')
  return [Buffer.from(normalized), Buffer.from(normalized.replace(/\n$/u, ''))]
}

export async function canonicalizeSourceSkinAssets(options) {
  const { pending } = await afterPack.verifyBundledSkinAssets(options, { sourceCandidates })
  for (const { path, canonical } of pending) await writeFile(path, canonical)
  return pending.length
}

export async function prepareSourceSkins(nodeModulesRoot = join(appDirectory, 'node_modules')) {
  await canonicalizeSourceSkinAssets()
  assertSkinLayoutCss()
  return afterPack.restoreAllBundledSkinAssets(nodeModulesRoot)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const restored = await prepareSourceSkins()
  console.log(`Verified source Skin Center assets: restored ${restored.length} offline skins`)
}
