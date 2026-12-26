import { RUN_CODE_NAME } from "@deepseek-ai/dsh-tools";
//#region src/recovery.ts
const FRIENDLY_CANCELLED_MESSAGE = "当前执行已停止，排队消息将继续发送。";
const OBJECT_ABORT_MESSAGE = "code run failed (abort): [object Object]";
const explicitlyManagedQueues = /* @__PURE__ */ new WeakSet();
/** The agent owner will validate and recover its own pending turns. */
function manageQueuedTurnsExplicitly(agent) {
	explicitlyManagedQueues.add(agent);
}
/** Wake an existing queue without emitting new discard and insertion events. */
function recoverQueuedTurns(agent) {
	if (agent.status !== "idle") return false;
	const candidate = agent.inbox.nextTurn.at(-1);
	if (candidate === void 0) return false;
	if (typeof agent.wake === "function") {
		agent.wake();
		return true;
	}
	if (!agent.inbox.remove(candidate.id)) return false;
	try {
		agent.followup(candidate);
	} catch (error) {
		if (!agent.inbox.nextTurn.some((message) => message.id === candidate.id)) agent.inbox.append("next-turn", candidate);
		throw error;
	}
	return true;
}
/** Remember only the current backlog. A failed pre-step can return a cloned
* claim to the queue and emit idle again without admitting any user message. */
function createQueueRecoveryScheduler(enqueue = queueMicrotask, onError = () => void 0) {
	const pending = /* @__PURE__ */ new WeakMap();
	const previous = /* @__PURE__ */ new WeakMap();
	return (agent, status) => {
		if (status !== "idle") {
			pending.delete(agent);
			return;
		}
		if (explicitlyManagedQueues.has(agent) || pending.has(agent)) return;
		const ticket = {};
		pending.set(agent, ticket);
		const current = () => pending.get(agent) === ticket && agent.status === "idle" && !explicitlyManagedQueues.has(agent);
		enqueue(async () => {
			try {
				if (!current()) return;
				const { nextTurn, nextStep = [] } = agent.inbox;
				const head = nextTurn[0];
				if (!head) {
					previous.delete(agent);
					return;
				}
				const ids = new Set([...nextTurn, ...nextStep].map((message) => message.id));
				const prior = previous.get(agent);
				if (prior && ids.has(prior.hold)) return;
				const { session } = agent;
				let through = session?.seq;
				if (typeof session?.readEvents === "function") {
					const checked = prior?.checked;
					let from = checked && [...ids].every((id) => checked.has(id)) ? prior.through : void 0;
					let restored;
					for (let pass = 0; pass < 2; pass++) {
						through = session.seq;
						const events = await session.readEvents(from, through);
						if (!current() || agent.session !== session || agent.inbox.nextTurn !== nextTurn || agent.inbox.nextStep !== nextStep) return;
						for (const event of events) {
							if (event.type === "turn/start") restored = void 0;
							if (event.type === "agent/inbox/spliced" && event.data.target === "next-turn" && event.data.start === 0) restored = event.data.inserted[0]?.id;
							let hold;
							if (event.type === "user/message") hold = event.data.id;
							if (event.type === "turn/end" && event.data.reason.kind === "error" && event.data.reason.error?.code === "MODEL_SWITCH_COMPACTION_FAILED") hold = restored;
							if (hold === void 0 || !ids.has(hold)) continue;
							previous.set(agent, { hold });
							return;
						}
						if (session.seq === through) break;
						from = through;
					}
					if (session.seq !== through) return;
				}
				previous.set(agent, {
					hold: head.id,
					checked: ids,
					through
				});
				recoverQueuedTurns(agent);
			} catch (error) {
				onError(error);
			} finally {
				if (pending.get(agent) === ticket) pending.delete(agent);
			}
		});
	};
}
function isKnownObjectAbort(exec, result) {
	return exec.name === RUN_CODE_NAME && result.isError && result.error.info?.code === "CODE_RUN_FAILED" && result.error.message.includes(OBJECT_ABORT_MESSAGE);
}
/** Replace only the malformed rc.6 user-cancel presentation. */
function normalizeCancellationDecision(exec, result, decision) {
	if (!isKnownObjectAbort(exec, result)) return decision;
	if (decision.kind !== "accept" || "value" in decision) return decision;
	const content = [{
		type: "text",
		text: FRIENDLY_CANCELLED_MESSAGE
	}];
	return {
		...decision,
		content
	};
}
//#endregion
export { FRIENDLY_CANCELLED_MESSAGE, createQueueRecoveryScheduler, manageQueuedTurnsExplicitly, normalizeCancellationDecision, recoverQueuedTurns };
