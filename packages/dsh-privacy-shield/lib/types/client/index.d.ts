import type { Context } from '@deepseek-ai/cordis';
import type { ComponentType } from 'react';
import { en, zh, type Translate } from './locales.ts';
interface ClientServices {
    locale: {
        register(name: string, locales: {
            zh: typeof zh;
            en: typeof en;
        }): () => void;
        bind(name: string): Translate;
    };
    slots: {
        inject(name: string, setup: () => () => void): () => void;
        register(spec: {
            name: string;
            id: string;
            order: number;
            locale: string;
            label?: () => string;
            inject?: () => Record<string, unknown>;
        }, component: ComponentType<{
            t: Translate;
            surface?: 'hero' | 'dock';
        }>): () => void;
    };
    configForms: {
        get(name: string): {
            set(field: string, value: unknown): Promise<boolean>;
        };
    };
}
export declare const inject: string[];
/** The official switch writes through this shared form. Both screens commit to
 * the same policy, then the official mirror projects the reconciled live row. */
export declare function bindSessionLogForm(form: ReturnType<ClientServices['configForms']['get']>): () => void;
export declare function apply(ctx: Context): void;
export {};
//# sourceMappingURL=index.d.ts.map