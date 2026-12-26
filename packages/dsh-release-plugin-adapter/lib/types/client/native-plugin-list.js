import css from './native-plugin-list.module.css';
let descriptionId = 0;
function locked(state, pkg) {
    return (state.status !== undefined && state.status !== 'ready') || state.busy.includes(pkg.name)
        || pkg.readOnlyReason !== undefined || (!pkg.enabled && pkg.error !== undefined
        && (pkg.error.code === 'unsupported-platform' || !(pkg.availability === 'missing' && pkg.installTarget !== undefined)));
}
/** The 0.4 navigation rail renders titles only. Keep the row shortcut, but
 * delegate every change to the same SDK face as the native detail page. */
export function createPluginListControls(doc) {
    const controls = new Map();
    let face;
    let panel = null;
    let scheduled = false;
    let disposed = false;
    const observer = new MutationObserver(records => {
        if (panel && (!panel.isConnected || records.some(record => panel?.contains(record.target))))
            schedule();
    });
    function remove(row) {
        const entry = controls.get(row);
        if (!entry)
            return;
        if (entry.title.getAttribute('aria-describedby') === entry.description.id)
            entry.title.removeAttribute('aria-describedby');
        entry.description.remove();
        entry.toggle.remove();
        controls.delete(row);
    }
    function add(row, title, name) {
        const description = doc.createElement('span');
        description.hidden = true;
        description.id = 'dsh-plugin-description-' + ++descriptionId;
        if (!title.hasAttribute('aria-describedby'))
            title.setAttribute('aria-describedby', description.id);
        const toggle = doc.createElement('button');
        toggle.className = css.toggle;
        toggle.type = 'button';
        toggle.setAttribute('role', 'switch');
        toggle.addEventListener('click', event => {
            event.stopPropagation();
            if (!face || !row.isConnected || row.dataset.pluginPackage !== name || controls.get(row)?.toggle !== toggle)
                return;
            const current = face.hooks.pluginManager.getSnapshot();
            const pkg = current.packages.find(item => item.name === name);
            if (!pkg || locked(current, pkg) || String(pkg.enabled) !== toggle.getAttribute('aria-checked'))
                return;
            face.setEnabled(name, !pkg.enabled);
        });
        row.append(description, toggle);
        const entry = { name, title, description, toggle };
        controls.set(row, entry);
        return entry;
    }
    function render() {
        scheduled = false;
        if (!face || disposed)
            return;
        const next = doc.querySelector('[data-plugin-panel]');
        // When the native panel is closed, the next panel injection rebinds us.
        // Never observe token streaming or the entire conversation document.
        if (next !== panel) {
            observer.disconnect();
            panel = next;
            if (panel) {
                observer.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-plugin-package'] });
                // Detect removal of an enclosing slot without watching sibling subtrees.
                for (let parent = panel.parentElement; parent; parent = parent.parentElement) {
                    observer.observe(parent, { childList: true });
                }
            }
        }
        const snapshot = face.hooks.pluginManager.getSnapshot();
        const packages = new Map(snapshot.packages.map(pkg => [pkg.name, pkg]));
        for (const [row, entry] of controls) {
            if (!panel?.contains(row) || row.dataset.pluginPackage !== entry.name || !packages.has(entry.name)
                || !row.contains(entry.toggle) || !row.contains(entry.title))
                remove(row);
        }
        if (!panel)
            return;
        for (const row of panel.querySelectorAll('[data-plugin-scroll-list] [data-plugin-package]')) {
            const name = row.dataset.pluginPackage;
            const pkg = name && packages.get(name);
            const title = row.querySelector(':scope > button[aria-label]:not([role="switch"])');
            if (!pkg || !title)
                continue;
            const existing = controls.get(row);
            if ([...row.querySelectorAll('[role="switch"]')].some(control => control !== existing?.toggle)) {
                remove(row);
                continue;
            }
            const { description, toggle } = existing ?? add(row, title, pkg.name);
            const info = pkg.meta?.description;
            const text = (info !== undefined && face.resolveText?.(info)) || pkg.description || pkg.name;
            if (description.textContent !== text)
                description.textContent = text;
            toggle.setAttribute('aria-label', title.getAttribute('aria-label') || pkg.name);
            toggle.setAttribute('aria-checked', String(pkg.enabled));
            toggle.setAttribute('aria-describedby', description.id);
            toggle.disabled = locked(snapshot, pkg);
        }
    }
    function schedule() {
        if (!scheduled && !disposed) {
            scheduled = true;
            queueMicrotask(render);
        }
    }
    return {
        update(projected) { face = projected; schedule(); },
        dispose() {
            disposed = true;
            face = undefined;
            observer.disconnect();
            for (const row of controls.keys())
                remove(row);
        },
    };
}
