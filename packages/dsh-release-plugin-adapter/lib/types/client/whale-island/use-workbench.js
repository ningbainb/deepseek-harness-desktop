import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { boardLink, boardFailure } from "./board-link.js";
import { watchSessionSignals } from "./session-signals.js";
import { islandPulse } from "./work-state.js";
const idle = { state: 'idle', running: 0, waiting: 0, targets: [] };
function useTaskUpdate(board, task) {
    const [review, setReview] = useState();
    const [attempt, retry] = useState(0);
    useEffect(() => {
        if (!board || !task) {
            setReview(undefined);
            return;
        }
        let check;
        const refresh = () => {
            check?.abort();
            const request = check = new AbortController();
            void board.current(task, request.signal).then(latest => {
                if (!request.signal.aborted)
                    setReview(task === latest ? undefined : { source: task, latest });
            }).catch(reason => {
                if (!request.signal.aborted)
                    setReview({ source: task, failed: boardFailure(reason) });
            });
        };
        const off = board.subscribe(refresh);
        refresh();
        return () => { off(); check?.abort(); };
    }, [board, task, attempt]);
    return { revision: review?.source === task ? review : undefined, recheck: () => retry(n => n + 1) };
}
export function useWorkbench(controller, blocked) {
    const { ctx, journey, store } = controller;
    const { trip, invitation } = useSyncExternalStore(journey.subscribe, journey.getSnapshot);
    const [observed, update] = useState();
    const signals = observed ?? idle;
    const [request, setRequest] = useState();
    const [explore, setExplore] = useState(0);
    const [version, refresh] = useState(0);
    const watch = useRef(undefined);
    useLayoutEffect(() => {
        if (!controller.current())
            return;
        const current = watch.current = watchSessionSignals(ctx, update);
        const changed = () => refresh(v => v + 1);
        window.addEventListener('focus', changed);
        return () => {
            window.removeEventListener('focus', changed);
            current.dispose();
            watch.current = undefined;
        };
    }, [controller, ctx]);
    useEffect(() => {
        if (!invitation || blocked || request || !controller.current())
            return;
        const taskId = journey.accept();
        if (taskId)
            setRequest({ action: 'focus', taskId });
    }, [blocked, invitation, request, controller, journey]);
    const board = useMemo(() => {
        const link = boardLink(ctx);
        if (signals.workspaceId && signals.workspaceId === link?.workspaceId)
            return link;
    }, [ctx, signals.workspaceId, version, request]);
    const workspace = signals.workspaceId ?? board?.workspaceId;
    const active = trip && trip.workspaceId === workspace ? trip : undefined;
    useLayoutEffect(() => {
        if (observed)
            journey.select(workspace);
    }, [workspace, !!observed, journey]);
    const { revision, recheck } = useTaskUpdate(board, active?.task);
    const pulse = useMemo(() => islandPulse(signals, !!board, active), [signals, board, active?.ready, active?.species]);
    function open(intent) {
        if (!blocked && controller.current())
            setRequest(old => old ?? intent);
    }
    function play() {
        setRequest(undefined);
        if (controller.overlay || store.getSnapshot().view !== 'game')
            controller.open('game');
        else {
            setExplore(n => n + 1);
            requestAnimationFrame(() => {
                if (controller.current() && !document.hidden && !document.querySelector('dialog[open]')) {
                    document.querySelector('iframe[data-island-scene="game"]')?.focus({ preventScroll: true });
                }
            });
        }
    }
    function openBoard(id) {
        if (!controller.current() || !board?.open(id))
            return false;
        controller.revealBoard();
        return true;
    }
    async function openSession(key) {
        return !!(controller.current() && await watch.current?.open(key, controller.returnToIsland));
    }
    return {
        request, open, close: () => setRequest(undefined), play, openBoard, openSession, signals, pulse, board,
        explore, trip: active, journey, revision, recheck, append: controller.append, connected: !!observed,
    };
}
