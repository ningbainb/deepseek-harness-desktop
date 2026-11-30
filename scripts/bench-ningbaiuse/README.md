# ningbaiuse observation benchmark

This benchmark compares two ways of inspecting the same window or page. The direct route calls its native observation tool. The prepared route calls the registered `ningbaiuse` tool, reads its actual hint, then calls the native tool with the suggested arguments. Both routes end when the observation is available for the model to answer.

The browser fixture supplies 160 bilingual controls to the installed `dsh-builtin-browser` tool's real default renderer. Its native output already omits coordinates. The Windows fixture creates a temporary WinForms application and calls the installed Cua Driver through the same N-API entry as DSH. It addresses only the child process and its own HWND, disables screenshot capture and requests background delivery. The fixture verifies two distinct Save buttons. To click Apply changes it reads the PID, HWND, snapshot ID and element index from the text returned by the production Host hooks. A fresh snapshot must report Changes applied. The native filtered comparison uses a separate real capture with `query: "Save"`.

## Reproduce on Windows

Use Node 24.19+, Python 3.10+ and the repository's installed desktop dependencies. The tokenizer setup uses the pinned [DeepSeek V3.2 asset instructions](../bench-nbfast-search/README.md). Run from the repository root. The capture briefly opens one disposable WinForms window. It closes before the offline measurements.

```powershell
. ./scripts/use-build-env.ps1
$measure = Join-Path (Split-Path (Get-Location).Path) '.desktop-build/ningbaiuse-measure'
$assets = Join-Path (Split-Path (Get-Location).Path) '.desktop-build/nbfast-search-bench'
$env:PYTHONPATH = Join-Path $assets 'vendor'
node --experimental-import-meta-resolve scripts/bench-ningbaiuse/capture-windows.mjs $measure
node scripts/bench-ningbaiuse/collect.mjs $measure
python -B -X utf8 scripts/bench-ningbaiuse/count.py $measure $assets
node scripts/bench-ningbaiuse/memory.mjs $measure
```

## Windows sample

The **result** columns count the model-facing direct and compact text using the pinned DeepSeek V3.2 tokenizer. Both include the actionable snapshot ID for Windows. The **trajectory** columns include the tool declarations, each input round, generated calls, the helper hint and the final input containing the result. Both trajectories expose the same two tools. Final natural-language output, other conversation context, thinking tokens and provider prompt caching are outside the measurement. User-specific billing and performance of a low-cost model need a separate provider run.

| Workload | Direct result | Compact result | Direct trajectory | Prepared trajectory |
| --- | ---: | ---: | ---: | ---: |
| Browser, first 12 controls | 3,897 | 325 | 5,182 | 2,407 |
| Browser, find Team 37's export control | 3,897 | 54 | 5,186 | 2,202 |
| Browser, absent control | 3,897 | 28 | 5,180 | 2,156 |
| Browser, two controls | 65 | 65 | 1,348 | 2,144 |
| Windows, 24 indexed controls | 618 | 355 | 4,788 | 6,814 |
| Windows, native search already found both Save buttons | 85 | 85 | 4,289 | 6,635 |

For the browser target query, preparing a view added 859 tokens of overhead and removed 3,843 result tokens. The complete modeled trajectory saved 2,984 tokens. The two-control page gained no smaller result and spent 796 tokens on preparation. The desktop query's 2,346-token overhead includes an extra round with the native driver's substantial schema.

For the same two Save buttons, calling `get_window_state` directly with `query: "Save"` and `include_screenshot: false` consumed 4,289 trajectory tokens versus 4,790 for tree-only whole-window capture. Both calls included the new helper's schema and used an actionable snapshot ID. The previous native-only route consumed 3,899 and 4,400 respectively. The additional declaration and snapshot ID cost 390 tokens across the initial and final modeled requests.

The large browser text fell from 10,717 to 157 UTF-8 bytes for the target query. The projection-only median was about 0.25 ms in this sample with 50 warmups and 200 measurements. For the Windows fixture, using the driver's own filter also reduced its serialized `structuredContent` from 7,138 to 1,115 UTF-8 bytes (local JSON serialization p50 about 0.018 and 0.007 ms). Compact rendering preserves the original provider value and only changes the model-facing text.

The memory stress test runs five isolated Node processes per route. Each processes and discards 2,000 distinct snapshots after 200 warmups. Both routes consumed 24,776,400 input bytes per worker; compact rendering returned 370,179 bytes in total. With explicit GC before and after the workload, retained JS heap grew by 3,056–29,352 bytes for the compact route and 36,368–36,416 bytes for the pass-through. Windows process RSS after GC grew **3.00–4.44 MiB** for the compact route and **0.08–0.41 MiB** for the pass-through. RSS includes allocator and JIT overhead. This benchmark shows smaller returned text and higher process RSS on this workload. Electron, the browser engine, capture latency, screenshot tokens and remote inference are outside this test.

HWND, PID, native control IDs and wall-clock timings will vary. The machine-readable `token-results.json` includes per-round counts, p50/p95 measurements and prepared-route overhead. `observation-traces.json` retains both model-facing texts for inspection. The counter fails if a large browser workload no longer beats the native-only single-tool baseline.
