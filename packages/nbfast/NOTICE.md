# nbfast third-party notices

nbfast is maintained by ningbainb.

| Project and version reviewed | License | Use |
| --- | --- | --- |
| [ast-grep N-API 0.51.3](https://github.com/ast-grep/ast-grep/tree/0.51.3/crates/napi) | [MIT](https://github.com/ast-grep/ast-grep/blob/0.51.3/LICENSE), Copyright (c) 2022 Herrington Darkholme | Native syntax trees, pattern matching and source edits. The N-API package ships language support for JavaScript, TypeScript, TSX, HTML and CSS. Dynamic registration may terminate the process on invalid libraries, so nbfast checks that registration in a bounded child before enabling it. |
| [ast-grep official grammar packages](https://github.com/ast-grep/langs/tree/main/packages), releases 0.0.6 for C, C++, C#, Go and Python, and 0.0.7 for Java, JSON and Rust | ISC for the npm wrappers, MIT for the [upstream wrapper repository](https://github.com/ast-grep/langs/blob/main/LICENSE) and the [Tree-sitter grammars](https://github.com/orgs/tree-sitter/repositories) | Optional, release-pinned grammar prebuilds. nbfast registers grammar libraries from its installed packages. |
| [node-ignore 7.0.17](https://github.com/kaelzhang/node-ignore/tree/7.0.17) | [MIT](https://github.com/kaelzhang/node-ignore/blob/7.0.17/LICENSE-MIT) | Git ignore rule matching. |
| [DuckDB-Wasm 1.32.0](https://www.npmjs.com/package/@duckdb/duckdb-wasm/v/1.32.0) | [MIT](https://github.com/duckdb/duckdb-wasm/blob/main/LICENSE) | Offline aggregation in the Node analysis worker. |
| [Apache Arrow 17.0.0](https://arrow.apache.org/release/17.0.0.html) | [Apache-2.0](https://github.com/apache/arrow/blob/apache-arrow-17.0.0/LICENSE.txt) | Typed in-memory input to DuckDB. |
| [Hyparquet 1.33.2](https://github.com/hyparam/hyparquet/tree/v1.33.2) and [Hyparquet Compressors 1.1.1](https://www.npmjs.com/package/hyparquet-compressors/v/1.1.1) | MIT | Offline Parquet decoding with local compression codecs. |
| [yauzl 3.4.0](https://www.npmjs.com/package/yauzl/v/3.4.0) and [its TypeScript declarations 3.4.0](https://www.npmjs.com/package/@types/yauzl/v/3.4.0) | MIT | In-memory ZIP access for Excel workbooks. |
| [saxes 6.0.0](https://github.com/lddubeau/saxes/tree/v6.0.0) | [ISC](https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE) | Streaming XML input for Excel worksheets. |
| [Repomix 1.19.0](https://github.com/yamadashy/repomix/releases/tag/v1.19.0) | [MIT](https://github.com/yamadashy/repomix/blob/v1.19.0/LICENSE), Copyright 2024 Kazuki Yamada | Reference for file selection, ranking and signature extraction. Its Git configuration and Windows ignore fixes informed the safety checks. |
| [Aider 0.86.0](https://github.com/Aider-AI/aider/releases/tag/v0.86.0) | [Apache-2.0](https://github.com/Aider-AI/aider/blob/v0.86.0/LICENSE.txt) | Reference for token-bounded repository maps and weighting definitions by references. |
| [RTK 1.2.1](https://github.com/rtk-ai/rtk/releases/tag/v1.2.1) | [Apache-2.0](https://github.com/rtk-ai/rtk/blob/v1.2.1/LICENSE), Copyright 2026 RTK AI Labs | Reference for filtering successful test output, aggregating build diagnostics and retaining access to unfiltered output. |

nbfast uses its own TypeScript algorithms informed by the cited Repomix, Aider and RTK implementations.

The field cursor was informed by [SQLite's incremental BLOB read interface](https://www.sqlite.org/c3ref/blob_read.html). nbfast uses a Unicode text cursor and a JSON byte budget. Ordered CSV projection was informed by [Apache Arrow's CSV column selection](https://arrow.apache.org/docs/python/generated/pyarrow.csv.ConvertOptions.html). Both are independent TypeScript implementations.

[T-Auto/dsh-ops at 92754774](https://github.com/T-Auto/dsh-ops/tree/92754774) is licensed under the [MIT license](https://github.com/T-Auto/dsh-ops/blob/92754774/LICENSE). Its [file contracts](https://github.com/T-Auto/dsh-ops/blob/92754774/docs/file-contracts.md), [tool catalogue](https://github.com/T-Auto/dsh-ops/blob/92754774/docs/component-reference.md) and [session snapshot semantics](https://github.com/T-Auto/dsh-ops/blob/92754774/docs/native-kernel.md) informed nbfast's session-relative tools, scoped discovery, partial scan receipts, streaming file revisions and result snapshots. The TypeScript implementations run in the existing DSH Host.

The grep file overview draws on [ripgrep's matching-line counts](https://github.com/BurntSushi/ripgrep/blob/3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f/crates/core/flags/defs.rs#L1262-L1358). Selecting a file before reading its contents follows [fzf's focused preview](https://junegunn.github.io/fzf/tips/ripgrep-integration/). Excerpts around a hit draw on [Meilisearch's search result cropping](https://www.meilisearch.com/docs/reference/api/search/search-with-post). nbfast implements file paging, revision checks and UTF-16 source coordinates in its existing TypeScript Host.
