import type { IslandTranslator } from './model.ts';
import { type WorkRequest } from './work-state.ts';
import type { Workbench } from './use-workbench.ts';
type Props = {
    t: IslandTranslator;
    work: Workbench;
};
export declare function WorkButton({ work, t }: Props): import("react").JSX.Element;
export declare function WorkDialog({ work, t, initial }: Props & {
    initial: WorkRequest;
}): import("react").JSX.Element;
export {};
