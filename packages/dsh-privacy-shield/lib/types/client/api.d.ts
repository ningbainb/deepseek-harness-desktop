import { type PolicyPatch, type PrivacyState, type SelfCheck } from '../core/types.ts';
export declare function privacyRequest<T>(action: string, method?: string, body?: unknown): Promise<T>;
export declare function refresh(): Promise<void>;
export declare function usePrivacyState(): {
    state: PrivacyState | undefined;
    unavailable: boolean;
};
export declare function changePrivacy(action: 'config' | 'reset-anonymous-id' | 'clear-audit', patch?: PolicyPatch): Promise<void>;
export declare function runSelfCheck(): Promise<SelfCheck>;
//# sourceMappingURL=api.d.ts.map