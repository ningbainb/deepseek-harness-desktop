import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import type { GrowthCaptureJob, GrowthCaptureQueue } from '../core/growth-observations.ts';
type CaptureDisposition = 'verified' | 'invalid' | 'retry';
interface GrowthCaptureRunnerOptions {
    owner(): PrincipalId | undefined;
    isActive(owner: PrincipalId, revision: number): boolean;
    hasAccess(owner: PrincipalId, job: GrowthCaptureJob): boolean;
    queue(owner: PrincipalId): Promise<GrowthCaptureQueue>;
    verify(job: GrowthCaptureJob, isCurrent: () => boolean): Promise<CaptureDisposition>;
    settle(owner: PrincipalId, job: GrowthCaptureJob, disposition: CaptureDisposition): Promise<boolean>;
}
/** Resume only admitted references, one at a time, and sleep when the inbox is empty. */
export declare function createGrowthCaptureRunner(options: GrowthCaptureRunnerOptions): {
    wake(): void;
    dispose(): void;
};
export {};
//# sourceMappingURL=growth-capture-runner.d.ts.map