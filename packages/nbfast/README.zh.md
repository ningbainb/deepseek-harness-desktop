# nbfast

[English](README.md) | 中文

## 能力

nbfast（`@ningbainb/nbfast`）为 DeepSeek Harness 社区桌面版提供省 Token 工具集，支持批量文件范围读取（`fast_read_files`）、统一文件与内容检索（`fast_search`）、带 SHA-256 校验的批量精准编辑（`fast_edit_batch`）、按需工具展开（`fast_discover`）、RFC-4180 表格读取与有界结果引用缓存（`fast_result`）。

桌面集成使用 `/api/nbfast` 和请求头 `x-nbfast: 1`。原有的 `/api/dsh-fast-ops` 和 `x-dsh-fast-ops: 1` 继续访问同一套仅限桌面所有者的设置及缓存。升级会沿用 `dsh-fast-ops.settings.json` 设置文件和 `fast-ops` 配置挂载项。

同时开启批量引导和渐进式工具披露后，本地用户的直接请求可在本轮临时展开最多两个只读工具。例如，请求“查看项目结构”会展开 `fast_repo_map`，不会自动执行。仍可通过 `fast_discover` 用中英文短句手动查找工具。底栏统计本次运行的工具调用次数，包含失败的尝试，不计入目录查询或自动展开。

内容检索可通过 `contextLines` 同时返回当前页命中项周围的代码。相邻片段会合并，每段带行号和检索时读到的文件版本。上下文充分时可用该版本直接发起后续编辑。片段超出内联额度时，可通过 `fast_result` 分页读取返回的 `contextRef`。

一次批量读取只需为同一文件读盘并计算一次摘要，只解码请求的行范围。AST 搜索返回当前页的原文坐标。原生解析器不可用时，字面搜索会统计所有互不重叠的匹配，包括同一行出现的多处匹配。

缓存满时按实际访问顺序回收引用。单份结构化结果超过 16 MiB 容量时，工具返回 `result-exceeds-cache-capacity`。这时可缩小文件行范围、表格选区或搜索范围。已有引用继续遵循原本的有效期和回收规则。

glob 文件页超出预算时先返回路径预览和完整当页的引用。用 `fast_result` 读完这一页，再用 `nextOffset` 进入下一页。没有会话缓存时，游标从首个尚未展示的文件继续。搜索和表格的省量估算只算本次请求页，缓存为后续翻页留存的行不计入。用 `fast_result` 的 `equals` 筛选 `{"matchLines":[5]}` 等复合值时按 JSON 内容匹配，数组顺序须相同，对象键的顺序可以不同。

## 文件工具与按需发现

| **工具** | **用法与返回值** |
| --- | --- |
| `fast_discover` | 用 `{"action":"list","query":"表格"}` 查询候选工具。省略 `query` 可浏览全部按需工具。关键字、`select:<名称>`、`all` 或 `*` 会为当前 Agent 启用匹配项，支持中英文检索。 |
| `fast_find` | 按字面量搜索。只有一个命中行且检索完整时直接返回定位片段。多处命中返回紧凑文件列表和页引用，`nextOffset` 继续下一页。 |
| `fast_follow` | 传页引用和从零起算的本页序号，读取选定文件的命中行、前后文，或在同一版本内继续查找。 |
| `fast_read_files` | 每批最多读 32 个范围。每项分别给出版本、错误或从 1 开始的续读行 `nextOffset`。准备多行精确编辑时，在该范围传 `preserveLineEndings: true` 保留行间的原始换行。默认将 CRLF 显示为 LF。 |
| `fast_search` | 按相对文件或目录做 glob 或 grep。grep 每个结果窗口最多容纳 2,000 个命中。`nextOffset` 用于继续全局检索。溢出窗口从全局 `refOffset` 开始，对应引用的第 0 行。核对 `complete` 和 `truncationReasons` 再判断命中总数。 |
| `fast_edit_batch` | 传入刚读到的 `expectedRevision`，对一个 UTF-8 文件应用 1 至 100 段唯一且互不重叠的编辑。`dryRun: true` 可预览。编码无效或版本冲突时停止写入。 |
| `fast_stat` | 分块计算实际字节数、行数和 SHA-256。目录、二进制文件和不存在的路径各自有对应的返回值。检测到读取期间文件变化时返回 `file-changed`。 |
| `fast_diff` | 比较文件原文与拟写入文本。行号对齐的远距离替换会分开显示，单独修改换行符也会在预览中标明。 |
| `fast_replace` | 在单个文件或目录中预览字面替换，可从 `skippedPaths` 和 `truncationReasons` 查看扫描缺口。用 `dryRun: false` 应用时会重新扫描，并在写入时复核读到的版本。 |
| `fast_read_table` | 按列选择、按零基行号读取 CSV 或 TSV。支持 UTF-8 BOM、引号内换行与文件末尾的空引号记录。溢出时，在缓存配额内保留有序的完整列投影。 |
| `fast_analyze_table` | 分析工作区内带列标题的 UTF-8 CSV 或 TSV，支持 10 万行数据、32 MiB。可预览前 16 列，按指定列统计计数、总和、最小值、最大值和平均值，可选一列进行分组。空单元格与非数字分别报告。大结果通过会话内引用读取。 |
| `fast_result` | 在原会话读取、筛选或投影固定快照。`equals` 最多接受 16 个键，`fields` 最多接受 32 个字段名。字段超出单页预算时使用返回的原始行号，分段示例见下文。 |

## 从仓库概览追到一行代码

探索宽泛的符号时，直接调用常驻的 `fast_search({"mode":"grep","view":"find","pattern":"registerRoute"})` 即可取得候选文件页。也可以通过 `fast_discover({"query":"select:fast_find"})` 启用查找，然后调用 `fast_find({"pattern":"registerRoute"})`。每个元组依次表示路径、命中行数、第一处命中的行号。在响应预算内，一页默认最多展示 48 个文件。选中本页第二项时，把 `refId` 和 `index:1` 传给自动启用的 `fast_follow`。可以加 `after:2` 查看原始上下文，或加 `view:"matches",pattern:"invoice"` 在此文件里定位更具体的字面量。同一页的序号可复用，切到另一页后使用新引用。引用绑定会话、主体、工作区和文件版本。引用过期或版本冲突时重新搜索。超长原文用返回的 `refId`、`rowIndex`、`field` 交给 `fast_result` 分段读取。

文件筛选遵循各级 `.gitignore`，跳过凭据路径和符号链接。扫描目录时默认略过隐藏项，显式路径可以选取普通隐藏文件。每个引用对应一页搜索结果。遇到扫描上限或无法读取的文件时，检查 `complete` 和 `truncationReasons`，此时计数只涵盖已扫描范围。宽查询的省量来自缩短首屏和跟进请求；已知文件和行号时直接用 `fast_read_files`，一次窄查询直接用常驻的 `fast_search`。

想显式取得每个文件的版本，可向 `fast_search` 传以下参数。每个命中文件给出路径、命中行数、第一条命中的行号和本次读取的 SHA-256 版本。

```json
{"mode":"grep","view":"files","pattern":"registerRoute","literal":true,"limit":30}
```

概览按文件分页。`offset` 从 0 开始，`nextOffset` 给出下一批文件的位置，溢出引用从局部第 0 行开始。`totalMatches` 按行计数，同一行出现三次只计一行。`complete: false` 时只统计已扫描的范围。计算概览总数需要扫描符合条件的文件，每次翻页会重新扫描。已知文件路径或只需要一个命中时可直接做行搜索。

选定一个文件后，将它的路径和版本传给 `fast_search` 的 `view: "matches"`，版本参数叫 `expectedRevision`。每个命中行返回首处匹配附近最多 240 个 UTF-16 单元的原文。行号和列号从 1 开始，`endColumn` 指向匹配结束后的第一列，`textStartColumn` 指明片段起始列。省略 `view` 继续使用原有的行首预览。

要看原文，向 `fast_read_files` 传入 `files: [{ path, offset: firstLine, limit: 8, expectedRevision: revision }]`，变量来自选定的概览条目。源文件变化时会报告版本冲突或读取错误，可重新检索再定位。结构性问题可把选定路径交给 `fast_ast_search` 核对语法模式。

## 分段读取大字段

使用 `fast_result` 的 `page` 操作按行分页，可通过 `equals` 筛选、通过 `fields` 选择列。若一行超过字节预算，响应会给出从零开始的原始行号 `rowIndex` 及建议字段名。继续用同一引用读取所需字段。例如，响应给出的行号为 3，字段为 `content`，可使用以下请求。

```json
{"action":"field","refId":"<返回的 refId>","rowIndex":3,"field":"content","maxBytes":16384}
```

依次拼接返回的 `text`。下一次调用沿用相同的引用、行号和字段名，把返回的 `nextStart` 原样传给 `start`，直到 `nextStart` 为 `null`。游标按 UTF-16 代码单元计数，`maxBytes` 限制每段文本经 JSON 编码后的 UTF-8 字节数。`encoding` 为 `"text"` 时，拼接结果就是原字符串。为 `"json"` 时，拼完后解析一次即可还原 JSON 值。每次读取都会检查引用所属会话、访问主体和有效期。

## 语法树工具

使用 `fast_discover` 的 `select:<tool>` 按需启用工具。

| 工具 | 用途 |
| --- | --- |
| `fast_outline` | 读取声明签名、可见性、嵌套层级和行号范围。支持工作区路径和 glob。 |
| `fast_ast_search` | 匹配 `ctx.on($EVENT, $HANDLER)` 等语法模式，返回文件 SHA-256 版本和可选的行上下文。当 `contextEncoding` 为 `'json-text'` 时，用 `fast_result` 分页读取 `contextRef`，按顺序拼接 `text` 字段，再解析 JSON。 |
| `fast_ast_rewrite` | 预览改动和差异。应用时传入 `dryRun: false` 和预览返回的 `expectedRevisions` 路径至 SHA-256 映射。源文件发生变动时停止写入。 |
| `fast_repo_map` | 在 Token 预算内返回按相关性排序的工作区路径和声明签名，应用 Git 忽略规则与凭据过滤。 |

原生解析器或语法库不可用时，大纲标记 `parser: 'fallback'`，搜索可回退到字面匹配，语法级写入要求存在受支持的解析器。设置卡显示解析器可用状态。

大纲包含 Python 类及其方法。字面搜索回退支持跨行匹配，列号按 UTF-16 计算。应用 AST 改写时可以原样传回预览的 `expectedRevisions`。通过 `skippedUnsupportedFiles` 查看不支持的文件数，全部输入均不支持时返回 `unsupported-language`。仓库地图支持 HTML 标签和 CSS 选择器。

## 终端输出

nbfast 可精简长终端输出中的测试成功记录、重复警告、重复构建诊断和长 Git 差异正文，同时保留失败诊断。终端工具返回的输出能放入会话结果缓存时，摘要会附带 `ref://` 引用。通过 `fast_result` 分页并按顺序拼接 `text` 字段，可还原终端工具结果中的 ANSI 序列和原始换行。命令超出官方终端工具自身的捕获上限时，结果会保留工具原有的完整输出文件提示。引用仅限当前主体和会话使用，受缓存保留时长及淘汰策略限制。设置卡提供总开关及 Git、测试、构建的独立控制。

Git 状态分别保留暂存区和工作区的示例。测试摘要保留 TAP 的 SKIP/TODO 原因、失败记录和以回车分隔的诊断，同时可以折叠通过的 Rust 测试。

## 致谢与来源

架构思路借鉴并创造性转化自 [`T-Auto/dsh-ops`](https://github.com/T-Auto/dsh-ops)（MIT 协议），移除冗余 `niubash` 荷载，原生融入桌面端并兼容最新内核。

Windows x64 桌面版随附内置 AST 语言，以及 C、C++、C#、Go、Java、JSON、Python 和 Rust 的原生解析器。对于已核对版本且具备 Windows 预编译件的语法包，打包时裁去其他平台的解析器和生成的 C 编译输入。遇到新版本时保留完整语法包，便于升级后验证兼容性。

[NOTICE.md](NOTICE.md) 记录 ast-grep、node-ignore、Repomix、RTK 和 Aider 的核查版本、许可证及采用方式。

## Agent 工作台

引用分页先检查最近到期时间，必要时才清理整个缓存。每次分页都会校验会话与主体。同一 Host 内，文本编辑、批量替换和 AST 改写按顺序写入同一个文件，重叠工作区也遵循这一顺序。文本编辑与替换在落盘前再次核对文件的 SHA-256，发现冲突时保留编辑器写入的版本。外部编辑器独立于 Host 的写入队列运行。

三种编辑工具均使用当前会话工作区，落盘前再次检查写入权限。只读会话可以预览改动。AST 改写只处理已确认的文件。执行扫描后新增的匹配文件会保留原样。

在 nbfast 设置的「缓存引用池」中展开「引用命中率」，可查看命中、未命中、到期回收和容量回收数量。每次分页查到当前会话和主体可访问的引用，计为一次命中。命中率等于命中次数除以查询总数，首次查询前显示横线。找不到引用或没有访问权限都计为未命中。手动清理保留计数。统计覆盖本次 Host 插件运行期间，仅包含总数和比率。
