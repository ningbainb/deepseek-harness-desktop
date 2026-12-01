# Chat Artifact and MCP Apps notices

[Mermaid Tiny 12.3.0](https://github.com/mermaid-js/mermaid/releases/tag/@mermaid-js/tiny@12.3.0) is an optional [MIT-licensed](https://github.com/mermaid-js/mermaid/blob/develop/LICENSE) browser runtime. Diagrams render on demand in an opaque frame using strict configuration, bounded input, a supported diagram-type list, and a closed network policy. Exported SVG retains a restricted graphics subset. The adoptable release was selected within the repository's package maturity policy.

MCP Apps interoperability follows the stable [SEP-1865 specification, 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/v2.1.0/specification/2026-01-26/apps.mdx). The [`@modelcontextprotocol/ext-apps` 2.1.0](https://github.com/modelcontextprotocol/ext-apps/releases/tag/v2.1.0) manifest declares MIT. Its [LICENSE](https://github.com/modelcontextprotocol/ext-apps/blob/v2.1.0/LICENSE) documents the project's Apache-2.0 transition and retained MIT contributions. Chat Artifact uses the SDK's protocol types. The browser relay and authorization logic are implemented in this package.

The MCP TypeScript Client SDK 2.2.0 provides transports and capability negotiation. Its manifest declares MIT and its license file documents the same transition to Apache-2.0. The connector uses the published DSH SDK to register model tools, check session ownership, and request one-shot approvals. [SDK release](https://github.com/modelcontextprotocol/typescript-sdk/tree/v2.2.0), [SDK license](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.2.0/LICENSE)

Two MIT-licensed DSH integrations informed the design. [sugarforever/dsh-mcp-apps at 5b44487](https://github.com/sugarforever/dsh-mcp-apps/tree/5b444876f7bfb0b99909c73fd2cc2a863f7463fe) contributed the idea of preserving a server's tool metadata through presentation. [openma-ai/dsh-mcp-apps at 320bfb5](https://github.com/openma-ai/dsh-mcp-apps/tree/320bfb575579e2feacf8d9274120cea6210e743f) contributed the idea of relaying JSON-RPC through two isolated frame levels and sharing a single MCP connection. This integration binds app interactions to the originating principal, session, and server. It defaults to an empty network policy and applies native DSH approval to tools outside the configured read-only list.

The pinned [`@deepseek-ai/dsh-mcp-client` 0.2.3-alpha.2](https://www.npmjs.com/package/@deepseek-ai/dsh-mcp-client/v/0.2.3-alpha.2) projects ordinary tools without their `_meta.ui` metadata. The app-capable connector therefore uses explicit profile configuration and owns a single connection for each configured App server's model tools and interactive UI.

[fflate 0.8.3](https://github.com/101arrowz/fflate) is bundled in the browser under its [MIT license](https://github.com/101arrowz/fflate/blob/master/LICENSE) to create ZIP containers for editable Word downloads.

[markmap-lib 0.18.13](https://www.npmjs.com/package/markmap-lib/v/0.18.13), [markmap-view 0.18.13](https://www.npmjs.com/package/markmap-view/v/0.18.13), and their [markmap-common 0.18.9](https://www.npmjs.com/package/markmap-common/v/0.18.9) peer provide Markdown parsing and foldable mind maps. The separate renderer bundle is served on demand. It accepts bounded Markdown, renders text labels in an opaque sandbox, and has no network access.

The on-demand diagram renderers use [Apache ECharts 6.1.0](https://github.com/apache/echarts/tree/6.1.0) (Apache-2.0, The Apache Software Foundation) with [ZRender](https://github.com/ecomfe/zrender) (BSD-3-Clause), and [Excalidraw 0.18.1](https://github.com/excalidraw/excalidraw/tree/v0.18.1) (MIT, Excalidraw and contributors). Excalidraw converts the declared architecture elements into a locally generated SVG. The renderer bundles are fetched only when opening a conversation preview.

[ts-fsrs 5.4.2](https://www.npmjs.com/package/ts-fsrs/v/5.4.2) supplies the flashcard scheduler in the private SQLite worker. Existing cards keep their stored due dates until their next review, when FSRS starts tracking recall state.

## MIT License for Markmap and ts-fsrs

Copyright (c) 2020 Gerald<br>
Copyright (c) 2026 Open Spaced Repetition

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
