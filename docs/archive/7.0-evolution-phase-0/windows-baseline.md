# 6.2.3 开发前 Windows 基线

2026-12-07，Windows 11 家庭版 26300、AMD Ryzen 7 6800H（8 核 16 线程）、约 15.19 GiB 物理内存、NVMe SSD、Node 24.19.0、pnpm 11.22、Electron 44.7.0。基线提交是 `acd8f41370604bd4496bf7c97382cf9fcb222c40`。使用工作树 `D:/dshshequ/dsh-evolution-700` 与 `scripts/use-build-env.ps1 -Mode test`，运行数据位于 D 盘隔离临时目录。包体启动测量使用 6.2.3 已生成并通过冒烟的测试候选。该候选包含原工作树的已知运行产物差异，因此主要作为同一包体重复运行的参照。

| 测量 | 样本条件 | 观测 |
| --- | --- | --- |
| 打包启动至 renderer | 各三轮，每轮冷启动用新 Home，热启动复用已启动 Home | 冷启动中位数 14.418 秒（14.245 至 70.851 秒），热启动中位数 17.618 秒（16.727 至 17.958 秒）。冷启动第一轮有显著异常且保留 |
| 源码首个会话可输入 | 各三轮，实际 Electron 主入口、原生会话、隔离 Home | 新 Home 中位数 17.202 秒，重开既有 Home 中位数 15.408 秒 |
| 已保留会话可见 | 三次同会话重开和渲染 | 302.18、135.12、145.81 毫秒，中位数 145.81 毫秒；覆盖一个短会话 |
| 提交到本地模型入口 | 环回 OpenAI SSE，原生发送，已校验实际会话与历史 | 冷 1,673.60 毫秒，热 366.47 毫秒，各三轮中位数。包含本地前端、IPC、Runtime 和 provider 入口 |
| 提交到整段回复可见 | 短合成回复包含一个文本 chunk，三轮中位数 | 冷 1,908.63 毫秒，热 485.64 毫秒。生产流式吞吐及云首 Token 另测 |
| 流式首段可见 | 环回模型发送两段 SSE，各两次冷、热，同轮两段相隔 1,000 毫秒 | 首段在四次流结束之前可见。提交至首段冷样本为 1,874.61 和 1,402.22 毫秒，热样本为 524.98 和 535.88 毫秒 |
| 源码空闲内存 | 3 轮，输入可用后 30 秒，最后 15 秒采样 | 总工作集 1,296,480,256 字节，总私有内存 1,006,673,920 字节，Runtime 工作集 279,707,648 字节，8 个进程。均为各轮中位数的中位数 |
| 长事件数组的查询提取 | 50,002 个事件，500 次函数采样 | 0.2424 毫秒中位数。覆盖事件数组内最新回合提取 |
| nbfast 复用 | 128 引用分页，以及同一文件的 8 个范围 | 30,000 次分页中位批次 23.3203 毫秒，8 个范围合计一次文件读取 |
| SQLite 记忆写入 | 临时主体，50 次串行快照写入，读回 50 行 | 中位数 2.216 毫秒，P95 3.190 毫秒。使用基线产物，包含 Worker 和文件锁等本地开销 |
| 进程树空闲 CPU | 6.2.3 隔离分支含删除修复与正在核验的建议修复，三轮 30 秒内最后 15 秒，只计算同一 PID 与创建时间的进程快照间隔 | 各轮中位数为单逻辑核 7.861%、13.010% 和 8.103%。作为后台调度实施前的 Windows 参照 |
| FTS5 中英混合检索 | 10,000 篇合成知识文档，50 次新连接的查询 | Top-5 命中 50/50，旧分词参考 40/50。查询 P95 12.18 毫秒，建索引 RSS 峰值增加 12.88 MiB。范围为索引 API |
| 旧版历史的宿主分页 | 5 MiB 合成正文，V0 压缩输入 2,843,662 字节，经真实恢复产生 83 条事件 | 读回全部 83 条，响应约 10.67 MB，总时 767 毫秒。会话原件和迁移备份哈希保持一致 |
| 大历史渲染 | 同一 V0 合成历史，真实 Electron 先冷打开，再重启恢复 | 列表读取 19 和 14 毫秒，首次查看消息 2,020 和 529 毫秒（样本各一次，包含 500 毫秒观测窗口，重启后会话已还原）。冷打开最长主线程任务 1,407 毫秒，重开为 127 毫秒。正文尾部一致、页面错误为零 |
| 大量技能 | 512 项合成技能，真实 Desktop 与拓展坞 | 原生清单 984.41 毫秒，打开技能页至目标行可见 672.10 毫秒，Host 技能目录查询 861.42 毫秒。单次全产品样本，全部生成项在原生清单中通过断言 |

运行回执在 `D:/dshshequ/.desktop-build/artifacts/evolution-7.0-phase-0`。启动及空闲回执文件为 `desktop-packaged-startup.json`、`desktop-source-session-startup.json`、`desktop-source-idle.json`、`desktop-source-cpu-idle.json`。数据库和索引数据在 `sqlite-baseline.json` 与 `local-search-baseline.log`。首轮源码空闲测量因新工作树缺少 17 个忽略的插件入口未取得样本，复用相同基线提交中对应包的已构建产物且核对入口哈希后重测。其他桌面会话、操作系统缓存及短采样窗口会影响重复结果。只有同条件重复比较才用于性能门禁。

历史输入取自仓库公开的 `test/fixtures/v0-history-fixture.mjs` 合成语料。宿主回执为 `synthetic-history-host-final.json`，Renderer 回执为 `synthetic-history-renderer.json`。宿主诊断对发布版 JSONL 后端使用模块导出命名空间，并将同源根地址的启动重定向规范化后检查。技能回执为 `skill-inventory-512-source.log`，流式回执为 `desktop-source-session-stream.json`。以上工作负载复用隔离 Home，未访问用户原始历史。

## nbfast 的真实工具调用基线

合成仓库和固定 Task Board 样本在注册的宿主工具上实际执行。每条路径做七次，验证文件数、行号、内容与版本摘要。使用已经校验 SHA-256 的 DeepSeek-V3.2 分词器及公开格式离线计数。对照为 nbfast 的历史基线 `bf5b1b3aa54466d4df5b28dc500427835f2a4d93`，当前端为 6.2.3 源码中的同一 nbfast 版本。记录在证据目录的 `nbfast-search/wire-traces.json` 与 `token-results.json`。

| 场景 | 历史原常驻路径 | 6.2.3 常驻概览 | 6.2.3 冷发现 |
| --- | --- | --- | --- |
| 48 文件扫描 | 6,548 Token，13.62 毫秒 | 3,519 Token，28.86 毫秒 | 5,514 Token |
| 深定位并核对原文 | 18,421 Token，13.34 毫秒 | 9,237 Token，30.43 毫秒 | 11,932 Token |
| Task Board 宽查询 | 7,154 Token，11.34 毫秒 | 5,557 Token，22.90 毫秒 | 7,912 Token |
| 短查询 | 2,899 Token，11.50 毫秒 | 2,818 Token，25.61 毫秒 | 4,783 Token |

表中 Token 包括已暴露工具定义和交互步骤，耗时是宿主工具本地执行与呈现。实际计费、缓存、推理和生成答复属于后续验收。短查询的冷发现结果与宽查询的本地耗时一并保留，作为效果选择的数据。

## 复跑

- `node --experimental-transform-types scripts/benchmark-agent-workbench.mjs`。
- 在桌面目录执行 `node scripts/measure-session-startup.mjs --source --iterations=3 --output <D盘回执绝对路径>`。它直接启动 Electron 源入口，使用真实 UI 提交和回读，调用的环回模型只生成合成文本。
- 在同一命令加 `--stream-gap-ms=1000` 记录环回首段的发送与 UI 可见时间。
- `node scripts/measure-packaged-memory.mjs --source --iterations=3 --idle-ms=30000 --sample-ms=2000 --window-ms=15000`。这条命令在桌面目录执行。
- 在桌面目录以 `node scripts/verify-history-host-performance.mjs <合成 V0 文件> <回执绝对路径> --electron-host` 和 `node scripts/verify-large-legacy-history.mjs <同一输入> <回执绝对路径>` 分别记录宿主与 Renderer。
- 初始化 512 项技能的观测命令为 `node scripts/verify-skill-discovery.mjs --fixture-skills=512`，从桌面目录运行。
- 已有打包应用的独立启动诊断运行 `node scripts/measure-packaged-startup.mjs --iterations=3`，通过本机进程启动检查。

## 尚待扩展的开发前基线

正在运行的后台任务资源、跨多页大量历史、搜索端到端延迟和长流输出需要进一步工作负载。低内存设备和 Windows 机械硬盘需相应机器或公开记录的真实环境。提供商计量、真实云模型的首 Token 和质量留给授权后的基准。以上缺口涉及的优化在建立各自基线后进入前后对照。
