interface RuleFormat<Rule> {
    decode: (document: unknown) => unknown;
    encode: (rules: readonly Rule[]) => unknown;
    isRule: (value: unknown) => value is Rule;
    maxRules: number;
    maxBytes: number;
    invalidState: string;
}
interface RuleChange<Rule, Result> {
    result: Result;
    next?: readonly Rule[];
    /** Throw for a rejected user action, or return false to discard a background result. */
    beforePublish?: () => boolean | void;
}
/** Read and publish a profile's approved watch rules without overwriting another writer. */
export declare class WatchRuleStore<Rule extends {
    id: string;
}> {
    private readonly file;
    private readonly format;
    private cached?;
    constructor(file: string, format: RuleFormat<Rule>);
    read(): Promise<readonly Rule[]>;
    update<Result>(change: (current: readonly Rule[], isCurrent: () => Promise<boolean>) => RuleChange<Rule, Result> | Promise<RuleChange<Rule, Result>>): Promise<Result>;
    private readBytes;
    private decode;
}
export {};
