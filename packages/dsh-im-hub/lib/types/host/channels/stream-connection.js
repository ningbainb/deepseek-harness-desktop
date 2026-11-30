/** Own one inbound stream, including discovery, socket callbacks and its reconnect timer. */
export class StreamConnection {
    attempt = new AbortController();
    socket;
    heartbeat;
    reconnect;
    failures = 0;
    get signal() { return this.attempt.signal; }
    reset() {
        this.attempt.abort();
        this.attempt = new AbortController();
        clearTimeout(this.reconnect);
        this.reconnect = undefined;
        const socket = this.socket;
        if (socket) {
            this.detach(socket);
            try {
                socket.close(1000, 'stopped');
            }
            catch { /* already closed */ }
        }
        return this.signal;
    }
    detach(socket) {
        clearInterval(this.heartbeat);
        this.heartbeat = undefined;
        this.socket = undefined;
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    }
    attach(signal, socket, events) {
        if (signal.aborted) {
            try {
                socket.close(1000, 'stopped');
            }
            catch { /* already closed */ }
            return;
        }
        this.socket = socket;
        const current = () => !signal.aborted && this.socket === socket;
        socket.onopen = () => {
            if (!current())
                return;
            this.failures = 0;
            events.open();
            if (events.ping && current()) {
                clearInterval(this.heartbeat);
                this.heartbeat = setInterval(() => { if (current())
                    events.ping?.(); }, 30_000);
            }
        };
        socket.onmessage = event => { if (current())
            events.message(event.data); };
        socket.onerror = () => { if (current())
            events.error(); };
        socket.onclose = () => {
            if (!current())
                return;
            this.detach(socket);
            events.close();
        };
    }
    retry(signal, restart) {
        if (signal.aborted || this.reconnect !== undefined)
            return;
        const delayMs = Math.min(30_000, 1_000 * 2 ** this.failures);
        this.failures++;
        this.reconnect = setTimeout(() => {
            if (signal.aborted)
                return;
            this.reconnect = undefined;
            void restart();
        }, delayMs);
    }
}
