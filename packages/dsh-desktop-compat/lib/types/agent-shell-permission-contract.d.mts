/** @param {string} dshHome */
export function agentShellPermissionPath(dshHome: string): string;
/**
 * A missing file retains per-command approval. An invalid policy disables access.
 * @param {string} [raw]
 */
export function parseAgentShellPermission(raw?: string): Readonly<{
    mode: "off";
    valid: false;
}> | Readonly<{
    mode: "off" | "ask" | "allow";
    valid: true;
}>;
/** @param {unknown} value */
export function serializeAgentShellPermission(value: unknown): string;
export const AGENT_SHELL_PERMISSION_FILE: "desktop-agent-shell.json";
export const AGENT_SHELL_PERMISSION_MODES: readonly ["off", "ask", "allow"];
export const INVALID_AGENT_SHELL_PERMISSION: Readonly<{
    mode: "off";
    valid: false;
}>;
