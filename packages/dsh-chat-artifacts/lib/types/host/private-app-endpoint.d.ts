import { type PrivateAppCardData } from '../core/private-app.ts';
export declare function openSqliteEndpoint(options: unknown): {
    dispatch(operation: string, args: readonly unknown[]): string[] | PrivateAppCardData[] | {
        deleted: boolean;
        saved?: undefined;
        revision?: undefined;
    } | {
        saved: boolean;
        revision: string;
        deleted?: undefined;
    } | {
        keys: import("node:sqlite").SQLOutputValue[];
        found?: undefined;
        value?: undefined;
        revision?: undefined;
    } | {
        found: boolean;
        value: unknown;
        revision: string;
        keys?: undefined;
    } | {
        found: boolean;
        revision: null;
        keys?: undefined;
        value?: undefined;
    } | {
        format: string;
        version: number;
        definition: import("../core/private-app.ts").PrivateAppDefinition;
        entries: {
            key: import("node:sqlite").SQLOutputValue;
            value: any;
        }[];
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
    } | {
        key: import("node:sqlite").SQLOutputValue;
        value: any;
        revision: string;
    }[] | Promise<{
        value: {
            entries: unknown[];
        };
        revision: string;
    }> | {
        pinned: boolean;
    };
    close(): void;
};
//# sourceMappingURL=private-app-endpoint.d.ts.map