# dsh-memory

English | [中文](README.zh.md)

Owner-isolated local memory for DeepSeek Harness. Each principal has a separate SQLite database. Matching content enters model requests within bounded limits.

## What it does

- Personal preferences lists all, global, workspace or session memories, including expired items; expired items are excluded from retrieval.
- Reload reads local storage. Save, delete and confirmed replacements check item versions; conflicts preserve edits.
- Clearing current results confirms the count and deletes only reviewed items; other scopes and subsequently created items remain.
- Models search for L1 summaries, request one L2 record by ID and version, or suggest a memory. Confirm suggestions as new items or replacements within the same scope. Repeated suggestions coalesce and duplicate content is reported.
- Access memory through Personal preferences / Memory in the Dock, without a main conversation button. The memory page retains recently prepared context, match reasons, editing, deletion and session-only ignoring; collapsing preserves editing drafts. Tags, pinning and expiry expand on demand.
- Open **Memory and knowledge** to inspect the local index, select workspace sources, search owned conversation history, or ask for a pending observation from a completed turn.
- Press Ctrl+K to search history. Select a workspace to include its knowledge sources. On Desktop the same search also opens projects, conversations and Dock features. Use the arrow keys and Enter to select a result. The Drafts filter works locally on project and conversation names and never submits a history or knowledge search.

## Install

Mount through the desktop aggregate or this package's `cordis.patch.yml`, using official NPM SDKs and `dsh-user-scope`. Official runtime sources are not modified.

## Config

The `memory` settings contain `version: 1`, `enabled`, and optional `suggestAfterTurns`. Memory defaults to on and turn suggestions default to off. Saved choices take precedence. Turn suggestions select a bounded, user-authored observation for review. Global, workspace and session items restrict where they apply. Each principal can store up to 2,000 items, with up to 2,000 content characters and 10 tags per item. Automatic injection includes up to 5 L0 summaries of 96 characters each, within 1,600 characters for the serialized value. Model search returns up to 5 L1 summaries of 320 characters each. [Schema limits](src/core/schema.ts) [Recall limits](src/core/recall.ts)

## Security model

Model search uses direct user text from the current turn. Empty queries return no memory. The [local search engine](../dsh-local-search/README.md) supplies hybrid rankings and match explanations. Candidates are checked against the current owner snapshot and reauthorized before use. Prompt assembly uses available lexical results while optional semantic work runs in the background. A TypeScript BM25 fallback handles an unavailable derived index.

Pending suggestions normally stay in process memory. The optional local retention setting keeps up to 32 short automatic suggestions for seven days. Turning retention off clears that queue, and confirmation rechecks the originating turn. Model suggestions remain temporary until confirmed. Obvious credentials are rejected; content is excluded from logs, telemetry and diagnostics. Context records retain only item IDs, versions and match reasons and reauthorize reads; they do not record user query text.

The shared Worker commits `memories.v1.sqlite` transactions and imports valid legacy `memories.json` while preserving the original file. Invalid legacy JSON retains the original and attempts a `.corrupt` backup. Unreadable databases and future versions remain untouched. Prompt assembly uses a short-lived, bounded summary cache. An explicit L2 request checks the current record version, expiry and owner/session/workspace authorization.

The host-only Cordis `memorySync` service exports or imports a single global or workspace scope for the current desktop principal. Imports check scope, preserve newer local copies and skip IDs that the same owner's local store records as deleted. Deletion receipts live in the local store. Backups contain the selected active records. The caller controls the user's selection and encryption of the exported payload. [Sync contract](src/core/memory-sync.ts)

## Known limitations

Local files have no application-level encryption. The configured model provider receives the selected summaries and any explicitly requested L2 record. The panel reports context prepared during request construction, including whether an injected summary was truncated. Vector search requires an explicitly configured provider. Turn suggestions use direct user text and require the same confirmation as model proposals.

The local store records a source digest when you confirm an automatic suggestion or dismiss one from the retained queue. The decision stays effective when the same turn is replayed after a restart or a memory deletion.

Automatic suggestions look for direct requests and preferences. Questions about examples, Markdown quotes and fenced code are excluded from passive capture. You can still request a suggestion explicitly from the session.

Select a confirmed automatic session memory in Settings to see its verified source turn. The local reference identifies the saved version and remains available while the source is accessible. Editing or removing that version clears its reference.

Local memory review is off by default. It counts future confirmations of automatic suggestions and dismissals from the retained queue over the most recent 30 days. Pausing keeps the counts. Turning the feature off clears the review counts. This analysis runs locally without model requests.

Session ignoring affects subsequent retrieval and lasts only for this process; recent context and ignored sessions are each limited to 64 sessions. Workspace/session targets require authorized IDs. Legacy clients retain compatible APIs; the new management UI uses version checks and explicit deletion sets.

## Attribution

See [NOTICE.md](NOTICE.md) for the structured-observation reference.

## Agent workbench

The whale assistant can open the existing search palette. Prompt retrieval scans backward to the current turn before selecting direct user text. Project grants, review and deletion apply as usual.
