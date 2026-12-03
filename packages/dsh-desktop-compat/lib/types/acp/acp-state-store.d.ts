import type { AcpAgentDefinition } from './types.ts';
export declare const SAFE_AGENT_ID: RegExp;
interface SavedSession {
    acpSessionId: string;
    agentId: string;
    cwd: string;
    updatedAt?: string;
    canonicalAgentId?: boolean;
}
export declare class AcpStateStore {
    private readonly agentsPath;
    private readonly sessionsPath;
    constructor(directory: string);
    private agentSnapshot;
    listAgents(): Promise<AcpAgentDefinition[]>;
    private updateAgents;
    setAgent(agent: AcpAgentDefinition): Promise<void>;
    removeAgent(id: string): Promise<boolean>;
    private readSessions;
    resumeRecord(scopedKey: string, legacyKey: string): Promise<SavedSession | undefined>;
    saveResumeRecord(key: string, record: SavedSession & {
        updatedAt: string;
    }): Promise<void>;
}
export {};
