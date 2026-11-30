function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** CUA indexes are local to one window snapshot. Validate the native text and its independently typed identity. */
export function verifiedWindowText(text: string, value: unknown): string | undefined {
  const header = /^window_id=([1-9]\d{0,15}) pid=([1-9]\d{0,9}) elements=\d{1,8}(\r?\n|$)/u.exec(text)
  if (!header || /\nwindow_id=/u.test(text) || !record(value) || !record(value.structuredContent)) return
  // A model without vision may receive a text fallback for an underlying mixed MCP response.
  if (Array.isArray(value.content) && value.content.some(block => !record(block) || block.type !== 'text')) return
  const { window_id, pid, snapshot_id } = value.structuredContent
  if (!Number.isSafeInteger(window_id) || !Number.isSafeInteger(pid) || String(window_id) !== header[1]
    || String(pid) !== header[2] || typeof snapshot_id !== 'string' || !/^s[0-9a-f]{8}$/u.test(snapshot_id) || snapshot_id.length !== 9) return
  const newline = header[3] || '\n'
  const existing = text.indexOf('\nsnapshot_id=')
  if (existing >= 0) {
    const next = header[0].length, expected = 'snapshot_id=' + snapshot_id
    return existing === next - 1 && (text.slice(next) === expected || text.startsWith(expected + newline, next))
      && text.indexOf('\nsnapshot_id=', next) < 0 ? text : undefined
  }
  const endOfHeader = header[0].length - header[3].length
  return text.slice(0, endOfHeader) + newline + 'snapshot_id=' + snapshot_id + text.slice(endOfHeader)
}

export function addWindowSnapshotId(text: string, value: unknown): string {
  return verifiedWindowText(text, value) ?? text
}
