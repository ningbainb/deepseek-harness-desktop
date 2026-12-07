# nbfast 引用项目补充核查

本页记录 2026-12-07 核查的版本。既有 nbfast 依赖和第三方声明有独立的维护位置。 [nbfast NOTICE](../../../packages/nbfast/NOTICE.md)

## dsh-ops

T-Auto/dsh-ops 主分支为 `1caf4df2ab9d9afb6a67ff69c59770a60665ad21`，包版本 0.5.7。工具结果引用绑定通过可信载体提供的作用域、生产工具、内容版本和租期。在读结果时重新检查。Rust 内核按调用启动 worker，对源数据和响应大小有界，局部失效可从原始载体解释。测试验证隐藏生产者与跨会话拒绝、分页精确拼回一个很长的行、对象上限和特殊文件拒绝。Native 和 PTC 有各自的权威入口，子进程启动与文件关锁是成本来源。DSH 复用既有 TypeScript Host、范围验证及精确结果回读，借鉴引用可读性及结果保全。MIT 适用于根项目，复制重要代码时随附版权和许可证，本阶段只参考设计。 [固定源码](https://github.com/T-Auto/dsh-ops/blob/1caf4df2ab9d9afb6a67ff69c59770a60665ad21/native/crates/ops-results/src/references.rs) [Native 测试](https://github.com/T-Auto/dsh-ops/blob/1caf4df2ab9d9afb6a67ff69c59770a60665ad21/test/native-result.test.mjs) [缓存测试](https://github.com/T-Auto/dsh-ops/blob/1caf4df2ab9d9afb6a67ff69c59770a60665ad21/native/crates/ops-results/src/cache_tests.rs) [许可证](https://github.com/T-Auto/dsh-ops/blob/1caf4df2ab9d9afb6a67ff69c59770a60665ad21/LICENSE)

## node-ignore

kaelzhang/node-ignore 的 HEAD 与 7.0.17 均为 `10d50986a78ecec078559f4f72fdafdd4417cd65`。零运行依赖。规则处理路径分隔符、`**`、反向规则及 Git glob 字符类，测试将规则判定与 `git check-ignore` 对照，Git 对照有平台执行边界。规则处理成本取决于配置与路径集合，忽略匹配之后仍由 nbfast 校验真实路径访问和依据的文件版本。保留既有 MIT 署名及许可证。 [规则实现](https://github.com/kaelzhang/node-ignore/blob/10d50986a78ecec078559f4f72fdafdd4417cd65/index.js) [Git 对照测试](https://github.com/kaelzhang/node-ignore/blob/10d50986a78ecec078559f4f72fdafdd4417cd65/test/git-check-ignore.test.js) [许可证](https://github.com/kaelzhang/node-ignore/blob/10d50986a78ecec078559f4f72fdafdd4417cd65/LICENSE-MIT)

## 工作树接入

ast-grep、RTK、Repomix 和 Aider 的固定版本源码、测试、许可证和实现边界见 [效率研究](efficiency.md)。现有 nbfast 已通过官方 SDK 在同一作用域披露工具并回读授权原文。开源参考仅依据实际源码和测试内容，未运行上游测试，未新增运行时依赖。对外第三方署名需要随实际复用或运行依赖更新。
