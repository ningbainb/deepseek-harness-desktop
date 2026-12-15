import type { Context } from '../sdk-adapter.ts';
import { type IslandRecord } from '../../core/island.ts';
/** Subscribe to local state transitions only while the contact station is visible. */
export declare function watchStation(ctx: Context, send: (value: Record<string, unknown>) => void): () => void;
export declare function exportSave(record: IslandRecord): void;
/** No caller-provided URL, filename, path or MIME type. The desktop owns the Save As dialog. */
export declare function exportScene(kind: unknown, content: unknown): boolean;
