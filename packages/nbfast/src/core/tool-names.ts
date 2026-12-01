export const RESIDENT_TOOLS = ['fast_read_files', 'fast_search', 'fast_edit_batch', 'fast_discover'] as const
export const SPECIALIZED_TOOLS = [
  'fast_stat', 'fast_diff', 'fast_replace', 'fast_read_table', 'fast_analyze_table', 'fast_result',
  'fast_outline', 'fast_ast_search', 'fast_ast_rewrite', 'fast_repo_map',
  'fast_find', 'fast_follow',
] as const
export const ALL_FAST_OPS_TOOLS = [...RESIDENT_TOOLS, ...SPECIALIZED_TOOLS] as const
