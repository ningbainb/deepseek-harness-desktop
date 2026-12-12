# dsh-value-mode

[English](README.md) | 中文

DeepSeek Harness 性价比模式（Value Mode）V2 插件：由专家主控模型理解、拆解、派发和汇总任务，按需使用副模型子代理完成局部工作，在交付质量与模型成本之间取得平衡。

## 功能特性

- 路由请求仅在模型未变或目标明确支持时保留继承的推理档位。显式配置的目标档位仍由 SDK 正常校验，其他请求设置保持不变。
- 性价比模式预设通过官方 `0.2.0-rc.2` 预设注册表声明；模型设置尚未完成时，预设仍可在会话中选择。
- 用户确认专家主控模型（Expert Controller）并选择副模型 / 子代理执行模型（Subagent Worker），直接复用已配置好的 DSH 供应商，无需重复填写 API Key。未明确配置主控时，自动预选并兜底使用当前默认模型。
- 设置页、快捷入口和配置向导使用原生 Host 模型目录，浏览器不读取 API Key。并发查询合并，成功列表最多复用 30 秒；运行时、适配器、设置或凭据发生变化时失效。查询超过十秒结束加载并提供重试；部分供应商失败不影响已成功获取的模型。
- 内置三档运行策略：
  - **更省（Saver）**：优先由主控直接处理，只在需要并行或明确拆分时派发子代理。
  - **智能平衡（Balanced - 默认）**：复杂架构、疑难问题和重要改动按需派发副模型，并由主控复核。
  - **更强（Powerful）**：更积极地派发并行子任务，主控统一审查结果和风险。
- 普通模式保留深度为 1 的 `subagent` / `subagent_fork`；开启 Agent Team 后由官方 Team Profile 切换到 `spawn_teammate` 和共享任务板。副模型只完成被派发的单项任务，不继续派发或调用专家。
- 本地 SDK 子代理默认共用 16 次模型请求额度，重试计入额度。子代理回执触发的自动续跑沿用当前额度。可在高级设置与成本护栏中调整上限，新值在下一次用户回合生效。填 0 可停止子代理模型请求。
- 当前配置在 Host 重启后保留请求准入记录、委派归属和 SDK 报告的 Token 用量。中断的请求继续占用原任务的额度，缺少计量时保留为未知用量。
- Workflow 使用官方 `0.2.0-rc.2` PTC Runtime，统一复用其沙箱、取消和清理契约。
- `consult_expert` 和 `ManualExpertToggle` 保留为兼容导出，但不再作为主控路由或可见重复按钮。
- V2 会话级独立覆写：支持在顶栏气泡中针对当前会话单独微调策略或专家主控，不污染全局默认配置。
- V2 成本与调用分析：实时统计会话内专家主控与副模型子代理调用次数、Token 消耗及副模型调用占比。
- V2 智能自愈与高风险审查：支持连续失败自动升级建议，并在涉及安全、数据迁移、升级器等关键修改时自动触发专家审查。
- V2 兼容咨询历史抽屉：可在顶栏浮层中随时展开回顾本会话旧版专家咨询结论摘要与耗时。
- 安全降级机制：模型未配置完整或供应商临时不可用时，平滑回退为普通 DSH 模型执行，零报错。
- 深度 Web GUI & Desktop 集成：会话顶栏状态徽章与快捷控制气泡、首次选择时的配置引导和插件配置中心设置卡片。

## 安装方式

### DeepSeek Harness Desktop

本插件已内置于 DeepSeek Harness Desktop 3.2.0+，随桌面版 profile 直接开箱即用。

### 独立 DSH 安装

如在独立 DSH 运行时中使用，可按标准 bundle 方式添加：

```sh
pnpm install
pnpm --filter @ningbainb/dsh-value-mode build
dsh plugin --profile web add link:$(pwd)/packages/dsh-value-mode
```

安装完成后重启 `dsh web` 即可。

## 配置使用

在会话顶部选择 **性价比模式** 后，首次会自动打开非阻塞式配置引导：

1. 确认专家主控模型（默认预选当前默认模型）；
2. 选择副模型 / 子代理执行模型；
3. 选择运行策略（默认智能平衡）；
4. 点击“完成配置并开启”。配置按模型、策略、enabled 顺序提交，任一步失败都保持关闭。

也可以进入 **设置 -> Web UI 插件 -> 性价比模式** 进行完整调整。

需要估算子代理费用时，在 `cordis.patch.yml` 的现有 `ui-value-mode` 条目中填写每百万 Token 费率。供应商和模型必须精确匹配。以下为合成示例费率。

```yaml
- id: ui-value-mode
  config:
    requestTariffs:
      - provider: example-provider
        model: example-worker
        currency: CNY
        uncachedInputPerMillion: '3'
        cacheReadPerMillion: '0.2'
        cacheWritePerMillion: '0.5'
        outputPerMillion: '9'
```

请求准入时保存当时的费率。如果推理按不同费率计价，可另填 `reasoningPerMillion`。推理 Token 已包含在输出中，只按对应费率计算一次。分开计费时如供应商没有提供推理用量，费用记为未知。向性价比模式查询最近一次委派的费用估算，可查看按币种汇总的金额和费用未知的请求数。

## 开发与测试

```sh
pnpm --filter @ningbainb/dsh-value-mode typecheck
pnpm --filter @ningbainb/dsh-value-mode test
pnpm --filter @ningbainb/dsh-value-mode build
```

## 许可证

BSD-3-Clause
