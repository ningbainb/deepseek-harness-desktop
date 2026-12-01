import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import { asObject } from "../core/mcp-apps.js";
const scheduler = fsrs();
const ratings = {
    again: Rating.Again,
    hard: Rating.Hard,
    good: Rating.Good,
    easy: Rating.Easy,
};
const isNonnegativeInteger = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isTimestamp = (value) => isNonnegativeInteger(value) && value <= 8.64e15;
function storedSchedule(entry, now) {
    const saved = asObject(entry.fsrs);
    if (saved?.version === 1) {
        const { due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review } = saved;
        if (isTimestamp(due) && isTimestamp(last_review) && last_review <= now.getTime()
            && typeof stability === 'number' && Number.isFinite(stability) && stability > 0 && stability <= 36_500
            && typeof difficulty === 'number' && difficulty >= 1 && difficulty <= 10
            && isNonnegativeInteger(elapsed_days) && isNonnegativeInteger(scheduled_days)
            && isNonnegativeInteger(learning_steps) && isNonnegativeInteger(reps) && isNonnegativeInteger(lapses)
            && (state === 1 || state === 2 || state === 3)) {
            return { due: new Date(due), stability, difficulty, elapsed_days, scheduled_days,
                learning_steps, reps, lapses, state, last_review: new Date(last_review) };
        }
    }
    // Legacy cards have a due date and count but never recorded recall history.
    // The caller preserves their due date and starts FSRS at their next review.
    const card = createEmptyCard(now);
    if (isNonnegativeInteger(entry.repetitions) && entry.repetitions < Number.MAX_SAFE_INTEGER)
        card.reps = entry.repetitions;
    return card;
}
export function scheduleFlashcard(entry, grade, now) {
    const { card } = scheduler.next(storedSchedule(entry, now), now, ratings[grade]);
    const due = card.due.getTime();
    return {
        ...entry,
        due,
        repetitions: card.reps,
        fsrs: { ...card, version: 1, due, last_review: card.last_review?.getTime() },
    };
}
