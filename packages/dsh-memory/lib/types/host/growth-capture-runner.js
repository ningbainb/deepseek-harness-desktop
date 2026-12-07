const STORE_RETRY_MS = 5_000;
/** Resume only admitted references, one at a time, and sleep when the inbox is empty. */
export function createGrowthCaptureRunner(options) {
    let timer;
    let timing = Infinity;
    let running = false;
    let requested = false;
    let disposed = false;
    function schedule(at) {
        if (disposed || at >= timing)
            return;
        clearTimeout(timer);
        timing = at;
        timer = setTimeout(() => {
            timing = Infinity;
            timer = undefined;
            void run();
        }, Math.min(2_147_483_647, Math.max(0, at - Date.now())));
        timer.unref?.();
    }
    async function dispatch() {
        const owner = options.owner();
        if (owner === undefined)
            return undefined;
        const { jobs, nextRetryAt } = await options.queue(owner);
        if (disposed || options.owner() !== owner)
            return undefined;
        const [job] = jobs;
        if (!job)
            return nextRetryAt;
        const active = () => !disposed && options.owner() === owner && options.isActive(owner, job.revision);
        if (!active())
            return undefined;
        const authorized = () => active() && options.hasAccess(owner, job);
        let result = authorized() ? await options.verify(job, authorized) : 'invalid';
        if (!active())
            return undefined;
        if (!authorized())
            result = 'invalid';
        try {
            if (!await options.settle(owner, job, result))
                return Date.now() + STORE_RETRY_MS;
        }
        catch (error) {
            // Settlement rolled back. Back off durably when the same grant still owns the job.
            if (!active())
                return undefined;
            if (result === 'retry')
                throw error;
            if (!await options.settle(owner, job, 'retry'))
                return Date.now() + STORE_RETRY_MS;
        }
        return Date.now();
    }
    async function run() {
        running = true;
        let next;
        try {
            next = await dispatch();
        }
        catch {
            if (options.owner() !== undefined)
                next = Date.now() + STORE_RETRY_MS;
        }
        finally {
            running = false;
            if (requested) {
                requested = false;
                schedule(Date.now());
            }
            else if (next !== undefined)
                schedule(next);
        }
    }
    return {
        wake() {
            if (running)
                requested = true;
            else
                schedule(Date.now());
        },
        dispose() {
            disposed = true;
            clearTimeout(timer);
        },
    };
}
