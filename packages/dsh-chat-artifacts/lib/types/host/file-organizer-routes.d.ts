import { type KeyObject } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver';
export declare function fileOrganizerUndoRoute(ctx: Context, key?: KeyObject | undefined, now?: () => number): WebRoute;
export declare function mountFileOrganizerUndo(ctx: Context): void;
//# sourceMappingURL=file-organizer-routes.d.ts.map