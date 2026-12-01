import { type CouncilEventSource } from './council-history.ts';
import type { CouncilDockProps } from './sdk-adapter.ts';
export declare function CouncilDock({ source, t }: CouncilDockProps & {
    source: CouncilEventSource | undefined;
}): import("react").JSX.Element | null;
