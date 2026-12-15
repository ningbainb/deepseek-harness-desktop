import type { Context, PropsLocale } from '../sdk-adapter.ts';
import type { NS } from '../locales.ts';
import type { ComposerHistory, IslandReturn, ReturnPath } from './return-path.ts';
type Copy = PropsLocale<typeof NS>['t'];
type Props = {
    ctx: Context;
    t: Copy;
    sessionId: string;
    history: ComposerHistory;
    path: ReturnPath;
    resume(target: IslandReturn): void;
};
export declare function SessionActions(props: Props): import("react").JSX.Element | null;
export {};
