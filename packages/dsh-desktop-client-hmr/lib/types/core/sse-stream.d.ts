interface FrameOptions {
    maxFrameChars?: number;
    eventType?: string;
}
export declare function createEventStreamDecoder(receive: (data: string, eventType: string) => void, { maxFrameChars, eventType: acceptedEventType }?: FrameOptions): {
    push: (chunk: string) => void;
};
/** Read complete SSE frames and release the body reader on EOF, cancellation, or failure. */
export declare function readEventStream(stream: ReadableStream<Uint8Array>, receive: (data: string, eventType: string) => void, { signal, ...frameOptions }?: FrameOptions & {
    signal?: AbortSignal;
}): Promise<void>;
export {};
//# sourceMappingURL=sse-stream.d.ts.map