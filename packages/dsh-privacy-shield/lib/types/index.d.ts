import type { Context } from '@deepseek-ai/cordis';
import { type DesktopPrivacyService } from './core/types.ts';
import { createOutboundPromptDlp } from './prompt-privacy.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        desktopPrivacyShield: DesktopPrivacyService;
        outboundPromptDlp: ReturnType<typeof createOutboundPromptDlp>;
    }
}
export declare const inject: string[];
export declare function apply(ctx: Context): void;
//# sourceMappingURL=index.d.ts.map