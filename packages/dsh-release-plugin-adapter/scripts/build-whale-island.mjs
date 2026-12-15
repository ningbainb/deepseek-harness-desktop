import { build } from 'esbuild'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { escapeTemplateLineEnds } from '../../../shared/bundle-pictographs.ts'
import { insectArt } from '../src/client/whale-island/scenes/game/insects.js'
import { OUTFITS as outfits } from '../src/core/island.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const base = resolve(root, 'src/client/whale-island/scenes')
const out = resolve(root, 'lib/whale-island')
const read = file => readFile(resolve(base, file), 'utf8')
const three = dirname(createRequire(import.meta.url).resolve('three'))
const thirdParty = await readFile(resolve(three, '../LICENSE'), 'utf8')
const license = [await read('NOTICE.md'), thirdParty.replace(/\u00a9/g, '(c)')].join('\n')

async function bundle(entry, define) {
  const result = await build({
    absWorkingDir:base, entryPoints:[entry], bundle:true, write:false, format:'iife',
    platform:'browser', target:'chrome110', charset:'utf8', legalComments:'inline',
    loader:{'.svg':'text','.png':'dataurl'}, minify:true, define,
  })
  return escapeTemplateLineEnds(result.outputFiles[0].text, entry)
}

async function page(name, code) {
  const [html, css, js] = await Promise.all([read(name+'/template.html'), read(name+'/style.css'), code])
  const output = html
    .replace('/* css */', () => css)
    .replace('<!-- license -->', () => '<!--\n'+license+'\n-->')
    .replace('/* application */', () => js.replace(/<\/script/gi, '<\\/script'))
  if (output.split('__DSH_WHALE_CONFIG__').length !== 2 || /<script\s+src=|<img\b[^>]*\ssrc="\.\//i.test(output)) {
    throw Error('Expected a self-contained '+name+' page')
  }
  await writeFile(resolve(out, name+'.html'), output)
}

await mkdir(out, {recursive:true})
const worker = await bundle('game/terrain-worker.js')
await Promise.all([
  page('game', bundle('game/main.js', {__TERRAIN_WORKER__:JSON.stringify(worker)})),
  page('studio', bundle('studio/viewer.js')),
  ...outfits.flatMap(id => ['png','glb'].map(ext => {
    const name = id+'.'+ext
    return copyFile(resolve(base, 'assets', name), resolve(out, name))
  })),
  ...Array.from({length:6}, (_,i) => writeFile(resolve(out, 'guide-'+i+'.svg'), insectArt(i).replace(/^[ \t]+$/gm, ''))),
])
