// Model-facing reports are opt-out, not an allowlist of today's tools.
// Session mail, user input and control continuations have their own ordering.
// Also embedded in the low-level queue patch, so keep this predicate standalone.
export function isBackgroundReport(message) {
	if (!message || (message.role !== undefined && message.role !== "custom")) return false;
	switch (message.customType) {
		case "rubato-session-message":
		case "goal-continuation":
		case "loop-guard:recovery":
		case "rubato.auto-compact.nudge":
		case "rubato-companion.reply-reminder":
		case "rubato-context-continue":
		case "rubato-context-checkpoint-request":
			return false;
		default:
			return typeof message.customType === "string";
	}
}

// Never deduplicate by text, by agent id alone, or by a monitor's session
// id: two identical reports can be different events. An opaque legacy batch
// is indivisible; only suppress it if *every* result has been accounted for.
export function backgroundKeys(message) {
	const d = message?.details;
	if (!d || typeof d !== "object") return [];
	const keys = Array.isArray(d.backgroundNoticeKeys) ? d.backgroundNoticeKeys : [d.backgroundNoticeKey];
	const explicit = [...new Set(keys.filter(k => typeof k === "string" && k.trim()).map(k => k.trim()))];
	if (explicit.length) return explicit;
	if (message.customType === "rubato:research-completion" && d.id) return [`research:${d.id}`];
	if (message.customType === "rubato-runtime:wake" && Array.isArray(d)) {
		const nested = d.map(backgroundKeys);
		return nested.every(part => part.length) ? nested.flat() : [];
	}
	if (message.customType === "rubato.task.completion" && Array.isArray(d)) {
		const result = [];
		for (const item of d) {
			const epoch = item?.runEpoch ?? item?.run_epoch;
			if (!item?.agentId || !Number.isInteger(epoch)) return [];
			result.push(`task:${item.agentId}@${epoch}`);
		}
		return result;
	}
	if (Array.isArray(d.messageIds) && d.messageIds.length && d.messageIds.every(id => typeof id === "string" && id)) {
		return d.messageIds.map(id => `mail:${id}`);
	}
	if (d.messageId && typeof d.messageId === "string") return [`mail:${d.messageId}`];
	return [];
}

// A queue receipt suppresses duplicates only while the queue still owns the
// message. Persistence (Pi) or a transport acknowledgement (AGY) commits it.
const QUEUED = Symbol("queued");
export function createBackgroundGate({ deliver, schedule = queueMicrotask, current = () => true, retract, clear }) {
	const consumed = new Set();
	const delivered = new Set();
	const queued = new Set();
	const inFlight = new Map();
	const running = new Map();
	let pending = [];
	let closed = false;
	let generation = 0;
	const remember = (set, key) => {
		set.add(key);
		if (set.size > 4096) set.delete(set.values().next().value);
	};
	function consume(key) {
		if (typeof key !== "string" || !key.trim()) return;
		key = key.trim();
		running.delete(key);
		queued.delete(key);
		remember(consumed, key);
		retract?.(key);
	}
	function commit(message) {
		for (const key of backgroundKeys(message)) {
			running.delete(key);
			queued.delete(key);
			remember(delivered, key);
		}
	}
	function finish(item, error, receipt) {
		for (const key of item.keys) {
			if (inFlight.get(key) !== item) continue;
			inFlight.delete(key);
			if (error || receipt === false || !item.liveKey(key)) continue;
			if (receipt === QUEUED) queued.add(key);
			else {
				running.delete(key);
				remember(delivered, key);
			}
		}
		if (error) item.reject(error);
		else item.resolve();
	}
	async function flush() {
		const batch = pending;
		pending = [];
		const ready = [];
		for (const item of batch) {
			if (item.live()) ready.push(item);
			else finish(item, undefined, false);
		}
		if (!ready.length) return;
		try {
			// A native batch has a single acceptance. Durable transports return
			// one receipt per envelope so a failed sibling can be retried alone.
			const receipts = deliver(ready);
			if (Array.isArray(receipts)) {
				await Promise.all(ready.map((item, i) => Promise.resolve(receipts[i])
					.then(receipt => finish(item, undefined, receipt), error => finish(item, error))));
			} else {
				const receipt = receipts === QUEUED ? QUEUED : await receipts;
				for (const item of ready) finish(item, undefined, receipt);
			}
		} catch (error) {
			for (const item of ready) finish(item, error);
		}
	}
	const availableKey = key => !consumed.has(key) && !delivered.has(key) && !queued.has(key);
	function accepts(message) {
		const keys = backgroundKeys(message);
		return !closed && current() && (!keys.length || keys.some(availableKey));
	}
	function submit(message, options) {
		if (closed || !current()) return Promise.resolve();
		const keys = backgroundKeys(message);
		const available = keys.filter(availableKey);
		if (keys.length && !available.length) return Promise.resolve();
		if (available.length && available.every(k => inFlight.has(k))) {
			return Promise.all(available.map(k => inFlight.get(k).promise)).then(() => {});
		}
		let resolve, reject;
		const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
		const epoch = generation;
		const valid = () => epoch === generation && !closed && current();
		const origin = keys.map(key => running.get(key)).find(value => value !== undefined);
		const item = { message, options, keys, origin, promise, resolve, reject,
			liveKey: key => valid() && availableKey(key),
			live: () => valid() && (!keys.length || keys.some(availableKey)) };
		for (const key of available) if (!inFlight.has(key)) inFlight.set(key, item);
		pending.push(item);
		if (pending.length === 1) schedule(flush);
		return promise;
	}
	function retire() {
		// A late exit from work already running at Stop cannot open a new turn.
		generation++;
		for (const key of running.keys()) consume(key);
		for (const item of pending) finish(item, undefined, false);
		pending = [];
		inFlight.clear();
		queued.clear();
		clear?.();
	}
	function close() {
		closed = true;
		retire();
	}
	function started(key, captureOrigin) {
		if (closed || typeof key !== "string" || !key.trim()) return;
		key = key.trim();
		// Status refreshes can repeat a start in a later run. Keep the first
		// origin until consumption, Stop or confirmed delivery.
		if (running.has(key) || !availableKey(key)) return;
		running.set(key, captureOrigin?.());
		if (running.size > 4096) running.delete(running.keys().next().value);
	}
	return { submit, started, consume, retire, close, accepts, commit, discardQueue: () => queued.clear(),
		consumed: key => consumed.has(key) };
}

export function nativeBackgroundGate(session) {
	const owner = session.sessionId;
	const prune = keep => {
		for (const name of ["_pendingCustomMessages", "_pendingNextTurnMessages"]) {
			if (session[name]) session[name] = session[name].filter(m => !isBackgroundReport(m) || keep(m));
		}
	};
	function dispatch(flush) {
		// The session can change state between scheduling and the microtask.
		if (session._isEmittingAgentSettled) {
			session._deferredSettledActions.push(() => dispatch(flush));
		} else if (!session.isStreaming && session._backgroundPreflights) {
			session._resumeBackground = () => dispatch(flush);
		} else if (!session.isStreaming && session.isCompacting) {
			void session.waitForIdle().then(() => dispatch(flush));
		} else return flush();
	}
	const gate = createBackgroundGate({
		current: () => session.sessionId === owner,
		retract(key) {
			session.agent.retractBackgroundNotice(key);
			prune(message => {
				const keys = backgroundKeys(message);
				return !keys.length || !keys.every(gate.consumed);
			});
		},
		clear() {
			session.agent.clearBackgroundNotices();
			prune(() => false);
		},
		schedule(flush) {
			if (session._isEmittingAgentSettled || session.isStreaming) void dispatch(flush);
			else queueMicrotask(() => dispatch(flush));
		},
		deliver(batch) {
			const messages = batch.map(({ message }) => message);
			if (!session.isStreaming) {
				// pi 1.10 starts a custom turn with one message and consumes the nextTurn
				// queue immediately after it. Keep this batch together across startup hooks.
				const [message, ...rest] = messages;
				session._pendingNextTurnMessages.unshift(...rest);
				return session._startRun({ messageType: "custom", message }).catch(error => {
					// Startup may have failed before consuming the queue; a retry owns the batch.
					session._pendingNextTurnMessages = session._pendingNextTurnMessages.filter(item => !rest.includes(item));
					throw error;
				});
			}
			for (const { message, options } of batch) {
				if (options?.deliverAs === "followUp") session.agent.followUp(message);
				else session.agent.steer(message);
			}
			return QUEUED;
		},
	});
	return gate;
}
