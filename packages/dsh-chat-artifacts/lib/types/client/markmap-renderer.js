import { Transformer } from 'markmap-lib/no-plugins';
import { Markmap } from 'markmap-view';
import { validMindmapSource } from "../core/mindmap.js";
function safeLabels(root) {
    const template = document.createElement('template');
    const label = document.createElement('span');
    let nodes = 0;
    function visit(node, depth) {
        if (++nodes > 200 || depth > 32)
            throw new Error('Mind map is too complex');
        template.innerHTML = node.content;
        label.textContent = (template.content.textContent ?? '').trim().slice(0, 500);
        node.content = label.innerHTML;
        for (const child of node.children ?? [])
            visit(child, depth + 1);
    }
    visit(root, 0);
}
function makeBranchesKeyboardAccessible(svg) {
    const selector = 'g.markmap-node > circle';
    const update = () => {
        for (const circle of svg.querySelectorAll(selector)) {
            const node = circle.parentElement;
            circle.setAttribute('tabindex', '0');
            circle.setAttribute('role', 'button');
            circle.setAttribute('aria-label', node?.querySelector('foreignObject')?.textContent || svg.getAttribute('aria-label') || '');
            circle.setAttribute('aria-expanded', String(!node?.classList.contains('markmap-fold')));
        }
    };
    const observer = new MutationObserver(update);
    observer.observe(svg, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    svg.addEventListener('keydown', event => {
        if (!(event.target instanceof SVGCircleElement) || !event.target.matches(selector) || !['Enter', ' '].includes(event.key))
            return;
        event.preventDefault();
        event.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    update();
}
async function render() {
    const { source, token, title, fitLabel, dark } = JSON.parse(document.querySelector('#mindmap-config').textContent);
    const send = (ok) => window.parent.postMessage({ token, ok }, '*');
    try {
        if (!validMindmapSource(source))
            throw new Error('Invalid mind map source');
        const transformer = new Transformer([]);
        transformer.md.set({ html: false });
        const { root } = transformer.transform(source);
        safeLabels(root);
        if (!root.content && !root.children?.length)
            throw new Error('Mind map has no branches');
        if (!root.content) {
            const label = document.createElement('span');
            label.textContent = title;
            root.content = label.innerHTML;
        }
        const svg = document.querySelector('svg');
        const fit = document.querySelector('button');
        document.body.classList.toggle('markmap-dark', dark);
        svg.setAttribute('aria-label', title);
        fit.textContent = fitLabel;
        const map = new Markmap(svg, { initialExpandLevel: 2, autoFit: true, scrollForPan: true, maxWidth: 240,
            duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180 });
        await map.setData(root);
        fit.addEventListener('click', () => { void map.fit().catch(() => { }); });
        makeBranchesKeyboardAccessible(svg);
        send(true);
    }
    catch {
        send(false);
    }
}
void render();
