import type { PrivacyState } from '../core/types.ts';
import { type Translate } from './locales.ts';
declare const paths: {
    shield: string;
    shieldCheck: string;
    settings: string;
    chevron: string;
    arrow: string;
    tick: string;
    dash: string;
    scan: string;
};
export declare function PrivacyIcon({ name, size }: {
    name: keyof typeof paths;
    size?: number;
}): import("react").JSX.Element;
export declare function SelfCheckButton({ t, compact }: {
    t: Translate;
    compact?: boolean;
}): import("react").JSX.Element;
export declare function LiveChecks({ state, t }: {
    state: PrivacyState;
    t: Translate;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=PrivacyStatus.d.ts.map