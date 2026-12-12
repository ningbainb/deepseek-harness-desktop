import type { ChatNode, ChatSnapshot, ToolCallBlock, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { isMcpAppDescriptor, type McpAppDescriptor } from '../core/mcp-apps.ts'
import { isArtifactRecord, type ArtifactRecord } from '../core/types.ts'
import { FILE_ORGANIZER_APPLY_TOOL, readFileOrganizationResult, type FileOrganizationResult } from '../core/file-organizer-undo.ts'
import { isWordDocumentDraft, type WordDocumentDraft } from '../core/word-document.ts'
import { normalizeWorkbookDraft, type WorkbookDraft } from '../core/office-drafts.ts'
import { privateAppCardData, PRIVATE_APP_TOOL, type PrivateAppCardData } from '../core/private-app.ts'
import { readUtilityDelivery, UTILITY_FILE_TOOL, type UtilityFile } from '../core/utility-download.ts'
import {
  CHAT_ARTIFACTS_DOCX_TOOL_NAME,
  CHAT_ARTIFACTS_PATCH_TOOL_NAME,
  CHAT_ARTIFACTS_TOOL_NAME,
  CHAT_ARTIFACTS_XLSX_TOOL_NAME,
} from '../invariant.ts'

export const artifactVersion = (record: ArtifactRecord) => record.version ?? 1

const records = new WeakMap<object, ArtifactRecord | null>()
const wordDrafts = new WeakMap<object, WordDocumentDraft | null>()

function readRecord(block: ToolResultNode): ArtifactRecord | undefined {
  const knownTool = block.name === CHAT_ARTIFACTS_TOOL_NAME || block.name === CHAT_ARTIFACTS_PATCH_TOOL_NAME
  const orphanedResult = block.name === '' && block.call === null
  if (block.isError || (!knownTool && !orphanedResult)) return undefined
  const meta = block.meta
  if (typeof meta !== 'object' || !meta) return undefined
  if (!records.has(meta)) records.set(meta, isArtifactRecord(meta) ? meta : null)
  return records.get(meta) ?? undefined
}

function readWordDraft(block: ToolResultNode): WordDocumentDraft | undefined {
  const meta = block.meta
  if (block.isError || block.name !== CHAT_ARTIFACTS_DOCX_TOOL_NAME || typeof meta !== 'object' || meta === null) return undefined
  if (!wordDrafts.has(meta)) wordDrafts.set(meta, isWordDocumentDraft(meta) ? meta : null)
  return wordDrafts.get(meta) ?? undefined
}

function readOrganization(block: ToolResultNode): FileOrganizationResult | undefined {
  if (block.isError || block.name !== FILE_ORGANIZER_APPLY_TOOL) return
  if (block.meta !== undefined) return readFileOrganizationResult(block.meta)
  // Earlier organizer results stored the same envelope as a single text block.
  const legacy = block.content?.length === 1 ? block.content[0] : undefined
  if (legacy?.type !== 'text' || legacy.text.length > 128) return
  try { return readFileOrganizationResult(JSON.parse(legacy.text)) } catch { return undefined }
}

export interface ArtifactAtTurn {
  record: ArtifactRecord
  callId: string
  seq: number
  turn: number
}
export interface WordDocumentAtTurn {
  callId: string
  draft: WordDocumentDraft
}
export interface OfficeDraftAtTurn {
  draft: WorkbookDraft
  callId: string
}
export interface UtilityFilesAtTurn {
  seq: number
  files: readonly UtilityFile[]
}
const officeDraftsByMeta = new WeakMap<object, WorkbookDraft | null>()

function readOfficeDraft(block: ToolResultNode): WorkbookDraft | undefined {
  const meta = block.meta
  if (block.isError || block.name !== CHAT_ARTIFACTS_XLSX_TOOL_NAME || typeof meta !== 'object' || meta === null) return undefined
  if (!officeDraftsByMeta.has(meta)) {
    try {
      officeDraftsByMeta.set(meta, normalizeWorkbookDraft(meta))
    } catch {
      officeDraftsByMeta.set(meta, null)
    }
  }
  return officeDraftsByMeta.get(meta) ?? undefined
}

interface ArtifactTranscript {
  tails: ReadonlyMap<number, readonly ArtifactAtTurn[]>
  documents: ReadonlyMap<number, readonly WordDocumentAtTurn[]>
  officeDrafts: ReadonlyMap<number, readonly OfficeDraftAtTurn[]>
  fileOrganizations: ReadonlyMap<number, readonly FileOrganizationResult[]>
  utilityFiles: ReadonlyMap<number, readonly UtilityFilesAtTurn[]>
  mcpAppTails: ReadonlyMap<number, readonly McpAppDescriptor[]>
  privateApps: ReadonlyMap<number, readonly PrivateAppCardData[]>
  history: ReadonlyMap<string, readonly ArtifactAtTurn[]>
  pinnedCalls: ReadonlyMap<string, ArtifactAtTurn>
}
const indexes = new WeakMap<ChatSnapshot, ArtifactTranscript>()

// Multiple draft rows can share one app revision. Give each proposal a
// stable identity without using its cell contents in the React key.
export function privateAppEntryKey(app: PrivateAppCardData): string {
  return app.draft ? app.appId + '/' + app.draft.key : app.appId
}

export function artifactTranscript(snapshot: ChatSnapshot): ArtifactTranscript {
  const cached = indexes.get(snapshot)
  if (cached) return cached

  const completed = new Set<number>()
  const ordered: ArtifactAtTurn[] = []
  const documents = new Map<number, WordDocumentAtTurn[]>()
  const officeDrafts = new Map<number, OfficeDraftAtTurn[]>()
  const fileOrganizations = new Map<number, FileOrganizationResult[]>()
  const utilityFiles = new Map<number, UtilityFilesAtTurn[]>()
  const mcpAppTails = new Map<number, McpAppDescriptor[]>()
  const privateApps = new Map<number, Map<string, PrivateAppCardData>>()
  const visit = (block: ToolCallBlock, turn: number) => {
    if (!('kind' in block)) return
    const record = readRecord(block)
    if (record) ordered.push({ record, turn, seq: block.seq, callId: block.callId })
    const draft = readWordDraft(block)
    if (draft) {
      const turnDocuments = documents.get(turn) ?? []
      if (!turnDocuments.some(entry => entry.callId === block.callId)) turnDocuments.push({ callId: block.callId, draft })
      documents.set(turn, turnDocuments)
    }
    const office = readOfficeDraft(block)
    if (office) {
      const drafts = officeDrafts.get(turn) ?? []
      if (!drafts.some(entry => entry.callId === block.callId)) drafts.push({ callId: block.callId, draft: office })
      officeDrafts.set(turn, drafts)
    }
    const organization = readOrganization(block)
    if (organization) {
      const results = fileOrganizations.get(turn) ?? []
      if (!results.some(result => result.id === organization.id)) results.push(organization)
      fileOrganizations.set(turn, results)
    }
    if (!block.isError && block.name === UTILITY_FILE_TOOL) {
      const delivery = readUtilityDelivery(block.meta)
      if (delivery) {
        const files = utilityFiles.get(turn) ?? []
        if (!files.some(entry => entry.seq === block.seq)) files.push({ seq: block.seq, files: delivery.files })
        utilityFiles.set(turn, files)
      }
    }
    const app = block.meta
    if (!block.isError && block.name.startsWith('mcp__') && isMcpAppDescriptor(app)) {
      const apps = mcpAppTails.get(turn) ?? []
      if (!apps.some(entry => entry.handle === app.handle)) apps.push(app)
      mcpAppTails.set(turn, apps)
    }
    if (!block.isError && block.name === PRIVATE_APP_TOOL) {
      const value = privateAppCardData(block.meta)
      if (value) {
        const apps = privateApps.get(turn) ?? new Map<string, PrivateAppCardData>()
        const key = privateAppEntryKey(value)
        const previous = apps.get(key)
        if (!previous || value.revision >= previous.revision) apps.set(key, value)
        privateApps.set(turn, apps)
      }
    }
    for (const child of block.subCalls) visit(child, turn)
  }

  for (const node of snapshot.nodes.values()) {
    const location = node.location
    if (location.kind !== 'turn' && location.kind !== 'step') continue
    if (node.kind === 'turn-tail' && location.turn.status === 'closed') completed.add(location.turn.turn)
    if (node.kind === 'tool-call') visit((node as ChatNode<'tool-call'>).data.root, location.turn.turn)
  }
  for (const turn of documents.keys()) if (!completed.has(turn)) documents.delete(turn)
  for (const turn of officeDrafts.keys()) if (!completed.has(turn)) officeDrafts.delete(turn)
  for (const turn of fileOrganizations.keys()) if (!completed.has(turn)) fileOrganizations.delete(turn)
  for (const turn of utilityFiles.keys()) if (!completed.has(turn)) utilityFiles.delete(turn)
  ordered.sort((a, b) => a.seq - b.seq)
  const byTurn = new Map<number, Map<string, ArtifactAtTurn>>()
  const history = new Map<string, ArtifactAtTurn[]>()
  for (const artifact of ordered) {
    const id = artifact.record.artifactId
    const entries = history.get(id) ?? []
    entries.push(artifact)
    history.set(id, entries)
    if (!completed.has(artifact.turn)) continue
    const latest = byTurn.get(artifact.turn) ?? new Map()
    latest.set(id, artifact)
    byTurn.set(artifact.turn, latest)
  }

  const pinnedCalls = new Map<string, ArtifactAtTurn>()
  for (const entry of ordered) {
    const pinned = byTurn.get(entry.turn)?.get(entry.record.artifactId)
    if (pinned) pinnedCalls.set(entry.callId, pinned)
  }
  const tails = new Map([...byTurn].map(([turn, latest]) => [turn, [...latest.values()]]))
  const privateAppTails = new Map([...privateApps].map(([turn, apps]) => [turn, [...apps.values()]]))
  const result = { tails, documents, officeDrafts, fileOrganizations, utilityFiles, history, pinnedCalls, mcpAppTails, privateApps: privateAppTails }
  indexes.set(snapshot, result)
  return result
}

export function artifactAnchor(turn: number, id: string): string {
  return 'dsh-artifact-' + turn + '-' + id
}

export function sameArtifactEntries(a: readonly ArtifactAtTurn[], b: readonly ArtifactAtTurn[]): boolean {
  return a.length === b.length && a.every((item, index) => item.record === b[index]?.record && item.seq === b[index]?.seq)
}
