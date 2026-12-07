# @ningbainb/dsh-live-stats

English | [中文](README.zh.md)

Live input/output token estimates, rolling one-second generation rates and peaks, and session cost display for DSH Web. Native DSH owns the primary cumulative-usage and average-speed indicators. One compact disclosure shows estimated API cost; expand it by mouse or keyboard for token estimates, the latest rolling rate and step peak. With cost display off, its label is “Live estimates”; empty sessions show no supplement:

```text
≈¥0.05 · Details
```

`~` marks a heuristic token estimate and `≈` marks the calculated API cost. Provider usage replaces the token estimate when it arrives; exact cache accounting continues to come from DSH's durable token-usage projection. A retry replaces the prior estimate for that step, and an aborted turn removes its unsettled estimate.

## What it does

The sidebar keeps Today spending as its single usage entry when that card is mounted, preserving its statistics navigation and collapse controls. Without a usable Today spending card, the compatible balance entry sits below New Session and restores itself after shell replacement or sibling tool insertion. Neither path scans the sidebar for each streamed chat update; balance queries and the standalone usage center remain available.

- **Host half**: registers the replayable `liveTokenUsage` session projection (`ctx.sessionProjections`). The fold estimates input tokens from the surface log plus header/tool framing and turns streamed output increments into timestamped samples. Each sample computes the output-token total in `[t-1000ms, t]`; same-millisecond batches are coalesced, and each step records its latest rolling rate and maximum rolling peak. Usage summaries and final messages correct billing buckets only and never create instantaneous samples. The latest rate remains resident when no new sample arrives; no TPS is shown when a step has no valid streamed sample.
- **Client half**: mounts one localized disclosure in the official conversation composer dock. It reads the session-scoped `liveTokenUsage` projection; estimated token counts are marked `~`, and cost remains marked `≈`. Native usage/average-speed controls, plugin settings and the balance center remain available. Unknown cost or invalid rates are not filled with zero.

The usage center keeps three measurements distinct. Account balance or site quota follows the current session's selected provider; the interface labels wallet funds and quota separately. An unsupported provider, missing record or failed request is labeled unknown and never filled with zero. The `≈` cost is a local estimate using the selected peak/off-peak price period, not an account balance or invoice. Rolling speed is the most recent one-second streamed-output sample; step peak is its maximum for the measured step. Neither is the native whole-session average or a billing rate.

The cumulative card shows token counts by source. Historical records without attribution show an unknown source. Zero-filled adapter usage leaves the local estimate available. Reported reasoning tokens are a subset of the output total. Reasoning stays unknown when the SDK supplies no count.

## Installation

The published npm bundle is `@linxin666/dsh-web-ui-all`. To install only this plugin, use the package name below.

```sh
# Recommended: install directly from npm
dsh plugin --profile web add @linxin666/dsh-live-stats

# Or from the repository (development loop)
git clone https://github.com/ningbainb/deepseek-harness-desktop.git
cd deepseek-harness-desktop
pnpm install && pnpm -r build
dsh plugin --profile web add link:$(pwd)/packages/dsh-live-stats

```

Restart `dsh web`; sessions with usage or rate samples show the compact supplement below the composer.

Alternatively, as a plain overlay row in the personal DSH overlay (`~/.dsh/config.yaml`), hot-reloaded on save:

```yaml
- insert:
    - id: live-stats
      name: '@ningbainb/dsh-live-stats'
      config:
        charsPerToken: 4
        blockOverhead: 4
        roleOverhead: 4
```

All three estimator values are optional (defaults shown).

## Configuration

| Key | Type | Default | Meaning |
|---|---|---|---|
| `charsPerToken` | `number` | `4` | Approximate text characters represented by one token |
| `blockOverhead` | `number` | `4` | Fixed framing tokens assigned to each content block |
| `roleOverhead` | `number` | `4` | Fixed framing tokens assigned to each message or assistant response |
| `showCost` | `boolean` | `true` | Show the current-session estimated API cost in the composer row |
| `priceMode` | `string` | `auto` | Use automatic Beijing-time peak/off-peak pricing, or force `peak` / `offpeak` |

## Export shape

A function/namespace plugin: `inject` / `Config` / `apply`, no default export. The estimator (`./estimator`) and the projection fold (`./projection`) are pure and unit-tested; the client `TpsLine` renders through the runtime's projection hook. The invariant companion registers under `./invariant`.

## Model Experience

### Prompt and tool surface

#### What the model sees

Nothing. The plugin injects no prompt sections, registers no tools, and emits no `session` events of its own — it only consumes the durable stream and the projection carrier's wire path.

#### Token effect

Zero per request.

#### KV Cache effect

No system-prompt contribution, so no cache-stability effect.

## Known Limitations and Deferred Work

- **Balance**: follows the native model picker's current provider. DeepSeek-compatible endpoints return currency and balance details; Sub2API returns wallet funds or subscription/key allowance; New API / One API billing endpoints return site-defined account or token quota, not necessarily USD or wallet funds. Unsupported sites remain unknown. No model requests are made by balance refresh.

- **Heuristic estimates**: input/output totals are character-count heuristics (`~`) until provider usage arrives; exact cache accounting always comes from DSH's durable token-usage projection. Rolling peaks accept only positive streamed increments with non-decreasing timestamps.
- **Web only**: supplementary rates are available in the composer disclosure; there is no TUI equivalent yet.
- **Single active step**: the projection tracks one active step per session and the dock row shows that session's view; concurrent sessions each get their own projection.
- **Density assumption**: `charsPerToken` defaults to 4 characters, which undercounts CJK text and overcounts pure ASCII; tune it per deployment if estimates drift.
- **Cost estimate**: the displayed `≈` amount uses the built-in DeepSeek peak/off-peak rates for the current session and is not a provider invoice; model-specific pricing tables are deferred.

## Security model

Only provider/model identifiers cross the local balance route. Host settings resolve the selected endpoint and its credential reference or API-key record through the official SDK. The service does not search other user homes, send relay keys to the official fallback, follow authenticated redirects, or return raw upstream errors. Remote queries require HTTPS, have an eight-second deadline and a 64 KiB response limit. Cache entries and in-flight queries are isolated by provider, endpoint and credential fingerprint; client model switches retire older results. Local token statistics remain available when balance lookup fails.
