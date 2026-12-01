# dsh-doc-ingest third-party notices

| Project | Version and license | Integration |
| --- | --- | --- |
| [officeParser](https://github.com/harshankur/officeParser/tree/v8.4.1) | `8.4.1`, [MIT](https://github.com/harshankur/officeParser/blob/v8.4.1/LICENSE), Copyright (c) 2019 Harsh Ankur | Bundles the official slim export in the Office worker and extracts its AST and Markdown with `parseOffice(Uint8Array)` and `ast.to('md')`. The registry's `8.9.0` release requires Node 24.22.1 within Node 24, beyond the pinned Windows test runtime. The slim build excludes OCR and default CDN locations. |
| [unpdf](https://github.com/unjs/unpdf) | `2.2.3`, [MIT](https://github.com/unjs/unpdf/blob/main/LICENSE), Copyright (c) 2023-PRESENT Johann Schopplich | Uses the bundled serverless PDF.js for bounded page text extraction and in-memory scan rendering. The parser creates and destroys one proxy per job. |
| [PDF.js](https://github.com/mozilla/pdf.js/tree/v6.2.108) | `6.2.108`, [Apache-2.0](https://github.com/mozilla/pdf.js/blob/v6.2.108/LICENSE) | Copies only font data and character maps for offline CJK extraction and includes the upstream notices. unpdf also includes its own serverless PDF.js build. |
| [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) | `1.2.1`, MIT | The scan worker loads the installed native Canvas implementation on demand to render and encode the selected pages. |
| [Defuddle](https://github.com/kepano/defuddle) | `0.19.13`, [MIT](https://github.com/kepano/defuddle/blob/main/LICENSE), Copyright (c) 2025 Steph Ango | Uses the synchronous `defuddle/full` parser on already downloaded content. Its async extractors can call external endpoints and remain disabled. |
| [LinkeDOM](https://github.com/WebReflection/linkedom) | `0.18.15`, [ISC](https://github.com/WebReflection/linkedom/blob/6e2ae0ca56adc00f9e6e7d35971f22d676a454ff/LICENSE), Copyright (c) 2021 Andrea Giammarchi | Supplies inert DOM parsing without executing page code or using its optional native canvas peer. |
| [yauzl](https://github.com/thejoshwolfe/yauzl/tree/f5798e15204ffbb9a428b00217e4659684a41b0f) | `3.4.0`, [MIT](https://github.com/thejoshwolfe/yauzl/blob/f5798e15204ffbb9a428b00217e4659684a41b0f/LICENSE) | Inspects ZIP members with lazy entries and validates decompressed byte counts before the Office parser. |
| [ipaddr.js](https://github.com/whitequark/ipaddr.js/tree/dc55282780d8702bac31ef012ca52e4a77fbca1f) | `2.5.0`, [MIT](https://github.com/whitequark/ipaddr.js/blob/dc55282780d8702bac31ef012ca52e4a77fbca1f/LICENSE) | Classifies resolved IPv4 and IPv6 addresses before any webpage connection. |
| [fflate](https://github.com/101arrowz/fflate) | `0.8.3`, [MIT](https://github.com/101arrowz/fflate/blob/master/LICENSE) | Creates small controlled Office fixtures in tests and is contained in the upstream slim Office build. |

| [Cantoo PDF Lib](https://github.com/cantoo-scribe/pdf-lib) | `2.11.1`, MIT | Rewrites PDF pages and draws page numbers and tiled watermarks inside the worker. |
| [PDF Lib Fontkit](https://github.com/Hopding/fontkit) | `1.1.1`, MIT | Subsets installed system CJK fonts on demand. Reads host-installed fonts at runtime. |
| [PDFium for JavaScript](https://github.com/hyzyla/pdfium) | `3.0.0`, MIT wrapper, [PDFium BSD-3-Clause](https://pdfium.googlesource.com/pdfium/+/refs/heads/main/LICENSE) | Renders selected PDF pages for media export and visual transcription using its local WASM build. |
| [qpdf WASM](https://github.com/arshad-shah/qpdf-wasm) | `0.1.0`, MIT wrapper, [qpdf Apache-2.0](https://github.com/qpdf/qpdf/blob/main/LICENSE.txt) | Compresses PDF streams and processes AES-256 and known-password encryption in the worker. The distribution includes its native-component notices. |
| [Sharp](https://github.com/lovell/sharp) | `0.35.3`, Apache-2.0 | Optionally resizes and encodes images with metadata stripped. Canvas supplies the local fallback. |

The existing Windows `@img/sharp-win32-x64` distribution includes libvips and is published under Apache-2.0 AND LGPL-3.0-or-later. The binary package carries the applicable notices and licenses.

Bundled Office and PDF assets retain their upstream license files. The installed runtime dependencies retain their own license files.
