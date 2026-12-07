# 6.2.3 开发前 Windows 基线

2026-12-07，Windows 11 家庭版 26300、AMD Ryzen 7 6800H（8 核 16 线程）、约 15.19 GiB 物理内存、NVMe SSD、Node 24.19.0、pnpm 11.22、Electron 44.7.0。基线提交是 `acd8f41370604bd4496bf7c97382cf9fcb222c40`。使用工作树 `D:/dshshequ/dsh-evolution-700` 与 `scripts/use-build-env.ps1 -Mode test`，运行数据位于 D 盘隔离临时目录。包体启动测量使用 6.2.3 已生成并通过冒烟的测试候选。该候选包含原工作树的已知运行产物差异，因此主要作为同一包体重复运行的参照。

| 测量 | 样本条件 | 观测 |
| --- | --- | --- |
| 打包启动至 renderer | 各三轮，每轮冷启动用新 Home，热启动复用已启动 Home | 冷启动中位数 14.418 秒（14.245 至 70.851 秒），热启动中位数 17.618 秒（16.727 至 17.958 秒）。冷启动第一轮有显著异常且保留 |
| 源码首个会话可输入 | 各三轮，实际 Electron 主入口、原生会话、隔离 Home | 新 Home 中位数 17.202 秒，重开既有 Home 中位数 15.408 秒 |
| 已保留会话可见 | 三次同会话重开和渲染 | 302.18、135.12、145.81 毫秒，中位数 145.81 毫秒；覆盖一个短会话 |
| 提交到本地模型入口 | 环回 OpenAI SSE，原生发送，已校验实际会话与历史 | 冷 1,673.60 毫秒，热 366.47 毫秒，各三轮中位数。包含本地前端、IPC、Runtime 和 provider 入口 |
| 提交到整段回复可见 | 短合成回复包含一个文本 chunk，三轮中位数 | 冷 1,908.63 毫秒，热 485.64 毫秒。生产流式吞吐及云首 Token 另测 |
| 源码空闲内存 | 3 轮，输入可用后 30 秒，最后 15 秒采样 | 总工作集 1,296,480,256 字节，总私有内存 1,006,673,920 字节，Runtime 工作集 279,707,648 字节，8 个进程。均为各轮中位数的中位数 |
| 长事件数组的查询提取 | 50,002 个事件，500 次函数采样 | 0.2424 毫秒中位数。覆盖事件数组内最新回合提取 |
| nbfast 复用 | 128 引用分页，以及同一文件的 8 个范围 | 30,000 次分页中位批次 23.3203 毫秒，8 个范围合计一次文件读取 |
| SQLite 记忆写入 | 临时主体，50 次串行快照写入，读回 50 行 | 中位数 2.216 毫秒，P95 3.190 毫秒。使用基线产物，包含 Worker 和文件锁等本地开销 |

运行回执在 `D:/dshshequ/.desktop-build/artifacts/evolution-7.0-phase-0`。启动及空闲回执文件为 `desktop-packaged-startup.json`、`desktop-source-session-startup.json`、`desktop-source-idle.json`。数据库数据在 `sqlite-baseline.json`。首轮源码空闲测量因新工作树缺少 17 个忽略的插件入口未取得样本，复用相同基线提交中对应包的已构建产物且核对入口哈希后重测。空闲期间其他桌面会话、操作系统缓存及短采样窗口会影响重复结果。只有同条件重复比较才用于性能门禁。

## 复跑

- `node --experimental-transform-types scripts/benchmark-agent-workbench.mjs`。
- 在桌面目录执行 `node scripts/measure-session-startup.mjs --source --iterations=3 --output <D盘回执绝对路径>`。它直接启动 Electron 源入口，使用真实 UI 提交和回读，调用的环回模型只生成合成文本。
- `node scripts/measure-packaged-memory.mjs --source --iterations=3 --idle-ms=30000 --sample-ms=2000 --window-ms=15000`。这条命令在桌面目录执行。
- 已有打包应用的独立启动诊断运行 `node scripts/measure-packaged-startup.mjs --iterations=3`，通过本机进程启动检查。

## 尚待扩展的开发前基线

空闲 CPU、正在运行的后台任务资源、冷历史读与大历史渲染、海量技能、搜索端到端延迟、长流输出和首 Token 需要单独加工作负载。低内存设备和 Windows 机械硬盘需要相应机器或公开记录的真实环境。提供商计量与真实云模型的质量和延迟留给授权后的基准。以上缺口涉及的优化在建立各自基线后进入前后对照。
