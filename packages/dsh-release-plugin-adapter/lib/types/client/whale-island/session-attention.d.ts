import type { Context } from '../sdk-adapter.ts';
import type { ComposerHistory, IslandReturn, ReturnPath } from './return-path.ts';
type Id = Parameters<Context['sessions']['binding']>[0];
type Target = {
    id: Id;
    title: string;
};
export type Review = Target & {
    key: string;
    kind: string;
};
export interface Options {
    from: Id;
    workspaceId: string;
    back?: Target;
    requests: Review[];
}
type WaitWindow = {
    __dshDafeiyuWaitScope?: (session: string, kind: string) => {
        title: string;
    } | null;
    DafeiyuDesktopLifecycle?: {
        refreshWaitScope?(): void;
    };
};
/** The companion may ask about one live request. Never hand it the list of sessions or the prompt. */
export declare function installWaitTitle(ctx: Context, target?: WaitWindow): () => void;
export declare function attentionOptions(ctx: Context, sessionId: string, link?: IslandReturn): Options | undefined;
/** Check ownership and the exact request again at the click boundary. Never submit or answer. */
export declare function navigateAttention(ctx: Context, path: ReturnPath, history: ComposerHistory, rendered: Options, link: IslandReturn | undefined, review?: Review): boolean;
export {};
