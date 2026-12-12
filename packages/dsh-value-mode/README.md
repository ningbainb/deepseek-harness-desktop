# dsh-value-mode

English | [中文](README.zh.md)

Value Mode (性价比模式) V2 plugin for DeepSeek Harness (DSH): uses an expert controller to understand, split, delegate, review, and deliver each task, with a configured subagent worker model for bounded delegated work.

## Features

- Routed requests retain inherited reasoning effort only for the same model or a destination that explicitly supports it. Explicit destination effort remains subject to normal SDK validation; other request settings are preserved.
- The named Value Mode preset is declared through the official `0.2.0-rc.2` agent preset registry and remains selectable while its model settings are incomplete.
- Expert Controller Model (专家主控模型) and Subagent Worker Model (副模型 / 子代理执行模型) are selected from existing DSH providers. If no controller is explicitly configured, the current default model is preselected and used as a runtime fallback.
- The settings, quick entry and setup guide use the native Host model catalog without reading API keys in the browser. Concurrent reads are shared and successful lists reused for up to 30 seconds; runtime, adapter, settings or credential changes invalidate that reuse. A ten-second query deadline ends loading with a retry action; partial provider failures preserve the usable models.
- Three built-in operating strategies:
  - **Saver (更省)**: Prefer direct controller work; delegate only when a task is clearly split or benefits from parallelism.
  - **Balanced (智能平衡 - Default)**: Delegate complex design, difficult issues, and important changes as needed, then review centrally.
  - **Powerful (更强)**: Delegate parallel subtasks proactively while the controller owns review and risk decisions.
- Normal mode keeps `subagent` and `subagent_fork` at depth 1. When Agent Team is enabled, the official Team Profile switches delegation to `spawn_teammate` and the shared task board. Worker agents complete bounded tasks and do not delegate again or call the expert.
- Local SDK subagents share a work allowance of 16 model requests by default, including retries. Automatic worker notices retain the current allowance. Change the shared limit under Advanced Cost Guardrails for the next user turn. A limit of 0 stops delegated model requests.
- The active profile keeps request admissions, relay attribution and reported SDK token usage through a Host restart. An interrupted admission stays charged to its original task, with unknown usage when the meter is missing.
- Workflow execution uses the official `0.2.0-rc.2` PTC Runtime with its sandbox, cancellation and cleanup contracts.
- `consult_expert` and `ManualExpertToggle` remain compatibility exports, but are no longer used as the primary route or registered as duplicate visible buttons.
- V2 Session-Scoped Overrides: Supports tuning strategy or expert controller for the active session without mutating global defaults.
- V2 Call Analytics: Real-time tracking of expert-controller and subagent-worker calls, token usage, and worker call share.
- V2 Intelligent Escalation & Risk Triggers: Offers controller review guidance upon consecutive failures and high-risk changes.
- V2 Compatibility Consultation History Drawer: Expandable session drawer for legacy expert-consultation summaries and durations.
- Safe graceful degradation: Automatically falls back to standard model execution when models are unconfigured or unavailable, preventing errors or crashes.
- Seamless Desktop & Web GUI integration: Session header status chip, first-use setup guide, quick-switcher popover, and plugin settings card.

## Install

### DeepSeek Harness Desktop

This plugin is directly built into DeepSeek Harness Desktop 3.2.0+. It is pre-installed in the desktop profile and ready to use.

### Standalone DSH Installation

For a standalone DSH installation, add the package to your profile:

```sh
pnpm install
pnpm --filter @ningbainb/dsh-value-mode build
dsh plugin --profile web add link:$(pwd)/packages/dsh-value-mode
```

Restart `dsh web` after installation.

## Configuration

Select **Value Mode** in the session header. On first entry, a non-blocking setup guide opens automatically:

1. Confirm the **Expert Controller Model** (the current default model is preselected).
2. Select the **Subagent Worker Model**.
3. Select a strategy (**Saver**, **Balanced**, or **Powerful**; Balanced is the default).
4. Click **Complete setup and enable**. Model routes, strategy, and `enabled` are committed in order; failures leave the mode disabled.

Use **Settings -> Web UI Plugins -> Value Mode** for full adjustments.

For an optional delegated-cost estimate, add rates per million tokens to the existing `ui-value-mode` entry in `cordis.patch.yml`. Match the provider and model exactly. These example rates are synthetic.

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

Admissions retain the rates in effect at dispatch. Set `reasoningPerMillion` if reasoning has a separate rate. Reasoning tokens count once within output. If the rates differ and the provider omits the split, the request has unknown cost. Ask Value Mode for the latest delegated task's estimate to see separate currency totals alongside the number of requests with unknown cost.

## Development

```sh
pnpm --filter @ningbainb/dsh-value-mode typecheck
pnpm --filter @ningbainb/dsh-value-mode test
pnpm --filter @ningbainb/dsh-value-mode build
```

## License

BSD-3-Clause
