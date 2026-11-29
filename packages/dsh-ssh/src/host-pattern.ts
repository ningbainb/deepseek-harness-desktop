/** OpenSSH Host patterns support star, question mark, and exclusion by !. */
export function matchesHostPatterns(patterns: string[], matches: (pattern: string) => boolean): boolean {
  let matched = false
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matches(pattern.slice(1))) return false
    } else if (matches(pattern)) matched = true
  }
  return matched
}

export function matchesHostGlob(pattern: string, host: string): boolean {
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern.toLowerCase() === host.toLowerCase()
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + escaped + '$', 'i').test(host)
}
