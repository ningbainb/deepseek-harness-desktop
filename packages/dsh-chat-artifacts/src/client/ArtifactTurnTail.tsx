import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { ArtifactCard } from './ArtifactCard.tsx'
import { WordDocumentCard } from './WordDocumentCard.tsx'
import { OfficeDraftCard } from './OfficeDraftCard.tsx'
import { FileOrganizationUndoCard, nativeFileOrganizationUndo } from './FileOrganizationUndoCard.tsx'
import { McpAppCard } from './McpAppFrame.tsx'
import { PrivateAppCard } from './PrivateAppCard.tsx'
import { UtilityAttachmentCard } from './UtilityAttachmentCard.tsx'
import type { AppAdapterDirectory, AppRenderSlot } from './app-adapter.ts'
import type { PrivateAppCardData } from '../core/private-app.ts'
import type { McpAppDescriptor } from '../core/mcp-apps.ts'
import type { FileOrganizationResult } from '../core/file-organizer-undo.ts'
import { artifactAnchor, artifactTranscript, privateAppEntryKey, sameArtifactEntries, type ArtifactAtTurn, type OfficeDraftAtTurn, type UtilityFilesAtTurn, type WordDocumentAtTurn } from './artifact-transcript.ts'
import css from './artifact.module.css'

const empty: readonly ArtifactAtTurn[] = []
const noApps: readonly McpAppDescriptor[] = []
const noPrivateApps: readonly PrivateAppCardData[] = []
const noDocuments: readonly WordDocumentAtTurn[] = []
const noOfficeDrafts: readonly OfficeDraftAtTurn[] = []
const noFileOrganizations: readonly FileOrganizationResult[] = []
const noUtilityFiles: readonly UtilityFilesAtTurn[] = []

export function ArtifactTurnTail({ sessionId, turn, useChat, inputActions, t, adapters, renderSlot }: TailProps & { adapters: AppAdapterDirectory; renderSlot: AppRenderSlot }) {
  const entries = useChat(snapshot => artifactTranscript(snapshot).tails.get(turn.turn) ?? empty, sameArtifactEntries)
  const apps = useChat(snapshot => artifactTranscript(snapshot).mcpAppTails.get(turn.turn) ?? noApps,
    (a, b) => a.length === b.length && a.every((item, index) => item === b[index]))
  const privateApps = useChat(snapshot => artifactTranscript(snapshot).privateApps.get(turn.turn) ?? noPrivateApps,
    (a, b) => a.length === b.length && a.every((item, index) => item.appId === b[index]?.appId
      && item.revision === b[index]?.revision && item.draft?.key === b[index]?.draft?.key))
  const documents = useChat(snapshot => artifactTranscript(snapshot).documents.get(turn.turn) ?? noDocuments,
    (a, b) => a.length === b.length && a.every((item, index) => item.callId === b[index]?.callId && item.draft === b[index]?.draft))
  const officeDrafts = useChat(snapshot => artifactTranscript(snapshot).officeDrafts.get(turn.turn) ?? noOfficeDrafts,
    (a, b) => a.length === b.length && a.every((item, index) => item.callId === b[index]?.callId && item.draft === b[index]?.draft))
  const organizations = useChat(snapshot => artifactTranscript(snapshot).fileOrganizations.get(turn.turn) ?? noFileOrganizations,
    (a, b) => a.length === b.length && a.every((item, index) => item.id === b[index]?.id && item.moved === b[index]?.moved))
  const utility = useChat(snapshot => artifactTranscript(snapshot).utilityFiles.get(turn.turn) ?? noUtilityFiles,
    (a, b) => a.length === b.length && a.every((item, index) => item.seq === b[index]?.seq && item.files === b[index]?.files))
  const undo = nativeFileOrganizationUndo()
  return entries.length > 0 || apps.length > 0 || privateApps.length > 0 || documents.length > 0 || officeDrafts.length > 0
    || utility.length > 0 || undo && organizations.length > 0
    ? <div className={css.tail} data-artifact-turn-tail={turn.turn}>
    {entries.map(entry => <PinnedArtifact key={entry.record.artifactId} entry={entry} useChat={useChat} inputActions={inputActions} t={t} />)}
    {apps.map(app => <McpAppCard key={app.handle} app={app} t={t} inputActions={inputActions} adapters={adapters} renderSlot={renderSlot} />)}
    {privateApps.map(app => <PrivateAppCard key={privateAppEntryKey(app)} initial={app} t={t} />)}
    {documents.map(entry => <WordDocumentCard key={entry.callId} draft={entry.draft} t={t} />)}
    {officeDrafts.map(entry => <OfficeDraftCard key={entry.callId} entry={entry} t={t} />)}
    {utility.flatMap(({ seq, files }) => files.map((file, index) => <UtilityAttachmentCard key={seq + ':' + index}
      sessionId={sessionId} seq={seq} index={index} file={file} t={t} />))}
    {undo && organizations.map(result => <FileOrganizationUndoCard key={sessionId + ':' + result.id}
      sessionId={sessionId} result={result} undo={undo} t={t} />)}
  </div> : null
}

type TailProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'chat-artifacts'>

function PinnedArtifact({ entry, useChat, inputActions, t }: Pick<TailProps, 'useChat' | 'inputActions' | 't'> & { entry: ArtifactAtTurn }) {
  const artifacts = useChat(snapshot =>
    artifactTranscript(snapshot).history.get(entry.record.artifactId)?.filter(item => item.seq <= entry.seq) ?? empty,
  sameArtifactEntries)
  return <ArtifactCard artifact={entry.record} versions={artifacts.map(item => item.record)}
    anchor={artifactAnchor(entry.turn, entry.record.artifactId)} inputActions={inputActions} t={t} />
}
