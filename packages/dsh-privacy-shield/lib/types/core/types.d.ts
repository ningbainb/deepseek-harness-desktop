export type PrivacyPolicy = {
    version: 1;
    officialKernel: {
        blockProductAnalytics: boolean;
        blockSessionTelemetryOtel: boolean;
        blockSessionLogUpload: boolean;
        blockPluginInventory: boolean;
        disableDevContextPrompt: boolean;
        disableTimeContextPrompt: boolean;
        disableTmuxContextPrompt: boolean;
        anonymousIdPolicy: 'persisted' | 'per-launch';
    };
    communityTelemetry: {
        enabled: boolean;
    };
    environment: {
        envFirewallMode: 'core' | 'strict' | 'inherit';
        allowedEnvKeys: string[];
        extraBlockedEnvPatterns: string[];
        protectSensitivePaths: boolean;
        foldUserHomeInPrompts: boolean;
    };
    network: {
        egressGuardEnabled: boolean;
        strictOfflineMode: boolean;
        blockedHosts: string[];
        allowedHosts: string[];
        subprocessProxyEnabled: boolean;
        subprocessAllowedHosts: string[];
    };
    dlp: {
        mode: 'warn-confirm' | 'reversible-redact' | 'off';
        rules: {
            apiKeys: boolean;
            privateKeys: boolean;
            connectionStrings: boolean;
            highEntropy: boolean;
            piiAndInternalNet: boolean;
        };
        bypassForLoopbackModels: boolean;
    };
    ui: {
        showDockBadge: boolean;
    };
};
export type PolicyPatch = {
    [K in Exclude<keyof PrivacyPolicy, 'version' | 'dlp'>]?: Partial<PrivacyPolicy[K]>;
} & {
    dlp?: Partial<Omit<PrivacyPolicy['dlp'], 'rules'>> & {
        rules?: Partial<PrivacyPolicy['dlp']['rules']>;
    };
};
export type PrivacyMutation = 'config' | 'repair-application' | 'reset-anonymous-id' | 'clear-audit';
export interface PrivacyState {
    effectivePolicy: PrivacyPolicy;
    recovered: boolean;
    applicationRecoveryRequired?: boolean;
    communityTelemetryAvailable: boolean;
    officialChecks: {
        productAnalyticsDisabled: boolean;
        sessionTelemetryDisabled: boolean;
        sessionLogUploadDisabled: boolean;
        pluginInventoryDisabled: boolean;
        devContextDisabled: boolean;
        launchEnvGuardActive: boolean;
    };
    envFirewall: {
        mode: PrivacyPolicy['environment']['envFirewallMode'];
        hiddenKeyNames: string[];
        preservedCoreCount: number;
        whitelistedCount: number;
    };
    counters: {
        blockedTotal: number;
        scrubbedEnvVarsTotal: number;
        outboundHostsCount: number;
        dlpWarningsTotal: number;
    };
    outboundHosts: {
        host: string;
        requests: number;
        lastSeenAt: number;
    }[];
    recentAudit: {
        id: string;
        timestamp: number;
        layer: string;
        action: string;
        source: string;
        target: string;
        detailCode: string;
    }[];
}
export interface SelfCheck {
    checks: {
        id: string;
        passed: boolean;
    }[];
    passed: boolean;
}
export interface DesktopPrivacyService {
    getConfig(): PrivacyPolicy;
    state(): PrivacyState;
    update(config: PolicyPatch): Promise<unknown>;
    repairApplication?(): Promise<unknown>;
    resetAnonymousId(): Promise<unknown>;
    clearAudit(): unknown;
    selfCheck(): SelfCheck | Promise<SelfCheck>;
    record(layer: string, action: string, target: string, detailCode: string): void;
}
export declare const privacyRoute = "/api/dsh-privacy-shield";
//# sourceMappingURL=types.d.ts.map