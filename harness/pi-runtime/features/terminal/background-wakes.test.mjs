import assert from "node:assert/strict";
import test from "node:test";
import { createBackgroundGate, isBackgroundReport, nativeBackgroundGate } from "./src/background-wakes.mjs";
import { EvalNotifier } from "../codemode/src/extension/eval-notifier.ts";

const terminal = id => ({ customType: "senpi-terminal:notification", content: id, details: { backgroundNoticeKey: `terminal:${id}` } });
const task = epoch => ({ customType: "rubato-runtime:wake", content: "done", details: [
	{ customType: "rubato.task.completion", details: [{ agentId: "agent", runEpoch: epoch }] },
] });

function customRuns(turns) {
	return {
		_pendingNextTurnMessages: [],
		async _startRun({ messageType, message }) {
			assert.equal(messageType, "custom");
			turns.push([message, ...this._pendingNextTurnMessages.splice(0)]);
		},
	};
}

test("one idle turn across sources, not one per producer; retries and new runs differ", async () => {
	const turns = [];
	const gate = nativeBackgroundGate({ sessionId: "s", ...customRuns(turns) });
	const monitor = { customType: "senpi-monitor:notification", content: "same text" };
	const research = { customType: "rubato:research-completion", details: { id: "r" } };
	const batch = [terminal("a"), task(1), monitor, research, { customType: "new-tool" }];
	await Promise.all([...batch, terminal("a"), task(1), research].map(message => gate.submit(message)));
	assert.deepEqual(turns, [batch]);
	await Promise.all([task(1), task(2), monitor, research].map(message => gate.submit(message)));
	assert.deepEqual(turns[1], [task(2), monitor]);
	for (const customType of ["rubato-session-message", "goal-continuation", "rubato-companion.reply-reminder"]) {
		assert.equal(isBackgroundReport({ customType }), false);
	}
	assert.equal(isBackgroundReport({ role: "user", customType: "new-tool" }), false);
});

test("recheck after settlement, including a peek of just one cell in the batch", async () => {
	const turns = [];
	const session = { sessionId: "s", _isEmittingAgentSettled: true, _deferredSettledActions: [],
		agent: { retractBackgroundNotice() {} }, ...customRuns(turns) };
	const gate = nativeBackgroundGate(session);
	const notifier = new EvalNotifier({
		getMode: () => "wake", getContext: () => ({ mode: "interactive", model: {} }),
		sendMessage: (message, options) => gate.submit(message, options),
	});
	notifier.notify([{ cellId: "a", content: "read" }, { cellId: "b", content: "needed" }]);
	gate.consume("eval:a");
	assert.equal(session._deferredSettledActions.length, 1);
	session._isEmittingAgentSettled = false;
	await session._deferredSettledActions.shift()();
	assert.deepEqual(turns.map(batch => batch.map(m => m.content)), [["needed"]]);
	session._isEmittingAgentSettled = true;
	const old = gate.submit(terminal("late"));
	session.sessionId = "other";
	session._isEmittingAgentSettled = false;
	await session._deferredSettledActions.shift()();
	await old;
	assert.equal(turns.length, 1);
});

test("an idle flush cannot enter settlement or compaction even if they begin after submission", async () => {
	const turns = [];
	const idle = Promise.withResolvers();
	const session = { sessionId: "s", _deferredSettledActions: [], waitForIdle: () => idle.promise,
		...customRuns(turns) };
	const gate = nativeBackgroundGate(session);
	const first = gate.submit(task(1));
	session._isEmittingAgentSettled = true;
	await Promise.resolve();
	assert.deepEqual(turns, []);
	session._isEmittingAgentSettled = false;
	session.isCompacting = true;
	await session._deferredSettledActions.shift()();
	assert.deepEqual(turns, []);
	session.isCompacting = false;
	idle.resolve();
	await first;
	assert.deepEqual(turns, [[task(1)]]);
});

test("Stop forgets uncommitted mail, research and task queues, but not persisted deliveries", async () => {
	const queue = [], turns = [];
	const session = { sessionId: "s", isStreaming: true, ...customRuns(turns),
		agent: { steer: m => queue.push(m), followUp: m => queue.push(m),
			clearBackgroundNotices: () => { queue.length = 0; }, retractBackgroundNotice() {} } };
	const gate = nativeBackgroundGate(session);
	const retry = [task(1), { customType: "rubato.team.message", details: { messageId: "m" } },
		{ customType: "rubato:research-completion", details: { id: "r" } }];
	await gate.submit(task(2), { deliverAs: "followUp" });
	gate.commit(queue.shift());
	for (const message of [...retry, ...retry]) await gate.submit(message);
	assert.deepEqual(queue, retry);
	gate.retire();
	session.isStreaming = false;
	const pending = gate.submit(task(3));
	gate.retire();
	await pending;
	await Promise.all([...retry, task(2), task(3)].map(m => gate.submit(m)));
	assert.deepEqual(turns, [[...retry, task(3)]]);
});

test("stop silences both pending and late exits without starving the next request", async () => {
	const turns = [];
	const gate = createBackgroundGate({ deliver: batch => turns.push(batch.map(item => item.message.content)) });
	gate.started("terminal:late");
	const pending = gate.submit(terminal("pending"));
	gate.retire();
	await Promise.all([pending, gate.submit(terminal("late")), gate.submit(terminal("fresh"))]);
	assert.deepEqual(turns, [["fresh"]]);
	gate.close();
	await gate.submit(terminal("closed"));
	assert.equal(turns.length, 1);
});

test("only failed deliveries retry; concurrent duplicates share the real receipt", async () => {
	const attempts = [];
	const gate = createBackgroundGate({ deliver: batch => batch.map(async item => {
		attempts.push(item.message.content);
		if (attempts.length === 1) throw new Error("offline");
	}) });
	const first = await Promise.allSettled(["a", "a", "b"].map(id => gate.submit(terminal(id))));
	assert.deepEqual(first.map(entry => entry.status), ["rejected", "rejected", "fulfilled"]);
	await Promise.all(["a", "b"].map(id => gate.submit(terminal(id))));
	assert.deepEqual(attempts, ["a", "b", "a"]);
});
