import { jsx as _jsx } from "react/jsx-runtime";
// Same strokes as Whale Island's local toolbar, without importing its game runtime.
const paths = {
    link: 'M9.5 14.5l5-5M8 11l-2 2a4.3 4.3 0 0 0 6 6l2-2M10 7l2-2a4.3 4.3 0 0 1 6 6l-2 2',
    next: 'm9 6 6 6-6 6',
    approval: 'M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5L12 2Zm-4 9.5 2.5 2.5 5-5',
    return: 'M9 5 3 11l6 6M4 11h10q7 0 7 7v1',
    review: 'M14 4H7a4 4 0 0 0-4 4v7a4 4 0 0 0 4 4h1v3l5-3h4a4 4 0 0 0 4-4v-4m-13 0h6m-6 4h4M22 5.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    add: 'M12 5v14M5 12h14',
    close: 'm6 6 12 12M18 6 6 18',
    book: 'M3 4q5-1 9 2 4-3 9-2v15q-4-1-9 2-4-3-9-2zM12 6v15M6 8l3 .7M6 12l3 .7M15 9l3-.8M15 13l3-.8',
    shirt: 'm8 3-6 4 2.7 5L7 11v10h10V11l2.3 1L22 7l-6-4a4 4 0 0 1-8 0Z',
    game: 'M8 7h8q4 0 5 5l1 5q-1 5-6 0H8q-5 5-6 0l1-5q1-5 5-5ZM6 12h4M8 10v4M15 12h.2m2.5-2h.2',
    studio: 'm12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10',
    check: 'm5 12 4 4 10-10',
    lock: 'M8 10V7a4 4 0 0 1 8 0v3m-4 5v2M8 10h8q3 0 3 3v5q0 3-3 3H8q-3 0-3-3v-5q0-3 3-3Z',
    star: 'm12 2 3 6.5 7 .8-5.2 5 1.3 7L12 18l-6.2 3.3 1.3-7L2 9.3l7-.8Z',
};
export function IslandIcon({ name, size = 16 }) {
    return _jsx("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: name === 'star' ? 'currentColor' : 'none', stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: _jsx("path", { d: paths[name] }) });
}
