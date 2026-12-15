import { type IslandRecord, type Outfit, type View, type IslandTranslator } from './model.ts';
interface GuideProps {
    record: IslandRecord;
    t: IslandTranslator;
    open: (view: View) => void;
    wear: (id: Outfit) => void;
    skill: (species: number) => void;
}
export declare function Guide({ record, t, open, wear, skill }: GuideProps): import("react").JSX.Element;
export {};
