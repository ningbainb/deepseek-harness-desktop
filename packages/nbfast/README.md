# nbfast

English | [中文](README.zh.md)

## What it does

nbfast (`@ningbainb/nbfast`) provides token-efficient batch file reading (`fast_read_files`), unified workspace search (`fast_search`), SHA-256 CAS multi-edit (`fast_edit_batch`), progressive specialized tool discovery (`fast_discover`), RFC-4180 table reading, and bounded session result caching (`fast_result`).

Desktop integrations use `/api/nbfast` with the `x-nbfast: 1` header. Existing integrations using `/api/dsh-fast-ops` and `x-dsh-fast-ops: 1` share the same owner-only settings and cache. Upgrades reuse `dsh-fast-ops.settings.json` and the `fast-ops` profile entry.

With batching guidance and progressive disclosure enabled, direct local requests can reveal up to two read-only tools for the current turn. For example, asking for the project structure reveals `fast_repo_map`. No tool runs automatically. Explicit discovery remains available and supports Chinese and English phrases. The dock counts tool calls for this runtime, including failed attempts, excluding discovery and automatic reveals.

Pass `contextLines` to a grep search to get merged, line-numbered excerpts around the current page of matches. Each excerpt includes the revision of the file read by the search. Use it for a follow-up edit when the excerpt is sufficient. Results too large for the inline budget can be read from the returned `contextRef` using `fast_result`.

A batch reads and hashes each distinct file once. Only the requested line ranges are decoded. AST search returns source coordinates for the current page. When the native parser is unavailable, literal search counts each non-overlapping occurrence, including multiple occurrences on one line.

Spill references follow access order when the cache fills. If a structured result exceeds the 16 MiB cache capacity, the tool reports `result-exceeds-cache-capacity`. Request a narrower file range, table selection or search. Previously cached results remain available under the usual expiry and eviction rules.

A large glob page returns a path preview and a reference to the complete page. Read the reference with `fast_result` and use `nextOffset` for the following file page. Without a session cache, `nextOffset` resumes at the first undisclosed file. Search and table savings estimates count only the requested page, even if the cache retains more rows. In `fast_result`, an `equals` filter such as `{"matchLines":[5]}` compares JSON contents. Array order matters and object key order may differ.

## File tools and discovery

| **Tool** | **Usage and result contract** |
| --- | --- |
| `fast_discover` | Use `{"action":"list","query":"table"}` to browse without loading schemas. List with no query to see all specialized tools. A keyword, `select:<name>`, `all` or `*` activates matches for the requesting agent. English and Chinese keywords work. |
| `fast_find` | Find literal text. A complete scan with one matching line returns its located excerpt. Multiple matches return a compact file page and a reference. Continue with `nextOffset`. |
| `fast_follow` | Pass the page reference and zero-based index to read the selected hit, surrounding source lines, or narrower matches at the same revision. |
| `fast_read_files` | Request up to 32 ranges. Each returns its own revision, error or 1-based `nextOffset`. Set `preserveLineEndings: true` on a range when passing multiline text to an exact edit. The default view normalizes CRLF to LF. |
| `fast_search` | Glob or grep a relative file or directory. A grep window holds up to 2,000 matches. `nextOffset` resumes the search globally. A spilled window starts at `refOffset` and its reference starts at row zero. Check `complete` and `truncationReasons` before treating counts as final. |
| `fast_edit_batch` | Supply the observed `expectedRevision` and 1–100 unique, non-overlapping edits for one UTF-8 file. `dryRun: true` previews the changes. Invalid UTF-8 or a changed revision stops the write. |
| `fast_stat` | Stream byte size, line count and SHA-256 using bounded working memory. Directories, binary files and missing paths retain their own result shapes. A change detected during the scan returns `file-changed`. |
| `fast_diff` | Compare proposed text with a file. Distant replacements at aligned line numbers yield separate hunks. A line-ending-only change is identified explicitly. |
| `fast_replace` | Preview literal replacements in a file or directory. Inspect any `skippedPaths` and `truncationReasons`. Applying with `dryRun: false` rescans the files and checks the observed revisions at write time. |
| `fast_read_table` | Read CSV or TSV with column selection and zero-based row paging. UTF-8 BOMs, multiline quoted values and a final quoted empty record are supported. A spill retains the full ordered projection within the reference quota. |
| `fast_analyze_table` | Analyze a workspace UTF-8 CSV or TSV with a header and up to 100,000 data rows and 32 MiB. Preview the first 16 columns and request counts, sums, minimums, maximums, and averages for named columns, optionally grouped by one column. Empty and non-numeric cells are reported separately. Large summaries use a session-scoped result reference. |
| `fast_result` | Read, filter or project an immutable snapshot in its originating session. `equals` accepts up to 16 keys, `fields` up to 32 names. Use the returned raw row index for a field larger than the page budget. See the cursor example below. |

## From repository overview to a line of code

For a broad search, call the resident `fast_search({"mode":"grep","view":"find","pattern":"registerRoute"})` to get the file page immediately. Alternatively activate `fast_discover({"query":"select:fast_find"})`, then call `fast_find({"pattern":"registerRoute"})`. Each tuple contains the path, matching line count and first matching line number. A default page holds up to 48 files within the response budget. To select its second file, pass its `refId` and `index:1` to the automatically available `fast_follow`. Add `after:2` for original context or `view:"matches",pattern:"invoice"` to locate a narrower literal in the file. An index stays valid within its page. Use the new reference when switching pages. References are scoped to the session, principal, workspace and file revision. Repeat the search after expiry or a revision conflict. For oversized source, pass the returned `refId`, `rowIndex` and `field` to `fast_result` for exact chunked reading.

File selection respects root and nested `.gitignore` rules. It skips credential paths and symlinks. Hidden files are skipped in a directory scan by default. An explicit path can select an ordinary hidden file. Each reference identifies one result page. Check `complete` and `truncationReasons` when a limit or unreadable file affects coverage. Broad queries save tokens through smaller first pages and follow-up requests. Use `fast_read_files` directly for known paths and line ranges and the resident `fast_search` for a narrow one-off lookup.

For explicit revisions across the matching files, pass the following arguments to `fast_search`. Each matching file contributes its path, count of matching lines, first matching line number and SHA-256 revision from that read.

```json
{"mode":"grep","view":"files","pattern":"registerRoute","literal":true,"limit":30}
```

The overview pages by file. The zero-based `offset` and `nextOffset` address file groups, and a spilled page reference starts at local row zero. `totalMatches` counts matching lines. Three occurrences on one line count once. When `complete: false`, totals cover the observed scope. Each overview page scans eligible files to compute totals. A direct line search takes fewer steps when the file is already known or one match suffices.

For a selected file, pass its path and revision to `fast_search` with `view: "matches"`, using the `expectedRevision` argument. Each matching line yields up to 240 UTF-16 units of source around its first match. Line and column positions start at one. `endColumn` is exclusive and `textStartColumn` locates the excerpt within the original line. Omitting `view` keeps the original line-prefix preview.

For source text, pass `files: [{ path, offset: firstLine, limit: 8, expectedRevision: revision }]` to `fast_read_files` using values from the selected overview row. A changed source returns a revision conflict or read error so the caller can search again. For structural questions, pass the selected path to `fast_ast_search` to check a syntax pattern.

## Reading large fields

Use the usual `fast_result` action `page` to page rows, including `equals` filters and `fields` projections. If a row exceeds the byte budget, the response includes its original zero-based `rowIndex` and field name suggestions. Request one field from that same reference. For example, if the response reports row 3 and the field is `content`, send this request.

```json
{"action":"field","refId":"<returned refId>","rowIndex":3,"field":"content","maxBytes":16384}
```

Append each returned `text`. For the next call, keep the reference, row and field and pass the returned `nextStart` as `start`. Stop at `nextStart: null`. A cursor counts UTF-16 code units. `maxBytes` bounds the UTF-8 size of the JSON-encoded text in each chunk. With `encoding: "text"`, the joined chunks are the original string. With `encoding: "json"`, parse the joined chunks once to recover the original JSON value. Each call is subject to the reference's session, principal and lifetime.

## Syntax-aware tools

Use `fast_discover` with `select:<tool>` to activate tools as needed.

| Tool | Use |
| --- | --- |
| `fast_outline` | Read declaration signatures, visibility, nesting, and line ranges. Accepts a workspace path or glob. |
| `fast_ast_search` | Search syntax patterns such as `ctx.on($EVENT, $HANDLER)`. Matches carry the file's SHA-256 revision and optional line context. With `contextEncoding: 'json-text'`, page `contextRef` via `fast_result`, concatenate the `text` fields in order, and parse the JSON. |
| `fast_ast_rewrite` | Preview edits and a diff. To apply the preview, pass `dryRun: false` with the exact `expectedRevisions` path-to-SHA-256 map. Changed sources stop the write. |
| `fast_repo_map` | Get ranked workspace paths and declaration signatures under a token budget, with Git ignore rules and credential filtering applied. |

When the native parser or grammar is unavailable, the outline reports `parser: 'fallback'`, search can use literal matching, and structural rewrites require a supported parser. The settings card reports parser availability.

Python class and method declarations are included in outlines. The literal-search fallback can match across line endings and reports UTF-16 columns. Use the preview’s returned `expectedRevisions` for a rewrite. `skippedUnsupportedFiles` counts unsupported inputs. A list consisting solely of unsupported inputs returns `unsupported-language`. Repository maps include HTML tags and CSS selectors.

## Terminal output

For long shell results, nbfast can hide routine successful test records, repeated warnings, duplicate build diagnostics, and long Git diff bodies. It retains failure diagnostics and adds a `ref://` handle when the output supplied by the shell tool fits the session result cache. Page with `fast_result` and concatenate the `text` fields in order to recover the exact shell-tool result, including ANSI sequences and line endings. Commands exceeding the official shell tool's own capture limit retain its original spill-file notice. References are scoped to the current principal and session, subject to cache expiration and eviction. The settings card includes a master switch and individual Git, test, and build controls.

Git status keeps separate staged and unstaged examples. Test summaries retain TAP SKIP/TODO reasons, failures and diagnostics separated by carriage returns. Passing Rust tests can be folded.

## Attribution

Architectural design creatively adapted from [`T-Auto/dsh-ops`](https://github.com/T-Auto/dsh-ops) (MIT License) for native integration in DeepSeek Harness Community Desktop without shipping redundant shell payloads.

Windows x64 Desktop ships the built-in AST languages and native parsers for C, C++, C#, Go, Java, JSON, Python and Rust. The packager trims foreign parser binaries and generated C build inputs only for reviewed grammar versions with a Windows prebuild present. It retains the full contents of unfamiliar grammar versions for compatibility.

Versioned upstream references and license details for ast-grep, node-ignore, Repomix, RTK, and Aider are in [NOTICE.md](NOTICE.md).

## Agent workbench

Reference paging checks the earliest expiry before sweeping the cache. Each page verifies the owning session and principal. Within one Host, nbfast orders writes to the same file across text edits, replacements and AST rewrites, including overlapping workspaces. Text edits and replacements recheck the file's SHA-256 immediately before publishing. A conflict leaves the editor's version in place. External editors do not participate in the Host's write queue.

The three edit tools use the active session workspace and recheck its write permissions before publishing. A read-only session can preview the changes. An AST rewrite applies only to its confirmed files. A matching file created after the apply scan stays untouched.

In nbfast settings, expand **Reference hit rate** under **Active Cache** to see lookup hits, misses and the number of references reclaimed by expiry or capacity pressure. A hit means a page lookup found a reference owned by the requesting session and principal. The rate is hits divided by total lookups and displays a dash until the first lookup. Missing and out-of-scope references both count as a miss. Manual cleanup keeps the counters. The totals cover the lifetime of the Host plugin and contain no reference IDs, paths or contents.
