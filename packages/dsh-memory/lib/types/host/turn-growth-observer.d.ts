import { type GrowthCaptureReference, type GrowthObservationGrant, type GrowthObservationSource } from '../core/growth-observations.ts';
import type { MemoryRequestContext } from '../core/service.ts';
import { type MemorySessionLifecycle } from './turn-growth-durable-source.ts';
export { directGrowthMemoryRequestBody } from './turn-growth-durable-source.ts';
type Session = MemorySessionLifecycle['session'];
type SessionEvent = MemorySessionLifecycle['event'];
type SessionSeq = SessionEvent['seq'];
interface DurableGrowthCaptureSink {
    admit(context: MemoryRequestContext, reference: GrowthCaptureReference, revision: number, isCurrent: () => boolean): Promise<boolean>;
    wake(): void;
}
interface GrowthTurnObserverOptions {
    hasActiveGrant(): boolean;
    contextFor(session: Session): MemoryRequestContext | undefined;
    getGrant(context: MemoryRequestContext): GrowthObservationGrant | undefined;
    verifyGrant(context: MemoryRequestContext, revision: number): Promise<boolean>;
    flush(session: Session): Promise<boolean>;
    readEvent: MemorySessionLifecycle['readEvent'];
    record(context: MemoryRequestContext, source: GrowthObservationSource, revision: number, isCurrent: () => boolean): Promise<boolean>;
    durable?: () => DurableGrowthCaptureSink | undefined;
}
export declare function readExactGrowthEvent(readEvent: MemorySessionLifecycle['readEvent'], sessionId: Session['id'], seq: SessionSeq, time: number, signal?: AbortSignal): Promise<SessionEvent | undefined>;
/** Capture only exact, durable ends of locally authorized live user turns. */
export declare function createGrowthTurnObserver(options: GrowthTurnObserverOptions): (session: Session, event: SessionEvent) => void;
//# sourceMappingURL=turn-growth-observer.d.ts.map