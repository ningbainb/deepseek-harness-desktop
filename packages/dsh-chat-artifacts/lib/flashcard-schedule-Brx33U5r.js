import { y as asObject } from "./private-app-B7kzb4KX.js";
import { Rating, createEmptyCard, fsrs } from "ts-fsrs";
//#region src/host/flashcard-schedule.ts
const scheduler = fsrs();
const ratings = {
	again: Rating.Again,
	hard: Rating.Hard,
	good: Rating.Good,
	easy: Rating.Easy
};
const isNonnegativeInteger = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isTimestamp = (value) => isNonnegativeInteger(value) && value <= 864e13;
function storedSchedule(entry, now) {
	const saved = asObject(entry.fsrs);
	if (saved?.version === 1) {
		const { due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review } = saved;
		if (isTimestamp(due) && isTimestamp(last_review) && last_review <= now.getTime() && typeof stability === "number" && Number.isFinite(stability) && stability > 0 && stability <= 36500 && typeof difficulty === "number" && difficulty >= 1 && difficulty <= 10 && isNonnegativeInteger(elapsed_days) && isNonnegativeInteger(scheduled_days) && isNonnegativeInteger(learning_steps) && isNonnegativeInteger(reps) && isNonnegativeInteger(lapses) && (state === 1 || state === 2 || state === 3)) return {
			due: new Date(due),
			stability,
			difficulty,
			elapsed_days,
			scheduled_days,
			learning_steps,
			reps,
			lapses,
			state,
			last_review: new Date(last_review)
		};
	}
	const card = createEmptyCard(now);
	if (isNonnegativeInteger(entry.repetitions) && entry.repetitions < Number.MAX_SAFE_INTEGER) card.reps = entry.repetitions;
	return card;
}
function scheduleFlashcard(entry, grade, now) {
	const { card } = scheduler.next(storedSchedule(entry, now), now, ratings[grade]);
	const due = card.due.getTime();
	return {
		...entry,
		due,
		repetitions: card.reps,
		fsrs: {
			...card,
			version: 1,
			due,
			last_review: card.last_review?.getTime()
		}
	};
}
//#endregion
export { scheduleFlashcard };
