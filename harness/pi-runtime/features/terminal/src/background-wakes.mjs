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

// One gate per session, used by the Pi prompt driver and the external AGY
// transport. Ownership ends at acceptance, not when a producer calls send.
// submit() returns the actual delivery promise, including on a duplicate.
export function createBackgroundGate({ deliver, schedule = queueMicrotask, current = () => true, retract }) {
	const consumed = new Set();
	const delivered = new Set();
	const inFlight = new Map();
	const running = new Set();
	let pending = [];
	let closed = false;
	const remember = (set, key) => {
		set.add(key);
		if (set.size > 4096) set.delete(set.values().next().value);
	};
	function consume(key) {
		if (typeof key !== "string" || !key.trim()) return;
		key = key.trim();
		running.delete(key);
		remember(consumed, key);
		retract?.(key);
	}
	function finish(item, error) {
		for (const key of item.keys) {
			if (inFlight.get(key) !== item) continue;
			inFlight.delete(key);
			if (!error) remember(delivered, key);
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
			else finish(item);
		}
		if (!ready.length) return;
		try {
			// A native batch has a single acceptance. Durable transports return
			// one receipt per envelope so a failed sibling can be retried alone.
			const receipts = deliver(ready);
			if (Array.isArray(receipts)) {
				await Promise.all(ready.map((item, i) => Promise.resolve(receipts[i])
					.then(() => finish(item), error => finish(item, error))));
			} else {
				await receipts;
				for (const item of ready) finish(item);
			}
		} catch (error) {
			for (const item of ready) finish(item, error);
		}
	}
	function submit(message, options) {
		if (closed || !current()) return Promise.resolve();
		const keys = backgroundKeys(message);
		for (const key of keys) running.delete(key);
		const available = keys.filter(k => !consumed.has(k) && !delivered.has(k));
		if (keys.length && !available.length) return Promise.resolve();
		if (available.length && available.every(k => inFlight.has(k))) {
			return Promise.all(available.map(k => inFlight.get(k).promise)).then(() => {});
		}
		let resolve, reject;
		const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
		const item = { message, options, keys, promise, resolve, reject,
			live: () => !closed && current() && (!keys.length || keys.some(k => !consumed.has(k) && !delivered.has(k))) };
		for (const key of available) if (!inFlight.has(key)) inFlight.set(key, item);
		pending.push(item);
		if (pending.length === 1) schedule(flush);
		return promise;
	}
	function retire() {
		// A late exit from work already running at Stop cannot open a new turn.
		for (const key of running) consume(key);
		for (const item of pending) finish(item);
		pending = [];
	}
	function close() {
		closed = true;
		retire();
	}
	function started(key) {
		if (!closed && typeof key === "string" && key && !consumed.has(key)) remember(running, key);
	}
	return { submit, started, consume, retire, close, consumed: key => consumed.has(key) };
}

export function nativeBackgroundGate(session) {
	const owner = session.sessionId;
	return createBackgroundGate({
		current: () => session.sessionId === owner,
		retract: key => session.agent.retractBackgroundNotice(key),
		schedule(flush) {
			// Keep settlement held, but validate *inside* the deferred action.
			// While streaming, enqueue synchronously to preserve order with input.
			if (session._isEmittingAgentSettled) session._deferredSettledActions.push(flush);
			else if (session.isStreaming) void flush();
			else queueMicrotask(flush);
		},
		deliver(batch) {
			const messages = batch.map(({ message }) => message);
			if (!session.isStreaming) return session._runAgentPrompt(messages);
			for (const { message, options } of batch) {
				if (options.deliverAs === "followUp") session.agent.followUp(message);
				else session.agent.steer(message);
			}
		},
	});
}
