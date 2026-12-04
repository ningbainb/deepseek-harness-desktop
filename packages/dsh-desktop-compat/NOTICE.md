# ACP host interoperability

The host implements the public [Agent Client Protocol v1 specification](https://agentclientprotocol.com/protocol/v1/overview) (Apache-2.0). The source, version, license and adaptation notes for the supported external engines appear in the [ACP workbench notice](../dsh-llm-antigravity/NOTICE.md).

## Conversation capability routing

The session-scoped connector uses the [MCP TypeScript Client SDK 2.2.0](https://github.com/modelcontextprotocol/typescript-sdk/tree/v2.2.0) for transport and negotiation. Its manifest declares MIT and the upstream [license](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.2.0/LICENSE) documents the transition to Apache-2.0. Tool projection uses the public interface of the pinned [DeepSeek Harness MCP SDK 0.2.3-alpha.2](https://www.npmjs.com/package/@deepseek-ai/dsh-mcp-client/v/0.2.3-alpha.2) (MIT). Session authorization and tool activation are implemented in this repository.

The compact initial catalog follows the progressive-disclosure idea described in the [DeerFlow skills guide](https://github.com/bytedance/deer-flow/blob/main/docs/guide/skills-and-tools.md) (MIT). On-demand connector activation follows the extension model documented by [goose](https://block.github.io/goose/) (Apache-2.0). The integration uses first-party DSH code and the published SDKs above.

## Market skin profile patches

The profile patch reader uses [yaml 2.9.0](https://github.com/eemeli/yaml/tree/v2.9.0) (ISC), the same parser version used by Desktop. Market row ownership and source edits are implemented in this repository.
