import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useState } from 'react';
import { artUrl, OUTFITS, outfitName, UNLOCKS } from "./model.js";
import { specimens } from "./work-state.js";
import { IslandIcon } from "./IslandIcon.js";
import css from './Guide.module.css';
export function Guide({ record, t, open, wear, skill }) {
    const [closet, setCloset] = useState(false);
    const [index, setIndex] = useState(() => Math.max(0, specimens.findIndex((_, i) => record.counts[i] > 0)));
    const [outfit, setOutfit] = useState(record.outfit);
    useEffect(() => setOutfit(record.outfit), [record.outfit]);
    const book = t('island.book');
    const wardrobe = t('island.wardrobe');
    const stars = (n) => t('island.stars', { n });
    const worn = t('island.equipped');
    const discovered = specimens.filter((_, i) => record.counts[i] > 0).length;
    const unlocked = OUTFITS.filter(id => UNLOCKS[id] <= record.score).length;
    const missing = UNLOCKS[outfit] - record.score;
    const wearing = record.outfit === outfit;
    const id = specimens[index];
    const name = t(`island.${id}.name`), place = t(`island.${id}.region`);
    const hint = t(`island.${id}.habitat`), story = t(`island.${id}.story`);
    const found = record.counts[index] > 0;
    const play = () => open('game');
    const items = closet ? OUTFITS.map(id => ({
        id, title: outfitName(id, t), image: artUrl(`${id}.png`), selected: id === outfit, pick: () => setOutfit(id),
        status: id === record.outfit ? worn : record.score < UNLOCKS[id] ? stars(UNLOCKS[id]) : t('island.unlocked'),
        locked: record.score < UNLOCKS[id],
    })) : specimens.map((entry, i) => ({
        id: i, title: t(`island.${entry}.name`), image: artUrl(`guide-${i}.svg`), selected: index === i, pick: () => setIndex(i),
        status: record.counts[i] ? t('island.catches', { n: record.counts[i] }) : t('island.undiscovered'),
        locked: !record.counts[i],
    }));
    return _jsx("section", { className: css.guide, "aria-label": t('island.guide'), "data-dsh-island-guide": "", children: _jsxs("div", { className: css.inner, children: [_jsxs("header", { className: css.header, children: [_jsxs("div", { className: css.switcher, role: "group", "aria-label": t('island.collection'), children: [_jsxs("button", { type: "button", "aria-label": book, "aria-pressed": !closet, onClick: () => setCloset(false), children: [_jsx(IslandIcon, { name: "book" }), book, _jsxs("span", { children: [discovered, "/", specimens.length] })] }), _jsxs("button", { type: "button", "aria-label": wardrobe, "aria-pressed": closet, onClick: () => setCloset(true), children: [_jsx(IslandIcon, { name: "shirt" }), wardrobe, _jsxs("span", { children: [unlocked, "/", OUTFITS.length] })] })] }), _jsxs("span", { className: css.stars, children: [_jsx(IslandIcon, { name: "star" }), stars(record.score)] })] }), _jsxs("div", { className: css.content, children: [_jsx("div", { className: css.items, role: "group", "aria-label": closet ? wardrobe : book, children: items.map(item => _jsxs("button", { type: "button", "aria-pressed": item.selected, onClick: item.pick, "data-island-item": item.id, "data-undiscovered": !closet && item.locked, children: [_jsx("img", { alt: "", draggable: false, src: item.image }), _jsx("strong", { children: item.title }), _jsxs("span", { children: [closet && item.locked && _jsx(IslandIcon, { name: "lock", size: 13 }), item.id === record.outfit && _jsx(IslandIcon, { name: "check", size: 14 }), item.status] })] }, item.id)) }), _jsxs("article", { className: css.details, children: [_jsx("img", { alt: "", draggable: false, className: css.preview, "data-undiscovered": !closet && !found, src: artUrl(closet ? `${outfit}.png` : `guide-${index}.svg`) }), _jsxs("div", { className: css.copy, role: "status", "aria-atomic": "true", children: [_jsx("h3", { children: closet ? outfitName(outfit, t) : name }), closet ? _jsx("p", { children: missing > 0
                                                ? t('island.unlock', { n: missing })
                                                : wearing ? t('island.currentOutfit')
                                                    : t('island.wearHelp') })
                                            : _jsxs(_Fragment, { children: [_jsxs("p", { children: [place, " \u00B7 ", hint] }), found && _jsx("p", { children: story })] })] }), _jsxs("div", { className: css.operations, children: [!closet && _jsxs("button", { type: "button", className: css.prompt, "data-island-skill": index, "aria-haspopup": "dialog", title: t('island.work.preview'), onClick: () => skill(index), children: [_jsx(IslandIcon, { name: "link" }), t(`island.work.${id}`)] }), closet && missing <= 0 ? _jsxs("button", { className: css.action, type: "button", "aria-disabled": wearing, onClick: () => { if (!wearing)
                                                wear(outfit); }, children: [_jsx(IslandIcon, { name: wearing ? 'check' : 'shirt' }), wearing ? worn : t('island.wear')] }) : _jsxs("button", { className: css.action, type: "button", onClick: play, children: [_jsx(IslandIcon, { name: "game" }), t('island.catch')] })] })] })] })] }) });
}
