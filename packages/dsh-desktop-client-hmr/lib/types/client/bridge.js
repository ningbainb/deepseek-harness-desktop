import { HMR_STREAM_OPTIONS, parseFrame } from "../core/events.js";
import { readEventStream } from "../core/sse-stream.js";
export function startClientBridge(options) {
    const controller = new AbortController();
    let active = true;
    let timer;
    const report = (message) => {
        if (!active)
            return;
        try {
            options.report(message);
        }
        catch { }
    };
    const receive = (data) => {
        if (!active)
            return;
        let value;
        try {
            value = JSON.parse(data);
        }
        catch {
            report('Desktop client HMR received malformed JSON');
            return;
        }
        const parsed = parseFrame(value);
        if (parsed.kind === 'invalid') {
            report('Desktop client HMR received an invalid frame');
            return;
        }
        if (parsed.kind !== 'frame')
            return;
        try {
            const frame = parsed.frame;
            const operation = frame.type === 'graph' ? options.entries.sync(frame.graph) : options.entries.reload(frame.id, frame.rev);
            void Promise.resolve(operation).catch(() => report('Desktop client HMR module reconciliation failed'));
        }
        catch {
            report('Desktop client HMR module reconciliation failed');
        }
    };
    const connect = async () => {
        if (!active)
            return;
        try {
            const response = await options.fetch('plugins/events', { method: 'GET', credentials: 'same-origin',
                headers: { accept: 'text/event-stream' }, signal: controller.signal });
            if (!active) {
                void response.body?.cancel().catch(() => { });
                return;
            }
            if (!response.ok || response.body === null) {
                void response.body?.cancel().catch(() => { });
                throw new Error('Desktop client HMR event stream refused');
            }
            await readEventStream(response.body, receive, { ...HMR_STREAM_OPTIONS, signal: controller.signal });
            if (active)
                report('Desktop client HMR event stream ended; reconnecting');
        }
        catch {
            report('Desktop client HMR event stream interrupted; reconnecting');
        }
        finally {
            if (active)
                timer = setTimeout(() => { timer = undefined; void connect(); }, options.retryDelayMs ?? 1_000);
        }
    };
    void connect();
    return () => {
        if (!active)
            return;
        active = false;
        clearTimeout(timer);
        controller.abort();
    };
}
