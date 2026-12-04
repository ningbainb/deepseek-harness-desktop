import type { AcpProbeResult } from './types.ts';
export declare function probeError(agentId: string, error: 'REQUEST_TIMEOUT' | 'PROBE_CANCELLED'): AcpProbeResult;
interface ProbeRequest {
    key: string;
    agentId: string;
    deadline: number;
    force?: boolean;
    negotiate(signal: AbortSignal): Promise<AcpProbeResult>;
}
/** Own startup-only probes until their subprocesses close. Live sessions have their own lifecycle. */
export declare class AcpStartupProbes {
    private readonly pending;
    private readonly running;
    private readonly cache;
    private closed;
    request(request: ProbeRequest): Promise<AcpProbeResult>;
    invalidateAgent(agentId: string): void;
    close(): Promise<void>;
    private cancel;
    private expire;
    private drain;
    private run;
}
export {};
