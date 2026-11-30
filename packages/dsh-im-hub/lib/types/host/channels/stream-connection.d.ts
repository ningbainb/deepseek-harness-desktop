import type { WebSocketLike } from '../core/types.ts';
interface StreamEvents {
    open(): void;
    message(data: unknown): void;
    error(): void;
    close(): void;
    ping?(): void;
}
/** Own one inbound stream, including discovery, socket callbacks and its reconnect timer. */
export declare class StreamConnection {
    private attempt;
    private socket?;
    private heartbeat?;
    private reconnect?;
    private failures;
    get signal(): AbortSignal;
    reset(): AbortSignal;
    private detach;
    attach(signal: AbortSignal, socket: WebSocketLike, events: StreamEvents): void;
    retry(signal: AbortSignal, restart: () => Promise<void>): void;
}
export {};
//# sourceMappingURL=stream-connection.d.ts.map