/** Some relays emit output accounting even when they lose the text stream. */
export declare function reportedOutput(usage: {
    outputTokens?: number;
    reasoningTokens?: number;
}): boolean;
/** A failed request can still have reached the upstream model. Keep the
 * retry decision and the interrupted message warning on the same evidence. */
export declare function deliveryUncertain(failure: {
    code: string;
    status?: number;
    message?: string;
    requestId?: string;
    traceId?: string;
}): boolean;
