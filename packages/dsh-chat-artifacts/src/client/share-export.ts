import type { ReplayRow } from './share-transcript.ts'

export type ShareFormat = 'markdown' | 'html' | 'json' | 'portable'
export type ShareLabels = { title: string; timeline: string; data: string; row: (row: ReplayRow) => string }

const safeHtml = (value: string) => value.replace(/[&<>"']/gu, ch => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch
))

function formatLines(rows: readonly ReplayRow[], labels: ShareLabels): string {
  // Indented literal blocks prevent HTML, image trackers and executable Markdown links.
  return '# ' + labels.title + '\n\n' + rows.map(row => {
    const head = '## ' + labels.row(row) + ' · ' + new Date(row.time).toISOString()
    return head + '\n\n' + (row.text ?? '').split('\n').map(line => '    ' + line).join('\n')
  }).join('\n\n')
}

export function renderShare(rows: readonly ReplayRow[], format: ShareFormat, labels: ShareLabels) {
  const payload = JSON.stringify({ schema: 'dsh-visible-conversation', version: 1, events: rows }, null, 2)
  if (format === 'json') return { name: 'conversation.json', mime: 'application/json', content: payload }
  if (format === 'markdown') return { name: 'conversation.md', mime: 'text/markdown', content: formatLines(rows, labels) }
  const contents = rows.map(row => '<li><strong>' + safeHtml(labels.row(row)) + '</strong> <time>' +
    new Date(row.time).toISOString() + '</time>' + (row.text ? '<pre>' + safeHtml(row.text) + '</pre>' : '') + '</li>').join('\n')
  const portable = format === 'portable'
  const data = portable ? '<details><summary>' + safeHtml(labels.data) + '</summary><pre>' + safeHtml(payload) + '</pre></details>' : ''
  const content = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>' + safeHtml(labels.title) + '</title><style>html{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:54rem;margin:auto;padding:1rem}li{margin-block:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}time{font:small system-ui}</style></head><body><h1>' +
    safeHtml(labels.title) + '</h1><h2>' + safeHtml(labels.timeline) + '</h2><ol>' + contents + '</ol>' + data + '</body></html>'
  return { name: portable ? 'conversation.dsh-share.html' : 'conversation.html', mime: 'text/html', content }
}

