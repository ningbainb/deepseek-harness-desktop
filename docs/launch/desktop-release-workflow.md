# DeepSeek Harness Desktop three-platform release workflow

## 7.0.0 download mirror

The mirror serves the 13 assets from the verified `desktop-v7.0.0` compatibility release. The website retains a direct link to GitHub Releases. Retiring the 5.5.0 R2 copy reclaimed 1,573,800,156 bytes. Existing 5.5.0 mirror URLs redirect to the corresponding GitHub assets. [Public release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v7.0.0) · [Mirror checksums](https://download.1521003.xyz/releases/desktop-v7.0.0/SHA256SUMS.txt)

All 13 public mirror assets matched GitHub byte sizes and SHA-256 digests. The four installers returned matching HTTP 206 ranges. Direct probes in Beijing, Guangzhou, Nanjing, Shanghai and Chengdu received HTTP 206 for the Windows installer. The updater router extracted from the published Windows installer read matching bytes from the mirror and, with a simulated mirror HTTP 429, retried on GitHub with the same installer SHA-512. [Mainland probes](https://api.globalping.io/v1/measurements/2weLasnrktKEH90it00021f3n)

## 6.2.2 release record

Commit 76857ecee3dcefe046ef8728be31f317731cf930 passed Windows x64, macOS arm64 and Linux x64 on native runners. Promotion reused the tested artifacts. All 13 public assets matched GitHub SHA-256 digests, and the Windows installer matched the updater SHA-512. The Windows suite verified in-app download, installation and Profile preservation from Desktop 6.2.1. [Native preflight](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47463320382) · [Promotion](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47470637072) · [Public release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.2)

The website uses GitHub downloads for 6.2.2. The mirror did not have enough free storage for the complete release. Website screenshots come from isolated Windows source verification. [Screenshot provenance](../../website/assets/desktop-6.2.2-preview-provenance.json)

## 6.2.1 release record

Commit 7e2c63dadecaa5de5d40a6e68816016b11521f17 passed Windows x64, macOS arm64 and Linux x64 on their native runners. Promotion published the preflight artifacts. All 13 public assets matched their GitHub digests, and the Windows installer matched the updater SHA-512. [Native preflight](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47443331417) · [Promotion](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47456578462) · [Public release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.1)

The website uses GitHub download URLs for 6.2.1. Screenshots come from the isolated Windows source verification. [Screenshot provenance](../../website/assets/desktop-6.2.1-preview-provenance.json)

## 6.2.0 release record

The exact Desktop 6.2.0 commit 5ec7b28c07b334a36d551d2b2c08b01780b13f2a passed native Windows x64, macOS arm64 and Linux x64 verification. The public release reused the verified preflight artifacts. All 13 asset sizes and SHA-256 digests were checked. The Windows updater metadata matched the installer SHA-512. [Native preflight](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47390671345) · [Promotion](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47399705660) · [Public release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.0)

The website screenshots came from an isolated Windows source build. [Screenshot provenance](../../website/assets/desktop-6.2.0-preview-provenance.json) The mirror matched all public asset bytes and passed HEAD and Range checks. [Mirror checksums](https://download.1521003.xyz/releases/desktop-v6.2.0/SHA256SUMS.txt) Mainland China probes verified the Windows installer range. [Probe results](https://api.globalping.io/v1/measurements/2gE6M1oH6VQdixaiM00021cns)

## 6.1.0 release record

The exact Desktop 6.1.0 commit 678838d375a01941b9df3b66a4083210dfa100fa passed native Windows x64, macOS arm64 and Linux x64 verification. The stable GitHub release reused the preflight artifacts and published them on 2026-12-03 21:20:16 UTC. The Windows matrix verified in-app download from the published 6.0.0 with the complete candidate installer, and the production Setup then verified overlay installation, restart, and data retention. Published sizes and SHA-256 values were checked for all 13 assets. The Windows updater metadata also matched the actual installer size and SHA-512. [Native preflight](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47191861622) · [Promotion](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47205097875) · [Public release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.1.0)

The website screenshots came from an isolated Windows source build. [Screenshot provenance](../../website/assets/desktop-6.1.0-preview-provenance.json) All mirror assets passed full-byte verification, HEAD and Range. [Mirror checksums](https://download.1521003.xyz/releases/desktop-v6.1.0/SHA256SUMS.txt) Mainland probes returned matching ranges for the Windows installer. [Probe results](https://api.globalping.io/v1/measurements/2BWrMsiw9EKljrJw600021cTE)

## 6.0.0 release record

The native preflight passed for Windows x64, macOS arm64 and Linux x64 at `75fd7bc2927db581d8da81aac2b1b860caf4ae4b`. The promotion job matched the archived files to the preflight receipt and published those same bytes. The public stable release went live at 2026-12-02 19:53:22 UTC. The Windows EXE, macOS Preview DMG and ZIP, Linux Preview DEB and all nine supporting files were independently downloaded and matched to their GitHub SHA-256 digests. [Native preflight](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/46942726496) · [Promotion](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/46956583680) · [Public release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.0.0)

The public mirror passed HTTP HEAD, Range and full-file checksum checks for the release payloads. Probes in Beijing, Shanghai, Hangzhou, Nanjing and Changsha each received HTTP 206 for the Windows installer. The updater router extracted from the public Windows installer selected GitHub after a simulated mirror HTTP 429, then read a real range from the GitHub installer. The website screenshots came from an isolated Windows source build. [Mirror checksums](https://download.1521003.xyz/releases/desktop-v6.0.0/SHA256SUMS.txt) · [Mainland probes](https://api.globalping.io/v1/measurements/2S8AGU0rcyZAyNFQW00021c4c) · [Screenshot provenance](../../website/assets/desktop-6.0.0-preview-provenance.json)

For future releases, validate the exact commit on all three native runners and publish only the verified artifacts for that tag. Plugin publication to NPM requires its own version, registry and maintainer approval. [Release workflow](../../.github/workflows/desktop-three-platform-release.yml)

## 5.1.0 release record

This guide records required release gates and the verified 5.1.0 release boundary. [Tag workflow 40199647851](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/40199647851) passed Windows, macOS, Linux and publication at `eb1223ddfee78eccadd76d8022501cd1806d9d3d`. The [public Release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.1.0) was published on 2026-10-25 at 15:09:51 UTC; all five installation assets were independently downloaded and matched to byte sizes, SHA-256, GitHub digests and the combined receipt. This documentation update performs no deployment or external publication action.

## Sources of truth

The Desktop version is `apps/dsh-desktop/package.json`; root `package.json` must agree. Version 5.1.0 uses official NPM Runtime/SDK `0.2.1-rc.2` and Electron `44.0.0`. The checked-in bilingual body is [release notes](release-notes.md); [5.0.1 notes](release-notes-5.0.1.md) remain historical. Public claims must agree with the [Desktop guide](../desktop.md), [compatibility policy](../compatibility-policy.md), [Runtime support policy](../runtime-support-policy.md), [upgrade and rollback guide](../upgrade-and-rollback.md), and [privacy policy](../../PRIVACY.md).

## Channel contract

| Channel | Tag | Package version | Updater metadata | User behavior |
| --- | --- | --- | --- | --- |
| Stable | `desktop-vX.Y.Z` (7.0.0 uses `v7.0.0`) | Final version | `latest.yml` | Default; no prerelease and no automatic downgrade |
| Beta | `desktop-beta-vX.Y.Z-prerelease` | Prerelease version | `beta.yml` | Explicit opt-in; no automatic downgrade |

## Required verification

The macOS and Linux packaging commands share platform validation, updater channel resolution and output directory preparation. Windows retains its installer stages. All three use the workspace pnpm version for the electron-builder fallback when the caller lacks a pnpm user agent. [Native packaging](../../apps/dsh-desktop/scripts/package-native.mjs) · [Package command environment](../../apps/dsh-desktop/scripts/package-command.mjs)

The [three-platform workflow](../../.github/workflows/desktop-three-platform-release.yml) builds Windows x64, macOS arm64 and Linux x64 on their native GitHub Runners. Run it once with `workflow_dispatch` to validate the exact candidate commit without publishing. All three jobs must pass in the same run before creating an authorized `desktop-v5.1.0` tag on that commit. The tag triggers a second complete validation and publication only after all platform jobs pass. Never combine successful jobs from different commits or runs into one release verdict.

When a maintainer authorizes publishing the tested binaries, cancel the tag-triggered run before publication and dispatch the same workflow on `main` with `verified_run` set to the successful preflight run ID. The promotion checks the existing stable tag, source commit, native jobs and artifact receipt from that run, then publishes the original files and the tagged release notes. The required artifacts must still be available in Actions.

Every platform runs `pnpm verify` and `pnpm feature-baseline:check` against official NPM Runtime/SDK `0.2.1-rc.2`. Windows additionally runs the complete source core regression, production packaging and packaged full regression. The direct-start matrix checks clean and preserved Homes, user plugins, settings, sessions, startup faults, repair and built-in fallback without an extra startup choice page. No failed suite may be deleted, silently skipped or given weaker assertions. Local Windows beta receipts do not substitute for the frozen release commit's gates or macOS/Linux native results; original failures remain separate from successful retries.

Windows verifies package integrity, isolated startup, updater metadata, signatures, checksums and manifest. macOS arm64 requires macOS 13 Ventura or later with Electron 44 and verifies its DMG and ZIP, bundled native modules, package integrity and native launch; Linux x64 verifies AppImage and DEB, native modules, package integrity and graphical launch with a working sandbox. macOS/Linux remain Preview with the capability boundaries in the [macOS guide](../macos-preview.md) and [Linux guide](../linux-preview.md). Windows-local results never establish either platform's acceptance or testing of every supported OS version.

The Windows job runs [production Setup acceptance](../../apps/dsh-desktop/scripts/verify-release-installer.mjs) only on a disposable GitHub Runner. It must verify clean installation, separately checksum-verified public 4.3.0, 5.0.0 and 5.0.1 installers each followed by 5.1.0, same-version overlay reinstall, installed startup/restart, byte-for-byte Profile preservation and uninstall preserving isolated user data. The Windows acceptance artifact upload runs even on failure and retains available receipts and screenshots; inspect each scenario's actual result rather than treating artifact presence as a pass. Do not run this script on a maintainer's daily account. Compiled installer fault fixtures verify transaction rollback separately; they are not evidence of a deliberately interrupted production Setup. Physical-machine upgrade, multiple consecutive historical versions, shortcut/registry uniqueness and interrupted production-Setup recovery remain additional manual acceptance boundaries and must be reported as unverified unless separately exercised.

For each historical-version upgrade, capture provider and session state produced by the old executable before installing 5.1.0, then verify preservation through upgrade and relaunch. State seeded only after the new version installs is not evidence of old-version data preservation. The formal gate must retain these pre-upgrade snapshots with its acceptance receipts; the local beta record does not establish this acceptance.

The committed telemetry resource is inert. The official release, Beta, and Preview packaging jobs supply the reviewed first-party HTTPS `/v1/events` endpoint through `DSH_TELEMETRY_ENDPOINT` and use the [shared resource writer](../../apps/dsh-desktop/scripts/write-telemetry-config.mjs) to set the official-build marker. Package verification and Desktop startup use the [same configuration rules](../../apps/dsh-desktop/src/telemetry-config.mjs). CI and `NODE_ENV=test` exclude acceptance activity from product events. Product events contain rotating daily and monthly anonymous actors and bounded categorical outcomes, never model prompts, credentials, conversation bodies, tool results, plugin names, or absolute user paths. Diagnostics remain user-initiated, locally exported, and redacted. Endpoint reachability is not proof of accepted event storage.

## Signing and publication

The Windows Beta workflow uses the [shared signing policy](../../apps/dsh-desktop/src/release-signing.mjs) before dependency installation. It passes a boolean requirement to the installer build and verification jobs. With signing required, missing credentials, an invalid Authenticode signature, or a missing timestamp fails before publication. Without certificate material, an unsigned community release is allowed, and the manifest records `unsigned`. The installer hash remains the baseline integrity check.

The [release metadata command](../../scripts/desktop-release-metadata.mjs) provides exact names for release and Preview uploads and their native checks. Ubuntu 24 also derives the expected DEB and receipt from its checkout before accepting the Ubuntu 22 download. Failed Windows builds retain their separate diagnostic upload.

The Windows release manifest binds the Setup filename to the release version, checks its optional companion blockmap, and reconciles the manifest with the publishable files on disk. The updater metadata must name the same Setup in its legacy path and any active file row. The shared file reader computes both installer digests in one stream and checks for file changes through signature verification. The Windows write command generates the manifest and checksum from the same installer digest. It writes the manifest last and restores the previous checksum if that write fails.

An authorized maintainer must compare the intended channel with updater metadata and inspect the installer, `SHA256SUMS.txt`, `release-manifest.json`, and actual signature state from the same Release. Never overwrite a public tag or asset to hide a failed gate.

Preflight, tag publication and verified promotion share the same finalizer. Preflight writes only QA metadata to its output. Tag publication and promotion verify copies in a temporary directory before moving the complete cohort to the job-owned release directory. The original downloads remain intact, so a failed output can be retried with the same inputs. It checks the three user installers, the macOS updater ZIP and the original platform checksum receipts, then writes the combined checksums and public manifest. Verified promotion also checks the run and archived evidence. Record the byte sizes and SHA-256 of the files listed in the public release. [Release asset finalizer](../../scripts/finalize-three-platform-receipts.mjs)

Promote public website metadata and downloads only after verifying the public files. The 5.1.0 release completed this check. Same-version local beta users upgrade by downloading and installing over the current installation. Deploy Pages separately by `workflow_dispatch` only when authorized, then verify the public site, screenshots, privacy policy and all platform downloads. [Pages workflow](../../.github/workflows/pages.yml)

The published 5.1.0 screenshots use the original Windows QA screenshots from the final tag. The Linux 5.1.0 record covers Ubuntu 22.04. The earlier Ubuntu 24 evidence has its own record. [Windows screenshot provenance](../screenshots/desktop-5.1.0/provenance.json)

Formal 5.1.0 gates passed source core 28/28, full packaged regression 44/44 without waivers, Windows Desktop tests 1943/1943 with zero skips; macOS/Linux each passed 1906 with 37 existing platform skips and zero failures out of 1943; scripts passed 213/213 on each platform. All packages are unsigned; macOS is unnotarized Preview on arm64/macOS 13+, and Linux remains Preview. Actual public Setup/ZIP/DEB payloads were inspected for the formal telemetry endpoint and `officialBuild: true`. Configuration presence is not production-event submission or storage acceptance; neither was exercised.

## Stable download mirror

Windows clients can discover a stable release as soon as GitHub publishes it. If the primary transfer breaks before the mirror recognizes the tag, the client can receive a second error (HTTP 404). Prepare the mirror configuration before promotion. For a GitHub-backed mirror, record the public asset IDs and compare names, sizes and SHA-256 digests with the verified release inventory immediately after publication. Pin the immutable asset paths without signed query strings and activate the verified routes while the independent full downloads run.

Check `latest.yml`, the blockmap and the first 64 KiB of Setup on the public mirror. In an isolated previous-version client, exercise both empty and populated installer caches. To check failover, interrupt only the GitHub Setup transfer in that test process. Record the actual source, the ready state and the downloaded installer's SHA-512. A selected download preference alone does not establish which route served the file.

Publish each authorized stable tag to `https://download.1521003.xyz/releases/<tag>/<asset>` from the public GitHub Release after native acceptance. Mirror the installers, updater metadata and payloads (including blockmaps), `SHA256SUMS.txt`, and `release-manifest.json`. Download the mirrored files over public HTTPS and compare their byte sizes and SHA-256 with the GitHub release. Check HTTP Range, installer and updater fallback to GitHub, and an unproxied mainland China sample before listing the tag on the website. Update the verified tags in [website download routing](../../website/release-stats.mjs) when those checks pass.

Desktop ships `https://download.1521003.xyz/releases/` as a candidate for its own GitHub release assets. In mainland China, `auto` may try a healthy mirror first when it reads a download sample faster or GitHub is unavailable. GitHub remains first elsewhere and serves as the fallback for `429`, unavailability, or a failed transfer. The installed client probes the configured sources, while the website uses the verified tag list. Verify the packaged updater as part of release acceptance.

Keep the R2 bucket private behind Workers Free. Both public hostnames share the global ceiling of 50,000 accepted download requests per UTC day. Count HEAD and Range requests against the ceiling, issue at most one R2 read per accepted request, and stop before accessing R2 once the ceiling is reached. Check account-wide free storage and request headroom before adding each release. Keep the GitHub Release link available on the website.

## Handoff template

```text
Scope: Desktop <version>, proposed <stable|beta>; no external publication action taken.
Version evidence: root and Desktop package versions.
Checks: exact commands and pass/fail results, including packaged direct-start matrix.
Artifacts: local paths or none; actual signature status.
Download mirror: follow the Stable download mirror checklist and record the mirror URL, public SHA-256 and Range results, mainland direct sample, and GitHub fallback. Record whether the packaged updater ships the mirror by default.
Open risks: dirty files, failed gates, or none.
Required next authority: explicit maintainer decision for any external action.
```
