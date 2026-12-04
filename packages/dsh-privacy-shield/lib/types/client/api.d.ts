import { type PolicyPatch, type PrivacyMutation, type PrivacyState, type SelfCheck } from '../core/types.ts';
export declare function privacyRequest<T>(action: string, method?: string, body?: unknown): Promise<T>;
export declare function refresh(): Promise<void>;
export declare function usePrivacyState(): {
    state: PrivacyState | undefined;
    unavailable: boolean;
};
export declare function changePrivacy(action: PrivacyMutation, patch?: PolicyPatch): Promise<void>;
export declare function runSelfCheck(): Promise<SelfCheck>;
//# sourceMappingURL=api.d.ts.map