import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { APP_ENTRY_LIMIT, type PrivateAppCardData } from '../core/private-app.ts'
import {
  TABLE_FIELD_LIMIT, newRowKey, tableCells, tableFields, tableTotal, tableTypes,
  type TableBatch, type TableCells, type TableDraft, type TableField, type TableRow, type TableVersion,
} from '../core/private-table.ts'
import { previewTablePaste } from '../core/table-paste.ts'
import type { ChatArtifactsKey } from './locales.ts'
import css from './artifact.module.css'

export type RowChange = { key: string; value?: TableCells; expected: string | null }
type Props = {
  app: PrivateAppCardData
  fields: TableField[]
  rows: TableRow[]
  draft?: TableDraft
  disabled: boolean
  onChange: (change: RowChange, done: (revision: string | null) => void) => void
  onFields: (fields: TableField[], revision: number, done: () => void) => void
  onBatch: (batch: TableBatch, done: (versions: TableVersion[]) => void) => void
  t: (key: ChatArtifactsKey) => string
}
const pageSize = 8

// Old records may predate this field. An untouched mixed checkbox is missing,
// not an explicit "no". The browser clears indeterminate on the first click.
function CheckCell({ name, value, disabled }: { name: string; value: TableCells[string] | undefined; disabled: boolean }) {
  const box = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = value === undefined
  }, [value])
  return <input ref={box} name={name} type="checkbox" disabled={disabled} defaultChecked={value === true} />
}

function FieldEditor({ app, fields, disabled, onFields, t, close }: Pick<Props, 'app' | 'fields' | 'disabled' | 'onFields' | 't'> & { close: () => void }) {
  const [revision, setRevision] = useState(app.revision)
  const [names, setNames] = useState<Record<string, string>>({})
  const [added, setAdded] = useState<TableField[]>([])
  const [invalid, setInvalid] = useState(false)
  const conflict = revision !== app.revision
  // Apply only edited labels by stable ID. A concurrent update can add,
  // rename or reorder other fields without discarding the user's draft.
  const proposed = [...fields.map(field => ({ ...field, label: names[field.id] ?? field.label })), ...added]
  const changed = added.length > 0 || fields.some((field, i) => proposed[i].label.trim() !== field.label)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changed || conflict || disabled) return
    let next: TableField[]
    try { next = tableFields(proposed) }
    catch { setInvalid(true); return }
    onFields(next, revision, close)
  }

  function update(id: string, patch: Partial<Pick<TableField, 'label' | 'type'>>) {
    setAdded(previous => previous.map(field => field.id === id ? { ...field, ...patch } : field))
  }

  return <form className={css.fieldEditor} data-private-unsaved={changed || undefined}
    onSubmit={submit} onInput={() => setInvalid(false)} aria-label={t('private.editFields')}>
    {proposed.map(({ id, type, label }, index) => {
      const saved = fields[index]
      return <div className={css.fieldLine} key={id}>
        <input required maxLength={40} disabled={disabled} autoFocus={!saved} value={label}
          aria-label={t('private.fieldName') + ' ' + (index + 1)} placeholder={t('private.fieldName')}
          onChange={event => {
            const value = event.currentTarget.value
            if (saved) setNames({ ...names, [id]: value })
            else update(id, { label: value })
          }} />
        {saved ? <span>{t(`private.type.${type}`)}</span> : <>
          <select disabled={disabled} aria-label={t('private.fieldType') + ' ' + (index + 1)} value={type}
            onChange={event => update(id, { type: event.currentTarget.value as TableField['type'] })}>
            {tableTypes.map(kind => <option key={kind} value={kind}>{t(`private.type.${kind}`)}</option>)}
          </select>
          <button type="button" className={css.actionButton} disabled={disabled}
            onClick={() => { setAdded(added.filter(field => field.id !== id)); setInvalid(false) }}>{t('private.dropNew')}</button>
        </>}
        {conflict && saved && label !== saved.label && <span>{t('private.currentLabel')} {saved.label}</span>}
      </div>
    })}
    <div className={css.privateControls}>
      <button type="button" className={css.actionButton} disabled={disabled || proposed.length >= TABLE_FIELD_LIMIT}
        onClick={() => setAdded([...added, { id: 'col_' + crypto.randomUUID().slice(0, 8), label: '', type: 'text' }])}>{t('private.addField')}</button>
      <button type="submit" className={css.actionButton} disabled={disabled || !changed || conflict}>{t('private.saveFields')}</button>
      <button type="button" className={css.actionButton} disabled={disabled} onClick={close}>{t('private.cancel')}</button>
    </div>
    {conflict && <div className={css.privateControls} role="status">
      {t('private.fieldsConflict')}
      <button type="button" className={css.actionButton} disabled={disabled}
        onClick={() => setRevision(app.revision)}>{t('private.fieldsReviewed')}</button>
    </div>}
    {invalid && <p role="alert">{t('private.invalidFields')}</p>}
  </form>
}

function PasteRows({ fields, app, rows, disabled, onBatch, t, close }: Pick<Props, 'fields' | 'app' | 'rows' | 'disabled' | 'onBatch' | 't'> & { close: () => void }) {
  const [text, setText] = useState('')
  const [header, setHeader] = useState<boolean>()
  const [version, setVersion] = useState(app.revision)
  // A retry uses the same keys. Descending suffixes preserve spreadsheet order.
  const [prefix] = useState(() => newRowKey(crypto.randomUUID()).slice(0, -3))
  const remaining = APP_ENTRY_LIMIT - rows.length
  const preview = useMemo(() => previewTablePaste(text, fields, remaining, header), [text, fields, remaining, header])
  const conflict = version !== app.revision
  const sample = preview.rows[0]
  function append() {
    if (disabled || !sample || conflict) return
    const entries = preview.rows.map((value, index) => ({
      key: prefix + (APP_ENTRY_LIMIT - index).toString(16).padStart(3, '0'), value,
    }))
    onBatch({ operation: 'append', entries }, close)
  }
  return <section className={css.fieldEditor} data-private-unsaved={!!text.trim() || undefined} aria-label={t('private.paste')}>
    <p className={css.privateHint}>{t('private.pasteHint')}</p>
    <textarea rows={4} aria-label={t('private.paste')} value={text} disabled={disabled} autoFocus autoComplete="off" spellCheck={false}
      onChange={event => setText(event.currentTarget.value)} onPaste={event => event.stopPropagation()} />
    <div className={css.privateControls}>
      <label><input type="checkbox" disabled={disabled} checked={preview.header}
        onChange={event => setHeader(event.currentTarget.checked)} />{t('private.header')}</label>
      <output>{t('private.records').replace('{count}', String(preview.total))}</output>
    </div>
    {preview.issue && <p role="alert">{t(preview.issue === 'header' ? 'private.headerError' : 'private.capacity').replace('{count}', String(remaining))}</p>}
    {preview.errors.length > 0 && <p role="alert">{t('private.rowErrors')} {preview.errors.join(', ')}</p>}
    {sample && <p className={css.privateHint}>{t('private.firstRow')} {preview.columns.map(({ id, label }) => {
      const value = sample[id]
      return label + ' · ' + (typeof value === 'boolean' ? t(value ? 'private.yes' : 'private.no') : value ?? '-')
    }).join(' / ')}</p>}
    <div className={css.privateControls}>
      {conflict && <><span role="status">{t('private.fieldsConflict')}</span>
        <button type="button" className={css.actionButton} disabled={disabled} onClick={() => setVersion(app.revision)}>{t('private.fieldsReviewed')}</button></>}
      <button type="button" className={css.actionButton} disabled={disabled || !sample || conflict} onClick={append}>{t('private.confirmPaste')}</button>
      <button type="button" className={css.actionButton} disabled={disabled} onClick={close}>{t('private.cancel')}</button>
    </div>
  </section>
}

export function PrivateTable({ app, fields, rows, draft, disabled, onChange, onFields, onBatch, t }: Props) {
  const [editingFields, setEditingFields] = useState(false)
  const [pasting, setPasting] = useState(false)
  const [batchUndo, setBatchUndo] = useState<TableVersion[]>()
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState<TableRow>()
  const [switchKey, setSwitchKey] = useState<string>()
  const [changed, setChanged] = useState(false)
  const [ignored, setIgnored] = useState<string>()
  const [undo, setUndo] = useState<RowChange>()
  const [invalid, setInvalid] = useState(false)
  const [copied, setCopied] = useState<number>()
  const form = useRef<HTMLFormElement>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  const view = useMemo(() => {
    const term = query.trim().toLowerCase()
    const matches = term ? rows.filter(row => Object.values(row.value).some(cell =>
      typeof cell === 'string' && cell.toLowerCase().includes(term))) : rows
    const totals = fields.filter(field => field.type === 'number').map(field => ({
      ...field, total: tableTotal(matches, field.id),
    }))
    return { matches, totals }
  }, [rows, query, fields])
  const count = view.matches.length
  const pages = Math.ceil(count / pageSize)
  const current = Math.max(0, Math.min(page, pages - 1))
  const visible = view.matches.slice(current * pageSize, (current + 1) * pageSize)
  const proposal = draft && draft.key !== ignored && !rows.some(row => row.key === draft.key) ? draft : undefined
  const source = editing ?? proposal
  const switchRow = switchKey && rows.find(row => row.key === switchKey)
  const full = !editing && rows.length >= APP_ENTRY_LIMIT
  const stale = editing && !rows.some(row => row.key === editing.key && row.revision === editing.revision)
  const canUndo = undo && (rows.find(row => row.key === undo.key)?.revision ?? null) === undo.expected
  const canUndoBatch = useMemo(() => {
    if (!batchUndo) return false
    const versions = new Map(rows.map(row => [row.key, row.revision]))
    return batchUndo.every(row => versions.get(row.key) === row.revision)
  }, [rows, batchUndo])

  function trackEdit(event: FormEvent<HTMLFormElement>) {
    const cells = event.currentTarget.elements
    setChanged(fields.some(({ id, type }) => {
      const cell = cells.namedItem('cell-' + id)
      if (cell instanceof HTMLInputElement && type === 'check') {
        return (cell.indeterminate ? undefined : cell.checked) !== (source ? source.value[id] : false)
      }
      return (cell instanceof HTMLInputElement || cell instanceof HTMLTextAreaElement)
        && (cell.validity.badInput || cell.value !== cell.defaultValue)
    }))
    setSwitchKey(undefined)
    setInvalid(false)
  }

  function resetEdit(row?: TableRow) {
    setChanged(false)
    setSwitchKey(undefined)
    setEditing(row)
    setInvalid(false)
  }

  function focusForm() {
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('input, textarea')?.focus())
  }

  function startEdit(row: TableRow) {
    if (editing?.key === row.key && editing.revision === row.revision) setSwitchKey(undefined)
    else if (changed) {
      setSwitchKey(row.key)
      return
    } else resetEdit(row)
    focusForm()
  }

  function commit(change: RowChange, revert = false) {
    const previous = rows.find(row => row.key === change.key)
    onChange(change, revision => {
      setBatchUndo(undefined)
      setUndo(revert ? undefined : { key: change.key, expected: revision, value: previous?.value })
      if (proposal?.key === change.key) setIgnored(change.key)
      if (editing?.key === change.key || (change.value && !previous && !revert)) resetEdit()
      if (change.value && !previous && !revert) {
        form.current?.reset()
        setQuery('')
        setPage(0)
      }
      setInvalid(false)
    })
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (stale || disabled || full) return
    const input: TableCells = {}
    for (const { id, type } of fields) {
      const cell = event.currentTarget.elements.namedItem('cell-' + id)
      if (cell instanceof HTMLInputElement && type === 'check') {
        if (!cell.indeterminate) input[id] = cell.checked
      } else if (cell instanceof HTMLInputElement || cell instanceof HTMLTextAreaElement) {
        input[id] = cell.value
      } else {
        setInvalid(true)
        return
      }
    }
    if (!editing && fields.some(field => field.type !== 'check') && !Object.values(input).some(value =>
      value === true || typeof value === 'string' && value.trim())) {
      setInvalid(true)
      return
    }
    let value: TableCells
    try { value = tableCells(fields, input) }
    catch { setInvalid(true); return }
    commit({ key: source?.key ?? newRowKey(crypto.randomUUID()), value, expected: editing?.revision ?? null })
  }

  // Only the user-selected design goes to the clipboard. Exclude records, drafts and instructions.
  const design = JSON.stringify({ appId: app.appId, revision: app.revision, kind: app.kind, title: app.title, fields })
  async function copyDesign() {
    try { await navigator.clipboard.writeText(design); setCopied(app.revision) }
    catch { ref.current?.focus(); ref.current?.select() }
  }

  return <div className={css.privateTable} data-private-table="">
    {!editing && proposal && <p>{t('private.reviewDraft')}</p>}
    <form key={editing ? editing.key + '/' + editing.revision : proposal?.key ?? 'new'} ref={form}
      data-private-unsaved={changed || undefined} onSubmit={save} onInput={trackEdit}>
      <div className={css.tableFields}>
        {fields.map(({ id, label, type }) => <label key={id}>
          <span>{label}</span>
          {type === 'check' ? <CheckCell name={'cell-' + id} disabled={disabled} value={source ? source.value[id] : false} />
            : type === 'text' ? <textarea name={'cell-' + id} disabled={disabled} defaultValue={String(source?.value[id] ?? '')}
              rows={Math.min(4, String(source?.value[id] ?? '').split('\n').length)} onPaste={event => event.stopPropagation()} />
            : <input name={'cell-' + id} disabled={disabled} type={type} defaultValue={String(source?.value[id] ?? '')}
              maxLength={250} step={type === 'number' ? '0.01' : undefined} />}
        </label>)}
      </div>
      <div className={css.privateControls}>
        <button className={css.actionButton} type="submit" disabled={disabled || stale || full}>
          {t(editing ? 'private.save' : proposal ? 'private.acceptDraft' : 'private.add')}
        </button>
        {source && <button className={css.actionButton} type="button" disabled={disabled} onClick={() => {
          if (!editing) setIgnored(source.key)
          resetEdit()
        }}>{t(editing ? 'private.cancel' : 'private.skipDraft')}</button>}
        {undo && canUndo && <button className={css.actionButton} type="button" disabled={disabled}
          onClick={() => commit(undo, true)}>{t('private.undo')}</button>}
        {batchUndo && (canUndoBatch ? <button className={css.actionButton} type="button" disabled={disabled}
          onClick={() => onBatch({ operation: 'undo', entries: batchUndo }, () => setBatchUndo(undefined))}>{t('private.undoPaste')}</button>
          : <span role="status">{t('private.pasteConflict')}</span>)}
        <button className={css.actionButton} type="button" disabled={disabled || editingFields || pasting} aria-expanded={editingFields}
          onClick={() => setEditingFields(true)}>{t('private.editFields')}</button>
        <button className={css.actionButton} type="button" disabled={disabled || editingFields || pasting} aria-expanded={pasting}
          onClick={() => setPasting(true)}>{t('private.paste')}</button>
        {(invalid || full || stale) && <span role="status">{t(full ? 'private.full' : stale ? 'private.stale' : 'private.invalid')}</span>}
      </div>
    </form>
    {switchRow && <div className={css.privateControls} role="alert">
      <span>{t('private.unsavedRow')}</span>
      <button className={css.actionButton} type="button" disabled={disabled} autoFocus
        onClick={() => { setSwitchKey(undefined); focusForm() }}>{t('private.keepEditing')}</button>
      <button className={css.actionButton} type="button" disabled={disabled}
        onClick={() => { resetEdit(switchRow); focusForm() }}>{t('private.discardAndSwitch')}</button>
    </div>}
    {editingFields && <FieldEditor app={app} fields={fields} disabled={disabled} t={t} onFields={onFields}
      close={() => setEditingFields(false)} />}
    {pasting && <PasteRows fields={fields} app={app} rows={rows} disabled={disabled} t={t} close={() => setPasting(false)}
      onBatch={(batch, done) => onBatch(batch, versions => {
        setUndo(undefined)
        setBatchUndo(versions)
        setQuery('')
        setPage(0)
        done(versions)
      })} />}
    {rows.length > 0 && <>
      <div className={css.privateControls}>
        <input type="search" value={query} placeholder={t('private.find')} aria-label={t('private.find')}
          onChange={event => { setQuery(event.currentTarget.value); setPage(0) }} />
        <output>{t('private.records').replace('{count}', String(count))}</output>
        {view.totals.map(field => <output key={field.id}>{field.label} {t('private.balance')} {field.total}</output>)}
      </div>
      {count > 0 && <div className={css.tableScroll}>
        <table aria-label={app.title}>
          <thead><tr>{fields.map(field => <th key={field.id} scope="col">{field.label}</th>)}<th scope="col">{t('private.actions')}</th></tr></thead>
          <tbody>{visible.map(row => <tr key={row.key}>
            {fields.map(({ id }) => {
              const cell = row.value[id]
              return <td key={id}>{typeof cell === 'boolean' ? t(cell ? 'private.yes' : 'private.no') : cell ?? '-'}</td>
            })}
            <td>
              <button className={css.actionButton} type="button" disabled={disabled} onClick={() => startEdit(row)}>{t('private.edit')}</button>
              <button className={css.actionButton} type="button" disabled={disabled}
                onClick={() => commit({ key: row.key, expected: row.revision })}>{t('private.remove')}</button>
            </td>
          </tr>)}</tbody>
        </table>
      </div>}
      {pages > 1 && <div className={css.privateControls}>
        <button type="button" className={css.actionButton} disabled={!current} onClick={() => setPage(current - 1)}>{t('private.prev')}</button>
        <span>{current + 1} / {pages}</span>
        <button type="button" className={css.actionButton} disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>{t('private.next')}</button>
      </div>}
    </>}
    <details onToggle={() => setCopied(undefined)}>
      <summary>{t('private.customize')}</summary>
      <p>{t('private.copyHint')}</p>
      <textarea ref={ref} readOnly rows={2} value={design} aria-label={t('private.design')} onFocus={event => event.currentTarget.select()} />
      <button className={css.actionButton} type="button" onClick={() => void copyDesign()}>{t(copied === app.revision ? 'private.copied' : 'private.design')}</button>
    </details>
  </div>
}
