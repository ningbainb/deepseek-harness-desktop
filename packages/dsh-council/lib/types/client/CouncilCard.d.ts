import type { CouncilDockProps } from './sdk-adapter.ts';
import type { CouncilOutcome } from './council-history.ts';
export declare function CouncilCard({ outcome, t }: {
    outcome: CouncilOutcome | null;
    t: CouncilDockProps['t'];
}): import("react").JSX.Element;
