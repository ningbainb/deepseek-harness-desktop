import { clientBundle } from '../../shared/tsdown.client.ts'

export default clientBundle('@ningbainb/nbfast', ['src/index.ts'], {
  libExternal: ['@ast-grep/napi', /^@ast-grep\/lang-/u, 'ignore'],
})
