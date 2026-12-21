import { SPECIALIZED_TOOLS } from './tool-names.ts'

type Tool = (typeof SPECIALIZED_TOOLS)[number]
type Catalog = Record<Tool, { description: string; keywords: string }>

const readHints = [
  ['fast_repo_map', /(?:项目|仓库|代码库|工程|目录|代码)的?(?:目录)?(?:结构|架构|布局|地图|概览|树)|(?:梳理|熟悉|了解|分析|介绍|浏览)(?:一下)?(?:这个|当前|整个)?(?:仓库|项目|代码库)(?:$|[，。？！,\s])|\b(?:repo(?:sitory)?|project|codebase|directory|folder)\s+(?:map|structure|layout|tree|overview|architecture)\b/iu],
  ['fast_outline', /(?:函数|方法|类|代码|模块|接口|符号)(?:的)?(?:列表|声明|签名|定义|大纲|清单)|(?:列出|有哪些|查看).{0,16}(?:函数|方法|符号)|\b(?:function|class|method|code|symbol|module)s?\s+(?:signatures?|outline|declarations?|definitions?|list)\b|\b(?:list|show)\b.{0,28}\b(?:functions|methods|symbols|classes)\b/iu],
  ['fast_stat', /文件(?:的)?(?:大小|行数|属性|元数据|哈希|校验和)|(?:文件|源码).{0,12}多少行|\b(?:file (?:size|metadata|checksum|hash)|line counts?|how many lines)\b/iu],
  ['fast_ast_search', /(?:搜索|查找|匹配|检索).{0,24}(?:\bast\b|语法树|语法模式)|(?:\bast\b|语法树).{0,16}(?:搜索|匹配|检索)|\b(?:ast[- ]grep|ast search|syntax pattern|structural search)\b/iu],
  ['fast_read_table', /(?:读取|预览|查看|读表|列出|\b(?:read|preview|show|load)\b).{0,60}\b[ct]sv\b|\b[ct]sv\b.{0,32}(?:表头|前.{0,4}行|读取|预览|\b(?:headers?|rows?|preview)\b)/iu],
] as const satisfies ReadonlyArray<readonly [Tool, RegExp]>

export type ReadHint = (typeof readHints)[number][0]

function isAnalysis(text: string): boolean {
  return /(?:表格|数据表|大表|电子表|[ct]sv|excel|xlsx|parquet|spreadsheet|\btable\b)/iu.test(text)
    && /分析|汇总|统计|分组|平均|求和|\b(?:analy[sz]e|analysis|aggregate|group by|sum|average|totals?)\b/iu.test(text)
}

function readMatches(text: string): ReadHint[] {
  return readHints.filter(([name, pattern]) => pattern.test(text)
    && !(name === 'fast_read_table' && isAnalysis(text))).map(([name]) => name)
}

// Only direct requests can temporarily reveal a read schema. No file access or
// tool execution happens here. Keep quoted examples and attachment text out.
export function suggestedReads(input: string): ReadHint[] {
  const text = input.slice(0, 2048)
    .replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)|<attachment\b[\s\S]*?(?:<\/attachment>|$)|\[(?:file|office|image) attachment\b[^\]]*\]?/giu, '\n')
    .replace(/^[ \t]*>.*$/gmu, '').trim()
  if (!text || /翻译|\btranslate\b/iu.test(text)) return []
  const requests = text.split(/[，。！？；,;!?\n]/u).filter(part =>
    !/不要|别(?:用|看|读|查|列|分析|展示)|无需|不必|不用|禁止|请勿|\b(?:avoid|without|do not|don't|never)\b/iu.test(part))
  // A separate analysis request must not suppress a CSV preview.
  const names = new Set(requests.flatMap(readMatches))
  return readHints.map(([name]) => name).filter(name => names.has(name)).slice(0, 2)
}

export function discoverTools(input: string, list: boolean, catalog: Catalog): Tool[] {
  const query = input.trim().toLowerCase()
  if (!query) return list ? [...SPECIALIZED_TOOLS] : []
  if (query === '*' || query === 'all') return [...SPECIALIZED_TOOLS]
  if (query.startsWith('select:')) return SPECIALIZED_TOOLS.filter(name => name === query.slice(7).trim())
  const text = query.slice(0, 2048)
  const tokens = text.split(/[\s,，、;；]+/u).filter(Boolean)
  if (!tokens.length) return []
  const named = SPECIALIZED_TOOLS.filter(name => tokens.includes(name))
  if (named.length) return named

  // A request for rows should not match "read" inside "spreadsheet"
  // or the preview capability in the analysis tool's description.
  if (!isAnalysis(text) && (readMatches(text).includes('fast_read_table')
    || /^(?:read|preview|show|load)\s+(?:a\s+)?table$/u.test(text))) return ['fast_read_table']

  // Preserve keyword lookup, including exact catalog terms and listing order.
  const matched = SPECIALIZED_TOOLS.filter(name => {
    const item = catalog[name]
    // Every tool starts with fast_, which otherwise makes "ast" match the entire catalog.
    const searchable = (name + ' ' + item.description + ' ' + item.keywords).toLowerCase().replace(/\bfast_/gu, '')
    return tokens.every(word => word.startsWith('fast_') ? name.startsWith(word) : searchable.includes(word))
  })
  if (matched.length) return matched
  if (isAnalysis(text)) return ['fast_analyze_table']
  if (/批量替换|跨文件替换|\bbulk replace\b/u.test(text)) return ['fast_replace']
  if (/语法树改写|结构化重写|\bast rewrite\b/u.test(text)) return ['fast_ast_rewrite']
  if (/预览差异|对比修改|\bpreview diff\b/u.test(text)) return ['fast_diff']
  if (/结果分页|读取缓存|\bpage results\b/u.test(text)) return ['fast_result']
  return readMatches(text)
}
