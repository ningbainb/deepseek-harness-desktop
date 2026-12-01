import type { Context } from '@deepseek-ai/cordis';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { CouncilKey } from './locales.ts';
import type { CouncilEventSource } from './council-history.ts';
export type { Context };
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface LocaleNamespaceMap {
        council: CouncilKey;
    }
}
export type CouncilDockProps = PropsRuntime<'conversation.input.dock'> & PropsLocale<'council'>;
export declare function councilEventSource(ctx: Context, id: CouncilDockProps['sessionId']): CouncilEventSource | undefined;
