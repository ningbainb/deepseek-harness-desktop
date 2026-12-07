import type { MemorySessionLifecycle } from '../index.ts';
import type { GrowthObservationGrant, GrowthObservationSource } from '../core/growth-observations.ts';
import type { MemoryRequestContext } from '../core/service.ts';
type Session = MemorySessionLifecycle['session'];
type SessionEvent = MemorySessionLifecycle['event'];
interface GrowthTurnObserverOptions {
    hasActiveGrant(): boolean;
    contextFor(session: Session): MemoryRequestContext | undefined;
    getGrant(context: MemoryRequestContext): GrowthObservationGrant | undefined;
    verifyGrant(context: MemoryRequestContext, revision: number): Promise<boolean>;
    flush(session: Session): Promise<boolean>;
    readEvent: MemorySessionLifecycle['readEvent'];
    record(context: MemoryRequestContext, source: GrowthObservationSource, revision: number, isCurrent: () => boolean): Promise<boolean>;
}
/** Capture only exact, durable ends of locally authorized live user turns. */
export declare function createGrowthTurnObserver(options: GrowthTurnObserverOptions): (session: Session, event: SessionEvent) => void;
export {};
//# sourceMappingURL=turn-growth-observer.d.ts.map