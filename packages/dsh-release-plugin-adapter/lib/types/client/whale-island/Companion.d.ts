import { type IslandRecord, type View, type IslandTranslator } from './model.ts';
interface CompanionProps {
    record: IslandRecord;
    t: IslandTranslator;
    open: (view: View) => void;
    workbench(): void;
    active: boolean;
}
export declare function Companion({ active, ...props }: CompanionProps): import("react").JSX.Element | null;
export {};
