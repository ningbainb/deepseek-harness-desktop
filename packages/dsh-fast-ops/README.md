# nbfast

English | [中文](README.zh.md)

## What it does

nbfast (`@ningbainb/dsh-fast-ops`) provides token-efficient batch file reading (`fast_read_files`), unified workspace search (`fast_search`), SHA-256 CAS multi-edit (`fast_edit_batch`), progressive specialized tool discovery (`fast_discover`), RFC-4180 table reading, and bounded session result caching (`fast_result`).

Pass `contextLines` to a grep search to get merged, line-numbered excerpts around the current page of matches. Each excerpt includes the revision of the file read by the search. Use it for a follow-up edit when the excerpt is sufficient. Results too large for the inline budget can be read from the returned `contextRef` using `fast_result`.

A batch reads and hashes each distinct file once. Only the requested line ranges are decoded. AST search returns source coordinates for the current page. When the native parser is unavailable, literal search counts each non-overlapping occurrence, including multiple occurrences on one line.

Spill references follow access order when the cache fills. If a structured result exceeds the 16 MiB cache capacity, the tool reports `result-exceeds-cache-capacity`. Request a narrower file range, table selection or search. Previously cached results remain available under the usual expiry and eviction rules.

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

## Terminal output

For long shell results, nbfast can hide routine successful test records, repeated warnings, duplicate build diagnostics, and long Git diff bodies. It retains failure diagnostics and adds a `ref://` handle when the output supplied by the shell tool fits the session result cache. Page with `fast_result` and concatenate the `text` fields in order to recover the exact shell-tool result, including ANSI sequences and line endings. Commands exceeding the official shell tool's own capture limit retain its original spill-file notice. References are scoped to the current principal and session, subject to cache expiration and eviction. The settings card includes a master switch and individual Git, test, and build controls.

## Attribution

Architectural design creatively adapted from [`T-Auto/dsh-ops`](https://github.com/T-Auto/dsh-ops) (MIT License) for native integration in DeepSeek Harness Community Desktop without shipping redundant shell payloads.

Versioned upstream references and license details for ast-grep, node-ignore, Repomix, RTK, and Aider are in [NOTICE.md](NOTICE.md).

## Agent workbench

Reference paging checks the earliest expiry before sweeping the cache. Each page verifies the owning session and principal. Within one Host, nbfast orders writes to the same file across text edits, replacements and AST rewrites, including overlapping workspaces. Text edits and replacements recheck the file's SHA-256 immediately before publishing. A conflict leaves the editor's version in place. External editors do not participate in the Host's write queue.

The three edit tools use the active session workspace and recheck its write permissions before publishing. A read-only session can preview the changes. An AST rewrite applies only to its confirmed files. A matching file created after the apply scan stays untouched.

In nbfast settings, expand **Reference hit rate** under **Active Cache** to see lookup hits, misses and the number of references reclaimed by expiry or capacity pressure. A hit means a page lookup found a reference owned by the requesting session and principal. The rate is hits divided by total lookups and displays a dash until the first lookup. Missing and out-of-scope references both count as a miss. Manual cleanup keeps the counters. The totals cover the lifetime of the Host plugin and contain no reference IDs, paths or contents.
