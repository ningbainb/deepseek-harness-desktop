export interface TurnReuseMemoryItem {
    id: string;
    scope: string;
    preview: string;
    updatedAt: number;
    reason?: string;
}
export interface TurnReuseEvidenceRecord {
    turn: number;
    memories: readonly TurnReuseMemoryItem[];
    skills: readonly string[];
    recordedAt: number;
}
interface TurnTailProps {
    sessionId?: string;
    turn?: {
        turn?: number;
        status?: string;
        endedAt?: number;
        finished?: boolean;
    };
    t?: (key: string, params?: Record<string, string | number>) => string;
}
/**
 * Renders a whisper-quiet, verifiable reuse evidence pill below assistant turns
 * that actually applied saved local memories or invoked skills. Renders nothing
 * when no memory or skill was reused.
 */
export declare function TurnReuseEvidence({ sessionId, turn }: TurnTailProps): import("react").JSX.Element | null;
export {};
//# sourceMappingURL=TurnReuseEvidence.d.ts.map