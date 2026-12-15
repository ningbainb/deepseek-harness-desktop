/** Only one return link per window. It contains no gameplay clock, canvas, or conversation content. */
export class ReturnPath {
    link;
    listeners = new Set();
    getSnapshot = () => this.link;
    subscribe = (fn) => {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
    };
    set(link) {
        if (this.link === link)
            return;
        this.link = link;
        for (const fn of this.listeners)
            fn();
    }
    dispose() {
        this.link = undefined;
        this.listeners.clear();
    }
}
