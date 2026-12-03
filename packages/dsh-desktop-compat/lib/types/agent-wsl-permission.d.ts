import { type AGENT_SHELL_PERMISSION_MODES } from './agent-shell-permission-contract.mjs';
export type AgentWslPermission = typeof AGENT_SHELL_PERMISSION_MODES[number];
/** Missing settings retain the original per-call approval. Corrupt settings fail closed. */
export declare function parseAgentWslPermission(raw?: string): AgentWslPermission;
export declare function currentAgentWslPermission(environment?: NodeJS.ProcessEnv): AgentWslPermission;
