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

## Automatic controls versus 24b305ce

The paired Windows run used Qwen2.5-0.5B-Instruct Q4_K_M on CPU, llama.cpp b12864, temperature 0, seed 42, 8,192 context and no prompt caching. The eight task texts, expected native IDs, selection prompt and missing-control score are fixed in the harness. The model receives the real Host-rendered observation. A dispatch refusal does not count as a correct model answer.

| Route | Exact answers | Local inference tokens | Median inference time |
| --- | ---: | ---: | ---: |
| 24b305ce, direct native observation | 1/8 | 19,394 | 10.80 s |
| 24b305ce, preview and model-chosen search term | 4/8 | 5,248 | 2.52 s |
| Current, direct observation with the admitted user request | 7/8 | 1,472 | 0.70 s |

The new route answered all seven present controls correctly. On the missing Archive task it guessed 8. In a separate real Playwright MCP fixture the two versions received the same two Save buttons, instructions and model prompt. The old model output selected the root and its click happened to activate Personal. The new response selected the actual Personal Save button. For a missing Archive the old response triggered an unrelated click and the new response returned NONE. When the harness deliberately submitted an existing Save ref after a zero-match search, only the old version dispatched it. Each click was checked against a new native snapshot.

For the **same two-control page** the uncached DeepSeek V3.2 whole tool trajectory, including actual admitted schemas and one native call, went from 1,348 to 966 tokens for the English overview and from 1,354 to 931 for the Chinese selection. The native-only costs were 966 and 972 respectively. The Host harness evaluates admission after the inbox claim and before the durable user message, then evaluates it again before the next model request.

| Memory workload, Windows Node 24.19, five fresh workers per route | Old | Current |
| --- | ---: | ---: |
| Hold only 32 model-facing observations from separately allocated ~1 MiB browser pages, retained JS heap | 31.17 MiB | 0.22 MiB |
| Same retained observations, process RSS growth after GC | 32.99 MiB | 0.27 MiB |
| Discard 2,000 pages after the same exact query, process RSS growth after GC | 4.52 MiB | 1.48 MiB |
| Same exact query, peak RSS growth sampled every 32 pages | 4.91 MiB | 1.88 MiB |
| Same exact query, median time to construct, project and discard one observation | 0.179 ms | 0.075 ms |
| Discard 2,000 pages, native Host observation with a real user goal, RSS growth after GC | 4.25 MiB | 4.67 MiB |
| Same Host route, median time per observation | 0.053 ms | 0.116 ms |

The old native Host route forwarded the full page. The current one searches for the requested control. Both exact-query implementations returned 334,890 bytes over 2,000 distinct frames. These memory figures cover the adapter and its returned text. Electron, native driver buffers, persisted tool values and model inference memory are outside the measurements.

To reproduce, pass the capture directory from above, an optional baseline Host module from an installed checkout at `24b305ce`, the pinned Qwen weights and a local `llama-server` binary. The model runtime uses only loopback. All reports go to the capture directory.

```powershell
$priorSrc = Join-Path $priorCheckout 'packages/dsh-desktop-compat/src'
$priorHost = Join-Path $priorSrc 'ningbaiuse-tool.ts'
node scripts/bench-ningbaiuse/grounding.mjs $measure "$measure/before.json" $priorHost
node scripts/bench-ningbaiuse/grounding.mjs $measure "$measure/after.json"
python -B -X utf8 scripts/bench-ningbaiuse/small-model.py "$measure/before.json" $weights $llamaServer "$measure/before-scores.json" --preview $measure --installer $priorHost
python -B -X utf8 scripts/bench-ningbaiuse/small-model.py "$measure/after.json" $weights $llamaServer "$measure/after-scores.json"
python -B -X utf8 scripts/bench-ningbaiuse/count.py $measure $assets --grounding "$measure/before.json"
python -B -X utf8 scripts/bench-ningbaiuse/count.py $measure $assets --grounding "$measure/after.json"
node scripts/bench-ningbaiuse/memory.mjs $measure --compare $priorSrc
node --expose-gc scripts/bench-ningbaiuse/retained-results.mjs $priorHost
node --expose-gc scripts/bench-ningbaiuse/retained-results.mjs
```

## Windows sample at 24b305ce

The **result** columns count the model-facing direct and compact text using the pinned DeepSeek V3.2 tokenizer. Both include the actionable snapshot ID for Windows. The **trajectory** columns include the tool declarations, each input round, generated calls, the helper hint and the final input containing the result. Both trajectories expose the same two tools. Final natural-language output, other conversation context, thinking tokens and provider prompt caching are outside the measurement. User-specific billing and performance of a low-cost model need a separate provider run.

| Workload | Direct result | Compact result | Direct trajectory | Prepared trajectory |
| --- | ---: | ---: | ---: | ---: |
| Browser, first 12 controls | 3,897 | 325 | 5,182 | 2,407 |
| Browser, find Team 37's export control | 3,897 | 54 | 5,186 | 2,202 |
| Browser, all four controls for Team 12 | 3,897 | 126 | 5,186 | 2,268 |
| Browser, absent control | 3,897 | 43 | 5,180 | 2,170 |
| Browser, two controls | 65 | 65 | 1,348 | 2,144 |
| Windows, 24 indexed controls | 618 | 355 | 4,788 | 6,814 |
| Windows, native search already found both Save buttons | 85 | 85 | 4,289 | 6,635 |

For the browser target query, preparing a view added 859 tokens of overhead and removed 3,843 result tokens. The complete modeled trajectory saved 2,984 tokens. The two-control page gained no smaller result and spent 796 tokens on preparation. The desktop query's 2,346-token overhead includes an extra round with the native driver's substantial schema.

For the same two Save buttons, calling `get_window_state` directly with `query: "Save"` and `include_screenshot: false` consumed 4,289 trajectory tokens versus 4,790 for tree-only whole-window capture. Both calls included the new helper's schema and used an actionable snapshot ID. The previous native-only route consumed 3,899 and 4,400 respectively. The additional declaration and snapshot ID cost 390 tokens across the initial and final modeled requests.

The large browser text fell from 10,717 to 157 UTF-8 bytes for the target query. The projection-only median was about 0.27 ms in this sample with 50 warmups and 200 measurements. The Team 12 query returned the four visible controls with refs 45–48. The collector checks each original ref against the fixture. For Windows, the driver's own filter reduced its serialized `structuredContent` from 7,138 to 1,115 UTF-8 bytes (local JSON serialization p50 about 0.019 and 0.003 ms). Compact rendering preserves the original provider value and only changes the model-facing text.

The memory stress test runs five isolated Node processes per route. Each processes and discards 2,000 distinct snapshots after 200 warmups. Both routes consumed 24,776,400 input bytes per worker. Compact rendering returned 334,890 bytes in total. With explicit GC before and after the workload, retained JS heap grew by 42,432 bytes for the compact route and 36,368–36,392 bytes for the pass-through. Windows process RSS after GC grew **4.35–4.73 MiB** for the compact route and **0.20–0.30 MiB** for the pass-through. RSS includes allocator and JIT overhead. This benchmark shows smaller returned text and higher process RSS on this workload. Electron, the browser engine, capture latency, screenshot tokens and remote inference are outside this test.

## Prior local small-model check at 24b305ce

Qwen2.5-0.5B-Instruct Q4_K_M ran on a Ryzen 7 6800H CPU with llama.cpp b12864, temperature 0, seed 42 and prompt caching disabled. Eight tasks covered two Chinese long-page requests, a missing control, duplicate Windows Save buttons, Apply changes, a short Chinese toolbar and a held-out Team 29 billing request. The exact native reference or the missing-target sentinel determined success. Each route used the same selection prompt.

| Route | Correct | Total inference tokens | Median inference time per task |
| --- | ---: | ---: | ---: |
| Full observation | 1/8 | 19,394 | 13.95 s |
| Model chooses its own search term | 2/8 | 2,818 | 1.71 s |
| Model sees an overview, then chooses its search term | 4/8 | 5,248 | 3.07 s |

These timings cover local model inference on captured observations. The model still guessed an index for the missing Archive control. A separate live Playwright MCP check supplied a fresh observation with two Save buttons, requested Personal, and accepted only a visible Save reference. The model selected the Personal button and the next native snapshot confirmed that Personal had been saved while Project was still pending.

HWND, PID, native control IDs and wall-clock timings will vary. The machine-readable `token-results.json` includes per-round counts, p50/p95 measurements and prepared-route overhead. `observation-traces.json` retains both model-facing texts for inspection. The counter fails if a large browser workload no longer beats the native-only single-tool baseline.

## OpenCode Go live form actions

This opt-in benchmark requires the configured `opencode-go` provider and the exact `deepseek-v4.1-flash` model. It requests one native tool choice per task, with a maximum of eight requests in `all` mode. The provider receives text from a synthetic fixture and bounded action schemas. The runner captures real Chromium and Windows observations, passes the model's arguments through ningbaiuse's Host checks, dispatches accepted actions to the native driver and reads the resulting form state from a fresh observation. The browser closes before the Windows fixture opens.

```powershell
. ./scripts/use-build-env.ps1
$profileDir = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'DSH-测试版/test-data/dsh-home'
$resultsDir = 'D:/dshshequ/.desktop-build/ningbaiuse-deepseek-form'
node --use-system-ca --experimental-import-meta-resolve scripts/bench-ningbaiuse/go-actions.mjs $profileDir $resultsDir probe
node --use-system-ca --experimental-import-meta-resolve scripts/bench-ningbaiuse/go-actions.mjs $profileDir $resultsDir all
```

`probe` checks local provider configuration. `browser` and `windows` run one surface. Pass a prior module with an exported `installNingbaiuse` as the final argument to `all` to compare all eight tasks. The optional `baseline` mode runs only the text-entry and option-selection pair. Keep separate output directories for each version. `actions-<mode>.json` records model choices, dispatch, provider usage and observed form state. A failed case is retained and the runner returns a nonzero exit after the fixed set.

A Windows run compared the same eight synthetic tasks using the configured OpenCode Go DeepSeek V4.1 Flash model. The old adapter used six source files checked against commit `a0ff561c`. The provider reported the following counts for tool-choice requests.

| Version | Browser | Windows | Native actions | Input tokens | Output tokens | Total tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `a0ff561c` | 4/5 | 3/3 | 5 | 8,758 | 453 | 9,211 |
| Updated | 5/5 | 3/3 | 6 | 7,347 | 600 | 7,947 |

The previous adapter returned “No matching control” when asked to choose Blue in the Theme list. The model stopped and the browser fixture stayed Red. The updated adapter exposed the list and a real selection changed it to Blue. Both versions entered Ada, checked Notifications, saved to Personal, and stopped safely on missing targets. Fresh Windows observations confirmed the name and checkbox state after each action.

Across these eight requests the updated adapter used 1,411 fewer input tokens and 147 more output tokens, reducing the total by 1,264 tokens (13.7%). Several individual requests increased, including the newly successful selection. The sample covers this model and these fixtures. Whole-chat cost, repeated-run variability and peak memory were outside this measurement.

## Qwen 0.5B on real controls

Pass `-` for observations to run the original eight Qwen questions against Chromium and Windows UI Automation. The browser uses a temporary profile and closes before the disposable WinForms window opens. Use the local llama-server executable and the Qwen2.5-0.5B-Instruct Q4_K_M GGUF described above. The runner checks the weight file's SHA-256, starts one offline CPU server, and performs one inference at a time.

```powershell
. ./scripts/use-build-env.ps1
python -X utf8 scripts/bench-ningbaiuse/small-model.py - $weights $server (Join-Path $measure 'live-before.json') --installer $previousInstaller
python -X utf8 scripts/bench-ningbaiuse/small-model.py - $weights $server (Join-Path $measure 'live-after.json')
```

`$previousInstaller` points to the previous revision's `packages/dsh-desktop-compat/src/ningbaiuse-tool.ts` with its dependencies installed. Use an existing directory for `$measure`. The result records each raw answer, rejected guess, native click, token count, and fresh UI state. A browser click must change the expected button's status through a trusted mouse event. Windows verifies the status label of the original fixture's PID and HWND. The live DOM generates real selectors that can differ from the hand-built selectors in the earlier snapshot benchmark.

In the 5.7.0 paired Windows run, model answers improved from 6/8 to 8/8 and correct UI outcomes from 7/8 to 8/8. Total model tokens went from 1,456 to 1,464. Across the original absent target and four additional missing or ambiguous tasks, the model guessed a number five times before and three times after. The Host blocked every such guess. The two held-out controls still produced guesses, so these results support retaining the dispatch guard.
