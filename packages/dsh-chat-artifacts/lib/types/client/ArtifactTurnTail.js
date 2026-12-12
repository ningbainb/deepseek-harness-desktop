import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { ArtifactCard } from "./ArtifactCard.js";
import { WordDocumentCard } from "./WordDocumentCard.js";
import { OfficeDraftCard } from "./OfficeDraftCard.js";
import { FileOrganizationUndoCard, nativeFileOrganizationUndo } from "./FileOrganizationUndoCard.js";
import { McpAppCard } from "./McpAppFrame.js";
import { PrivateAppCard } from "./PrivateAppCard.js";
import { UtilityAttachmentCard } from "./UtilityAttachmentCard.js";
import { artifactAnchor, artifactTranscript, privateAppEntryKey, sameArtifactEntries } from "./artifact-transcript.js";
import css from './artifact.module.css';
const empty = [];
const noApps = [];
const noPrivateApps = [];
const noDocuments = [];
const noOfficeDrafts = [];
const noFileOrganizations = [];
const noUtilityFiles = [];
export function ArtifactTurnTail({ sessionId, turn, useChat, inputActions, t, adapters, renderSlot }) {
    const entries = useChat(snapshot => artifactTranscript(snapshot).tails.get(turn.turn) ?? empty, sameArtifactEntries);
    const apps = useChat(snapshot => artifactTranscript(snapshot).mcpAppTails.get(turn.turn) ?? noApps, (a, b) => a.length === b.length && a.every((item, index) => item === b[index]));
    const privateApps = useChat(snapshot => artifactTranscript(snapshot).privateApps.get(turn.turn) ?? noPrivateApps, (a, b) => a.length === b.length && a.every((item, index) => item.appId === b[index]?.appId
        && item.revision === b[index]?.revision && item.draft?.key === b[index]?.draft?.key));
    const documents = useChat(snapshot => artifactTranscript(snapshot).documents.get(turn.turn) ?? noDocuments, (a, b) => a.length === b.length && a.every((item, index) => item.callId === b[index]?.callId && item.draft === b[index]?.draft));
    const officeDrafts = useChat(snapshot => artifactTranscript(snapshot).officeDrafts.get(turn.turn) ?? noOfficeDrafts, (a, b) => a.length === b.length && a.every((item, index) => item.callId === b[index]?.callId && item.draft === b[index]?.draft));
    const organizations = useChat(snapshot => artifactTranscript(snapshot).fileOrganizations.get(turn.turn) ?? noFileOrganizations, (a, b) => a.length === b.length && a.every((item, index) => item.id === b[index]?.id && item.moved === b[index]?.moved));
    const utility = useChat(snapshot => artifactTranscript(snapshot).utilityFiles.get(turn.turn) ?? noUtilityFiles, (a, b) => a.length === b.length && a.every((item, index) => item.seq === b[index]?.seq && item.files === b[index]?.files));
    const undo = nativeFileOrganizationUndo();
    return entries.length > 0 || apps.length > 0 || privateApps.length > 0 || documents.length > 0 || officeDrafts.length > 0
        || utility.length > 0 || undo && organizations.length > 0
        ? _jsxs("div", { className: css.tail, "data-artifact-turn-tail": turn.turn, children: [entries.map(entry => _jsx(PinnedArtifact, { entry: entry, useChat: useChat, inputActions: inputActions, t: t }, entry.record.artifactId)), apps.map(app => _jsx(McpAppCard, { app: app, t: t, inputActions: inputActions, adapters: adapters, renderSlot: renderSlot }, app.handle)), privateApps.map(app => _jsx(PrivateAppCard, { initial: app, t: t }, privateAppEntryKey(app))), documents.map(entry => _jsx(WordDocumentCard, { draft: entry.draft, t: t }, entry.callId)), officeDrafts.map(entry => _jsx(OfficeDraftCard, { entry: entry, t: t }, entry.callId)), utility.flatMap(({ seq, files }) => files.map((file, index) => _jsx(UtilityAttachmentCard, { sessionId: sessionId, seq: seq, index: index, file: file, t: t }, seq + ':' + index))), undo && organizations.map(result => _jsx(FileOrganizationUndoCard, { sessionId: sessionId, result: result, undo: undo, t: t }, sessionId + ':' + result.id))] }) : null;
}
function PinnedArtifact({ entry, useChat, inputActions, t }) {
    const artifacts = useChat(snapshot => artifactTranscript(snapshot).history.get(entry.record.artifactId)?.filter(item => item.seq <= entry.seq) ?? empty, sameArtifactEntries);
    return _jsx(ArtifactCard, { artifact: entry.record, versions: artifacts.map(item => item.record), anchor: artifactAnchor(entry.turn, entry.record.artifactId), inputActions: inputActions, t: t });
}
