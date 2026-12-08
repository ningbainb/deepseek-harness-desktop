import { SessionId, type Session, type SessionEvent, type SessionHeader, type SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence';
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query';
import { type GrowthCaptureReference, type GrowthObservationSource } from '../core/growth-observations.ts';
export type GrowthCapturePersistence = Pick<SessionPersistence, 'open'>;
type GrowthSourceHandle = Awaited<ReturnType<GrowthCapturePersistence['open']>>;
export interface MemorySessionLifecycle {
    session: Session;
    event: SessionEvent;
    readEvent: SessionQueryEngine['readEvent'];
}
interface GrowthInputEvidence {
    kind: GrowthObservationSource['kind'];
    seq: SessionSeq;
    time: number;
    digest: string;
}
export declare function isNormalGrowthSessionHeader(header: SessionHeader): boolean;
export declare function directGrowthMemoryRequestBody(event: SessionEvent, kind?: GrowthInputEvidence['kind']): string | undefined;
export declare function readGrowthInputEvidence(event: SessionEvent): GrowthInputEvidence | undefined;
export declare function openStoredGrowthSource(persistence: GrowthCapturePersistence, id: SessionId, signal?: AbortSignal): Promise<GrowthSourceHandle | undefined>;
export declare function readExactStoredGrowthEvent(handle: GrowthSourceHandle, seq: number, time: number, signal?: AbortSignal): Promise<SessionEvent | 'missing' | 'invalid'>;
/** Verify the original durable source at exact positions. The backend owns physical log validation. */
export declare function verifyDurableGrowthCapture(persistence: GrowthCapturePersistence, reference: GrowthCaptureReference, isCurrent: () => boolean | Promise<boolean>, checkpointLiveSession?: (id: SessionId) => Promise<boolean>): Promise<'verified' | 'invalid' | 'retry'>;
export {};
//# sourceMappingURL=turn-growth-durable-source.d.ts.map