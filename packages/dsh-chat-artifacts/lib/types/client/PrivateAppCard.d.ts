import { type PrivateAppCardData } from '../core/private-app.ts';
import type { ChatArtifactsKey } from './locales.ts';
type Translate = (key: ChatArtifactsKey) => string;
export declare function PrivateAppCard({ initial, t, locked, onPending }: {
    initial: PrivateAppCardData;
    t: Translate;
    locked?: boolean;
    onPending?(pending: boolean): void;
}): import("react").JSX.Element;
export declare function PrivateAppsSidebar({ t, wide }: {
    t: Translate;
    wide: boolean;
}): import("react").JSX.Element | null;
export {};
//# sourceMappingURL=PrivateAppCard.d.ts.map