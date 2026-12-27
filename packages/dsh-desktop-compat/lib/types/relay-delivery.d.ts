export interface RelayFailure {
    code?: string;
    status?: number;
    message?: string;
    requestId?: string;
    traceId?: string;
}
export type RelayRejection = 'account-quota' | 'key-quota' | 'permission' | 'auth';
declare const outcomes: readonly ["account-quota", "key-quota", "permission", "auth", "running", "completed", "tools", "length", "cancelled", "timeout", "interrupted", "transport", "rate-limit", "server", "invalid", "other"];
export type RelayOutcome = typeof outcomes[number];
export declare const RELAY_TRACE_LIMIT = 32;
export declare function isUpstreamId(value: unknown): value is string;
/** Memory-only, value-free diagnostic fields. Never include the headers,
 * prompt, generated text, account, session, model name or raw SDK error. */
export interface RelayTrace {
    id: string;
    firstId?: string;
    attempt: number;
    attached: boolean;
    purpose: 'chat' | 'compaction' | 'other';
    startedAt: number;
    firstOutputMs?: number;
    durationMs?: number;
    status?: number;
    upstreamId?: string;
    result: RelayOutcome;
}
export interface RelayHistory {
    read(): readonly RelayTrace[];
    clear(): void;
}
/** Rebuild the allowlisted view at the local bridge and before copying.
 * A newer plugin may supply fields that do not belong in a support report. */
export declare function relayTraceView(input: unknown): RelayTrace[];
/** The adapter maps both invalid credentials and a valid, unfunded account
 * to AUTH. Some gateways also wrap the same rejection in 429, 5xx or SSE. */
export declare function relayRejection(failure: RelayFailure): RelayRejection | undefined;
/** Some relays emit output accounting even when they lose the text stream. */
export declare function reportedOutput(usage: {
    outputTokens?: number;
    reasoningTokens?: number;
}): boolean;
/** A failed request can still have reached the upstream model. Keep the
 * retry decision and the interrupted message warning on the same evidence. */
export declare function deliveryUncertain(failure: RelayFailure): boolean;
export {};
