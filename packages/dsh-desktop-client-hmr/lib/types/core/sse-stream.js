export function createEventStreamDecoder(receive, { maxFrameChars = Number.POSITIVE_INFINITY, eventType: acceptedEventType } = {}) {
    let pendingLine = '';
    let dataLines = [];
    let dataLength = 0;
    let eventType = '';
    let skipLeadingLf = false;
    let atStart = true;
    function checkLimit(lineLength) {
        if (lineLength + dataLength + eventType.length > maxFrameChars)
            throw new Error('SSE event exceeds the frame limit');
    }
    function readLine(line) {
        if (line === '') {
            const data = dataLines.length > 0 ? dataLines.join('\n') : undefined;
            const type = eventType || 'message';
            dataLines = [];
            dataLength = 0;
            eventType = '';
            if (data !== undefined && (acceptedEventType === undefined || acceptedEventType === type))
                receive(data, type);
            return;
        }
        const colon = line.indexOf(':');
        if (colon === 0)
            return;
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' '))
            value = value.slice(1);
        if (field === 'data') {
            dataLines.push(value);
            dataLength += value.length + 1;
        }
        else if (field === 'event')
            eventType = value;
        checkLimit(0);
    }
    function push(chunk) {
        if (chunk.length === 0)
            return;
        let start = 0;
        if (atStart) {
            atStart = false;
            if (chunk[0] === '\uFEFF')
                start = 1;
        }
        if (skipLeadingLf && chunk[0] === '\n')
            start = 1;
        skipLeadingLf = false;
        for (let index = start; index < chunk.length; index++) {
            if (chunk[index] !== '\n' && chunk[index] !== '\r')
                continue;
            checkLimit(pendingLine.length + index - start);
            readLine(pendingLine + chunk.slice(start, index));
            pendingLine = '';
            if (chunk[index] === '\r') {
                if (chunk[index + 1] === '\n')
                    index++;
                else if (index + 1 === chunk.length)
                    skipLeadingLf = true;
            }
            start = index + 1;
        }
        checkLimit(pendingLine.length + chunk.length - start);
        pendingLine += chunk.slice(start);
    }
    return { push };
}
/** Read complete SSE frames and release the body reader on EOF, cancellation, or failure. */
export async function readEventStream(stream, receive, { signal, ...frameOptions } = {}) {
    const reader = stream.getReader();
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const { push } = createEventStreamDecoder((data, eventType) => {
        signal?.throwIfAborted();
        receive(data, eventType);
    }, frameOptions);
    const cancel = () => { void reader.cancel().catch(() => { }); };
    signal?.addEventListener('abort', cancel, { once: true });
    let finished = false;
    try {
        signal?.throwIfAborted();
        for (;;) {
            const chunk = await reader.read();
            signal?.throwIfAborted();
            if (chunk.done) {
                finished = true;
                // An event without its terminating empty line is incomplete.
                push(decoder.decode());
                return;
            }
            push(decoder.decode(chunk.value, { stream: true }));
        }
    }
    finally {
        signal?.removeEventListener('abort', cancel);
        if (!finished)
            cancel();
        reader.releaseLock();
    }
}
