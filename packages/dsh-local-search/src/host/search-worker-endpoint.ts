import { PrincipalIndex } from './index-store.ts'
import { KnowledgeDatabase } from './knowledge-database.ts'

export type SearchIndexOptions = { home: string; principal: string; nativeVector?: boolean }

export function openSqliteEndpoint({ home, principal, nativeVector }: SearchIndexOptions) {
  let index: PrincipalIndex | undefined
  let knowledge: KnowledgeDatabase | undefined

  function operate(operation: string) {
    if (operation.startsWith('knowledge.')) {
      knowledge ??= new KnowledgeDatabase(home, principal)
      switch (operation) {
        case 'knowledge.list': return knowledge.list.bind(knowledge)
        case 'knowledge.get': return knowledge.get.bind(knowledge)
        case 'knowledge.change': return knowledge.change.bind(knowledge)
      }
    } else {
      index ??= new PrincipalIndex(home, principal, { nativeVector })
      switch (operation) {
        case 'revision': return index.revision.bind(index)
        case 'revisions': return index.revisions.bind(index)
        case 'status': return index.status.bind(index)
        case 'replace': return index.replace.bind(index)
        case 'replaceIfRevision': return index.replaceIfRevision.bind(index)
        case 'remove': return index.remove.bind(index)
        case 'get': return index.get.bind(index)
        case 'search': return index.search.bind(index)
        case 'searchAtRevision': return index.searchAtRevision.bind(index)
      }
    }
    throw new Error('Unknown local search operation')
  }

  return {
    dispatch(operation: string, args: readonly unknown[]) { return Reflect.apply(operate(operation), undefined, args) as unknown },
    close() {
      index?.close()
      knowledge?.close()
    },
  }
}
