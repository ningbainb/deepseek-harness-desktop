import { type CliTarget, type PortableServer } from './formats.ts';
type FilePreview = {
    target: CliTarget;
    path: string;
};
type CheckAuthority = (target?: CliTarget) => void;
export type SyncPlan = Readonly<{
    preview: Readonly<PortableServer & {
        source: CliTarget;
        files: readonly Readonly<FilePreview>[];
    }>;
}>;
export type RollbackPlan = Readonly<{
    transactionId: string;
    files: readonly Readonly<FilePreview>[];
}>;
export declare class McpSync {
    #private;
    readonly home: string;
    readonly state: string;
    readonly configPath: (target: CliTarget) => readonly string[];
    constructor(home: string, state: string, configPath?: (target: CliTarget) => readonly string[]);
    static desktop(): McpSync;
    prepare(source: CliTarget, name: string, targets: readonly CliTarget[]): Promise<SyncPlan>;
    apply(plan: SyncPlan, authorize: CheckAuthority): Promise<{
        transactionId?: string;
        changed: number;
    }>;
    pendingTransaction(): Promise<string | undefined>;
    prepareRollback(transactionId: string): Promise<RollbackPlan>;
    rollback(plan: RollbackPlan, authorize: CheckAuthority): Promise<{
        restored: number;
    }>;
}
export {};
