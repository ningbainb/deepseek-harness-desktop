# nbfast search token benchmark

Compare the registered Host tools at `bf5b1b3aa54466d4df5b28dc500427835f2a4d93` with the current source. Use a checkout containing that commit, installed workspace dependencies, Node 24.19 or later, Python 3.10 or later, and a writable directory outside the checkout.

从仓库根目录执行。将 `$out` 指向源码树以外的临时目录。首次执行下载三个固定版本的公开资产，并把分词器二进制包仅安装到该目录。后续采集与分词可以离线运行。

```powershell
. ./scripts/use-build-env.ps1
$out = Join-Path (Split-Path (Get-Location).Path) '.desktop-build/nbfast-search-bench'
python scripts/bench-nbfast-search/count.py --out $out --fetch-assets
python -m pip install --only-binary=:all: --no-deps --target (Join-Path $out 'vendor') tokenizers==0.22.1
node scripts/bench-nbfast-search/collect.mjs --out $out
python scripts/bench-nbfast-search/count.py --out $out
```

The Node collector executes both versions through their registered tools with default settings. It captures the actual tool renderer's text, guidance, arguments, and visible function declarations before each call and before the answer. Each run creates a separate fixture folder under the output directory. Raw transcripts are in `wire-traces.json`. The small local service harness binds scopes and registrations. Search, disclosure, revision checking and the result renderer are production code.

The Python counter uses the pinned DeepSeek-V3.2 tokenizer and public non-thinking chat format. Model assets and the MIT license are verified by SHA-256. The encoding reference is read as static text. Model requests include all visible **nbfast** declarations, the tool-use preamble and prior turns. The total adds each complete input, including the final request before an answer, and each generated DSML tool call. Final-answer generation, reasoning, other plugins, provider-side messages and caching/billing are outside the measurement. [Tokenizer](https://huggingface.co/deepseek-ai/DeepSeek-V3.2/blob/a7e62ac04ecb2c0a54d736dc46601c5606cf10a6/tokenizer.json) · [Chat format](https://huggingface.co/deepseek-ai/DeepSeek-V3.2/blob/a7e62ac04ecb2c0a54d736dc46601c5606cf10a6/encoding/encoding_dsv32.py) · [License](https://huggingface.co/deepseek-ai/DeepSeek-V3.2/blob/a7e62ac04ecb2c0a54d736dc46601c5606cf10a6/LICENSE)

每条路径默认执行七次，`token-results.json` 保存中位数、范围、逐轮可见工具与分词明细。旧版使用已支持的文件清单和带 SHA-256 的定点读取。新版分别测量常驻 `fast_search` 的 `find` 视图、显式发现及已启用 `fast_find` 的成本。每次均与独立逐行匹配结果或源文件原文比对。

| Workload | Verified evidence |
| --- | --- |
| 48-file inventory, 2,531 matching lines | Path, count and first line for every file |
| Follow a second literal on a long multilingual line | UTF-16 position, full line and pinned SHA-256. Also compare both versions' two-call bounded-window route |
| Task Board TypeScript from the pinned commit | All files matching `sessionId` and the selected source line |
| Unique Chinese text, no matches, known path and line | Exact short answer, complete empty result, or direct source and revision |

采集器遇到证据不一致就返回非零退出码。分词器对四条宽查询路径设回归门禁。完整任务流程累计 token 中位数超过对应的旧版时返回非零退出码，包含新旧两步固定窗口读取的直接对照。短查询及显式发现的开销单独报告。
