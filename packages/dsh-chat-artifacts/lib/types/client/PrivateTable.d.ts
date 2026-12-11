import { type PrivateAppCardData } from '../core/private-app.ts';
import { type TableBatch, type TableCells, type TableDraft, type TableField, type TableRow, type TableVersion } from '../core/private-table.ts';
import type { ChatArtifactsKey } from './locales.ts';
export type RowChange = {
    key: string;
    value?: TableCells;
    expected: string | null;
};
type Props = {
    app: PrivateAppCardData;
    fields: TableField[];
    rows: TableRow[];
    draft?: TableDraft;
    disabled: boolean;
    onChange: (change: RowChange, done: (revision: string | null) => void) => void;
    onFields: (fields: TableField[], revision: number, done: () => void) => void;
    onBatch: (batch: TableBatch, done: (versions: TableVersion[]) => void) => void;
    t: (key: ChatArtifactsKey) => string;
};
export declare function PrivateTable({ app, fields, rows, draft, disabled, onChange, onFields, onBatch, t }: Props): import("react").JSX.Element;
export {};
//# sourceMappingURL=PrivateTable.d.ts.map