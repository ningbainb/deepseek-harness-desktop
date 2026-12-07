import { type SessionEvent, type SessionHeader, type SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence';
import { type GrowthCaptureReference, type GrowthObservationSource } from '../core/growth-observations.ts';
export type GrowthCapturePersistence = Pick<SessionPersistence, 'open'>;
interface GrowthInputEvidence {
    kind: GrowthObservationSource['kind'];
    seq: SessionSeq;
    time: number;
    digest: string;
}
export declare function isNormalGrowthSessionHeader(header: SessionHeader): boolean;
export declare function directGrowthMemoryRequestBody(event: SessionEvent): string | undefined;
export declare function readGrowthInputEvidence(event: SessionEvent): GrowthInputEvidence | undefined;
/** Verify the original durable source at exact positions. The backend owns physical log validation. */
export declare function verifyDurableGrowthCapture(persistence: GrowthCapturePersistence, reference: GrowthCaptureReference, isCurrent: () => boolean | Promise<boolean>): Promise<'verified' | 'invalid' | 'retry'>;
export {};
//# sourceMappingURL=turn-growth-durable-source.d.ts.map