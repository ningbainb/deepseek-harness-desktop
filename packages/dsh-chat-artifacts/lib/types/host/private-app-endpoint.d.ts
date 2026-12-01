import { type PrivateAppCardData } from '../core/private-app.ts';
export declare function openSqliteEndpoint(options: unknown): {
    dispatch(operation: string, args: readonly unknown[]): PrivateAppCardData[] | {
        saved: boolean;
        revision: string;
    } | {
        keys: import("node:sqlite").SQLOutputValue[];
        found?: undefined;
        value?: undefined;
        revision?: undefined;
        deleted?: undefined;
    } | {
        found: boolean;
        value: unknown;
        revision: string;
        keys?: undefined;
        deleted?: undefined;
    } | {
        found: boolean;
        revision: null;
        keys?: undefined;
        value?: undefined;
        deleted?: undefined;
    } | {
        deleted: boolean;
        keys?: undefined;
        found?: undefined;
        value?: undefined;
        revision?: undefined;
    } | {
        id: string;
        revision: import("node:sqlite").SQLOutputValue;
        pinned: boolean;
        bundle: {
            format: string;
            version: number;
            definition: import("../core/private-app.ts").PrivateAppDefinition;
            entries: {
                key: import("node:sqlite").SQLOutputValue;
                value: any;
            }[];
        };
    }[] | {
        added: number;
        skipped: number;
    } | {
        card: PrivateAppCardData;
        pinned: boolean;
    } | Promise<{
        value: {
            entries: unknown[];
        };
        revision: string;
    }> | {
        format: string;
        version: number;
        definition: import("../core/private-app.ts").PrivateAppDefinition;
        entries: {
            key: import("node:sqlite").SQLOutputValue;
            value: any;
        }[];
        pinned?: undefined;
    } | {
        pinned: boolean;
        format?: undefined;
        version?: undefined;
        definition?: undefined;
        entries?: undefined;
    };
    close(): void;
};
//# sourceMappingURL=private-app-endpoint.d.ts.map