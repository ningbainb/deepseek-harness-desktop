# ningbainbdsh

English | [中文](README.zh.md)

The community workbench suite installs functional plugins through one Cordis bundle. The catalog identifies the original package and license of each component. Skins and particle effects stay in the existing appearance settings.

**ningbainb** designed and maintains this suite's composition and catalog. Component authors and licenses are listed in the catalog and in the original packages.

## Desktop

Desktop loads this suite’s own feature plugins on a new profile, including Live Stats in the conversation. Turning a plugin off in native settings takes effect on subsequent starts. Remote connections, device control and services that use an account keep their individual setup and permission steps.

The native Installed list and the Extension Dock use the same localized module names. Installed descriptions identify the ningbainbdsh suite. Each module's details also show its actual npm package name for configuration, dependency checks and updates.

Desktop applies the suite's `desktop.patch.yml` at the same position in the profile as the original workbench entries. Saved settings, plugin IDs and per-feature permission checks retain their precedence. Desktop repair and platform services run in their original contexts. The catalog is data only and registers no polling, background service or Agent tool.

## Standalone profiles

From a checkout with installed and built workspace dependencies, add `link:<absolute path to packages/dsh-ningbainbdsh>` using the DSH profile's plugin manager. This bundle uses the child plugins' native Cordis patches. Keep its dependencies resolvable from the profile in a hoisted installation. Use one workbench bundle per profile so two standalone carriers do not insert the same IDs. Existing profiles that use `@linxin666/dsh-web-ui-all` keep working. New workspace references use `@ningbainb/dsh-web-ui-all`. Desktop preserves the independently pinned 0.4.4 Pet and Liangshen packages. The [workspace alias map](workspace-aliases.json) records the supported names.

## Maintenance

Add shared workbench modules once to the `children` list in `packages/dsh-web-ui-all/aggregate.yml`. Regenerate that bundle with `node scripts/aggregate.mjs`, then run `node scripts/ningbainbdsh.mjs`. The suite also reads the locked public aggregate and Desktop manifests. `pnpm aggregate:check` detects drift in the mounts, dependencies and catalog.

Catalog names and summaries are available in Chinese and English. The generator reads localized package metadata and Workshop listings matched by exact npm identity. Supply missing product copy in `scripts/ningbainbdsh-copy.mjs`.
