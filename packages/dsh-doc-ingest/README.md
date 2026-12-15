# dsh-doc-ingest

English | [中文](README.zh.md)

Read local office documents, PDFs, and approved public webpages as structured Markdown for DeepSeek Harness Desktop.

## What it does

- `doc_inspect(path)` returns the format, table of contents, available pages or workbook sheets, and PDF text-layer status.
- `doc_read(path, { pages?, sheet?, section?, compareWith?, maxChars? })` reads a page range, sheet name, or named heading. Longer Markdown uses a session-bound `ref://` reference readable with `fast_result`. Use `compareWith` for an older workspace file. The same selection applies to both versions. Results cite extracted Markdown lines and nearby headings. Comparison covers redacted text and extracted formulas only. It cannot verify layout, images or hidden content.
- `doc_read_scan(path, { pages })` transcribes up to four explicitly selected PDF pages using the active visual model or the service configured under Image understanding. The tool names the receiving model or service before sending any page images.
- `doc_extract_url(url)` extracts article text and metadata from an approved public URL, preserving the structure of tables, formulas, and code when present.
- `doc_index_to_kb(path)` adds the extracted text to the authorized workspace's local knowledge index after approval. This tool is available when local search is installed.
- `fs_plan_organize(folder)` previews grouping up to 24 supported files from one folder. Use `.` to preview the current workspace root. `fs_apply_organize(id)` moves the previewed files after local approval. The result card offers **Undo organization** and a native confirmation, including when reopening the conversation. `fs_undo_organize(id)` can also restore the files from the journal.

- `pdf_process` merges, splits, deletes or rotates pages, adds page numbers or tiled watermarks, compresses to a target size, handles AES-256 passwords, and converts PDF and images. Password entry stays in the local result card.
- `image_process` converts batches of PNG, JPEG, and WebP files, crops and resizes images, applies a text watermark, and removes metadata. Both media tools save into a new timestamped workspace folder. Open the folder or delete unchanged output files from the result card.

## Install

The Desktop profile loads the package through its [Cordis patch](cordis.patch.yml). Work Mode registers the document tools in the current agent's scope. The Desktop capability bridge offers PDF and image processing in the current conversation after approval.

## Config

The default limits are 32 MiB for files, 128 MiB of expanded Office ZIP data, a 100:1 ZIP expansion ratio, 8 MiB for webpages, and 15 seconds per parse request. Tool responses inline at most 12 KiB of Markdown. The host reuses up to two parse workers and releases them after eight idle seconds. Under `DSH_HOME`, a 12 MiB private cache stores redacted local document results for up to six hours of reuse. Each cache lookup follows a fresh authorized read and matches the workspace, exact bytes, and selection.

## Security model

Document tools resolve the authorized session's workspace at call time. Paths must remain inside that workspace after link resolution. Parsers accept bounded bytes, do local work in a terminable worker, and return redacted text. A webpage request requires one-time approval and connects only to a validated public address at each redirect. Proxy rules supplied by the Desktop runtime are used when they can tunnel to an already validated IP.

A local PDFium worker renders the selected pages as JPEGs, up to 1280 pixels on the longest edge and 200 KiB per page. A one-time approval names the document, pages, and recipient. When the current model accepts images, the application admits the page into the SDK's private attachment store for a one-shot model request through outbound privacy controls. Text-only models use the configured Image understanding endpoint after approval. External fallback endpoints use HTTPS and strict offline mode limits that route to loopback. The document tool returns untrusted, redacted Markdown to the session.

## Known limitations

File organization runs in Work Mode with write permission for the local workspace. To organize Desktop or Downloads, first open that folder as the workspace. Moves stay on the same filesystem and require hard-link support. Existing destination files, links and files changed since preview are protected. Keep the returned journal ID to request undo.

Local PDF inspection reports when the PDF lacks a usable text layer. Vision transcription requires an active visual model or a configured Image understanding service. Legacy binary Office formats and authenticated webpages are outside the extraction contract. Encrypted PDFs can be unlocked locally with a known password in the media card. Raster compression can remove the searchable text layer and requires an explicit opt-in. A page selector applies to PDF and presentation slides. Spreadsheet formulas are preserved as document content and are never recalculated.

The document reader supports direct requests and fixed HTTP or HTTPS proxies via a numeric-address CONNECT tunnel. Explicit Desktop system, PAC, and auto-detect modes are unavailable for webpage extraction, and SOCKS proxies are unsupported. With no configured Desktop mode or proxy environment, webpage requests use the Node runtime's direct connection.

## Third-party acknowledgments

See [NOTICE.md](NOTICE.md) for versions, API choices, and upstream licenses. The Office parser uses its bundled slim entry and PDF text extraction uses local PDF.js assets through unpdf. Defuddle reads LinkeDOM's parsed HTML with remote fallbacks disabled.
