function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** CUA indexes are local to one window snapshot. Copy only its verified public identifier to the native text. */
export function addWindowSnapshotId(text: string, value: unknown): string {
  const header = /^window_id=([1-9]\d{0,15}) pid=([1-9]\d{0,9}) elements=\d{1,8}(\r?\n|$)/u.exec(text)
  if (!header || /(?:^snapshot_id=|\nwindow_id=)/mu.test(text) || !record(value) || !record(value.structuredContent)) return text
  // A model without vision may receive a text fallback for an underlying mixed MCP response.
  if (Array.isArray(value.content) && value.content.some(block => !record(block) || block.type !== 'text')) return text
  const { window_id, pid, snapshot_id } = value.structuredContent
  if (!Number.isSafeInteger(window_id) || !Number.isSafeInteger(pid) || String(window_id) !== header[1]
    || String(pid) !== header[2] || typeof snapshot_id !== 'string' || !/^s[0-9a-f]{8}$/u.test(snapshot_id) || snapshot_id.length !== 9) return text
  const newline = header[3] || '\n'
  const endOfHeader = header[0].length - header[3].length
  return text.slice(0, endOfHeader) + newline + 'snapshot_id=' + snapshot_id + text.slice(endOfHeader)
}
