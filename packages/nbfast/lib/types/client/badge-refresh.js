/** Coalesce activity without losing the last change or accepting a stale snapshot. */
export function createBadgeRefresh(read, publish) {
    let lastStarted = -Infinity;
    let generation = 0;
    let pending;
    let due = Infinity;
    function cancel() {
        if (pending !== undefined)
            clearTimeout(pending);
        pending = undefined;
        due = Infinity;
        generation++;
    }
    function request(interval = 0) {
        const now = Date.now();
        const next = lastStarted + interval;
        if (next > now) {
            if (due <= next)
                return;
            if (pending !== undefined)
                clearTimeout(pending);
            due = next;
            pending = setTimeout(request, next - now);
            return;
        }
        cancel();
        lastStarted = now;
        const current = generation;
        void read().then(value => {
            if (generation === current)
                publish(value);
        }, () => { });
    }
    return { request, cancel };
}
