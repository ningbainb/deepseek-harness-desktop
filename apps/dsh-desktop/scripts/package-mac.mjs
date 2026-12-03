import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { packNative } from './package-native.mjs'

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await packNative('darwin')
}
