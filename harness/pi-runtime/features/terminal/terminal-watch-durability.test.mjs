import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	IntermediateWakeBudget,
	INTERMEDIATE_WAKE_LIMIT,
	MAX_GRANTED_WAKE_LIMIT,
	MONITOR_WAKE_GRANT_HINT,
} from "./src/wake-budget.ts";

const textOf = (result) => result.content.map((part) => part.text).join("\n");

test("a grant raises one job's wake allowance up to the ceiling without refilling what was spent", () => {
	const budget = new IntermediateWakeBudget();
	const room = "vendor room";
	const own = "own test run";
	assert.equal(budget.grant([room], 10_000), MAX_GRANTED_WAKE_LIMIT, "no grant passes the ceiling");
	assert.equal(budget.grant([room], 6), MAX_GRANTED_WAKE_LIMIT, "a later smaller grant never lowers it");
	const fresh = new IntermediateWakeBudget();
	fresh.grant([room], 6);
	for (let i = 1; i < 6; i++) assert.equal(fresh.take([room]), "allow");
	assert.equal(fresh.take([room]), "last");
	assert.equal(fresh.take([room]), "quiet");
	fresh.grant([room], 8);
	assert.equal(fresh.take([room]), "allow", "raising resumes from what was already spent");
	assert.equal(fresh.take([room]), "last");
	for (let i = 0; i < INTERMEDIATE_WAKE_LIMIT - 1; i++) assert.equal(fresh.take([own]), "allow");
	assert.equal(fresh.take([own]), "last", "a job without a grant keeps the default");
	fresh.reset();
	for (let i = 1; i < 8; i++) assert.equal(fresh.take([room]), "allow", "the person speaking refills, the grant stays");
	fresh.finish([room]);
	for (let i = 1; i < INTERMEDIATE_WAKE_LIMIT; i++) fresh.take([room]);
	assert.equal(fresh.take([room]), "last", "the grant ends with the job");
});

function sessionManagerFor(dir, id) {
	return { getSessionDir: () => dir, getSessionId: () => id };
}

/** One terminal extension generation; `stop()` is the engine shutting the session down. */
async function startGeneration({ scratch, sessionManager, mode = "rpc", settings = {} }) {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	const tools = new Map();
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: { emit() {} },
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => [],
		setActiveTools() {},
	};
	registerTerminal(pi, {
		createSettingsManager: () =>
			SettingsManager.inMemory({
				terminal: { notify: "wake", monitorCoalesceWindowMs: 1, monitorRateLimitMs: 1, ...settings },
			}),
		getShellEnv: () => ({ PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", TERM: "xterm-256color" }),
	});
	const ctx = {
		mode,
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
		...(sessionManager ? { sessionManager } : {}),
	};
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	let stopped = false;
	return {
		tools,
		sent,
		pending: () => rpc.get("rubato.terminal.pending-work")(),
		personSays: (text) => handlers.get("input")({ type: "input", text, source: "rpc" }),
		waitFor: async (predicate, what, ms = 8_000) => {
			const deadline = Date.now() + ms;
			while (!sent.some(predicate) && Date.now() < deadline) await delay(25);
			const found = sent.find(predicate);
			assert.ok(found, `expected ${what}`);
			return found;
		},
		stop: async () => {
			if (stopped) return;
			stopped = true;
			await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		},
	};
}

/** A chat-room stand-in: prints one message each time the next numbered file appears. */
function roomCommand(dir, label = "MSG") {
	return `i=1; while true; do while [ ! -f '${dir}/m'$i ]; do sleep 0.05; done; printf '${label} %s\\n' $i; i=$((i+1)); done`;
}

async function postMessage(generation, dir, n, label = "MSG") {
	writeFileSync(join(dir, `m${n}`), "");
	await generation.waitFor((entry) => entry.message.content?.includes(`${label} ${n}`), `${label} ${n} delivered`);
}

function wakes(sent) {
	return sent.filter((entry) => /Monitor event/.test(entry.message.content) && entry.options?.triggerTurn === true);
}

test("a watch opted into more wakes keeps waking the session past three; the default watch goes quiet", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-watch-wakes-"));
	const generation = await startGeneration({ scratch });
	t.after(async () => {
		await generation.stop();
		rmSync(scratch, { recursive: true, force: true });
	});
	const opted = await generation.tools.get("monitor").execute("room", {
		description: "vendor room",
		command: roomCommand(scratch),
		persistent: true,
		max_wakes: 6,
	});
	assert.match(textOf(opted), /may wake you up to 6 times/);
	for (let n = 1; n <= 6; n++) await postMessage(generation, scratch, n);
	assert.equal(wakes(generation.sent).length, 6, "every vendor message woke the session");
	assert.doesNotMatch(generation.sent.at(-2).message.content, /limit reached/);
	assert.match(generation.sent.at(-1).message.content, /Intermediate wake limit reached/, "the sixth is the last");

	const raised = await generation.tools.get("monitor").execute("raise", {
		action: "rearm",
		bash_id: opted.details.bash_id,
		max_wakes: 8,
	});
	assert.match(textOf(raised), /allowance raised and re-armed[\s\S]*up to 8 times/);
	for (let n = 7; n <= 8; n++) await postMessage(generation, scratch, n);
	assert.equal(wakes(generation.sent).length, 8, "raising the paused watch let the next messages wake it");

	const other = join(scratch, "other");
	rmSync(other, { recursive: true, force: true });
	(await import("node:fs")).mkdirSync(other);
	const plain = await generation.tools.get("monitor").execute("plain", {
		description: "default room",
		command: roomCommand(other, "OTHER"),
		persistent: true,
	});
	assert.doesNotMatch(textOf(plain), /may wake you/);
	const before = generation.sent.length;
	for (let n = 1; n <= INTERMEDIATE_WAKE_LIMIT; n++) await postMessage(generation, other, n, "OTHER");
	const plainNotices = generation.sent.slice(before);
	assert.equal(plainNotices.filter((entry) => entry.options?.triggerTurn).length, INTERMEDIATE_WAKE_LIMIT);
	assert.ok(plainNotices.at(-1).message.content.includes(MONITOR_WAKE_GRANT_HINT), "the limit notice says how to raise it");
	writeFileSync(join(other, `m${INTERMEDIATE_WAKE_LIMIT + 1}`), "");
	await delay(500);
	assert.equal(generation.sent.length, before + INTERMEDIATE_WAKE_LIMIT, "past its limit the default watch stays quiet");
});

test("a sleep-wait cannot be granted more wakes", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-watch-sleep-"));
	const generation = await startGeneration({ scratch });
	t.after(async () => {
		await generation.stop();
		rmSync(scratch, { recursive: true, force: true });
	});
	const refused = await generation.tools.get("monitor").execute("sleep", {
		description: "wait a bit",
		command: "sleep 30; echo checked",
		max_wakes: 20,
	});
	assert.equal(refused.isError, true);
	assert.match(textOf(refused), /sleep-wait/);
});

function manifestOf(sessionDir) {
	const dir = join(sessionDir, "extensions", "terminal");
	const file = readdirSync(dir).find((name) => name.endsWith(".json"));
	return JSON.parse(readFileSync(join(dir, file), "utf8"));
}

test("after an engine restart a persistent watch is restarted under its id with its wake grant, and the session is told", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-watch-restore-"));
	const sessionManager = sessionManagerFor(join(scratch, "session"), "restore-command-session");
	const first = await startGeneration({ scratch, sessionManager });
	let second;
	t.after(async () => {
		await first.stop();
		await second?.stop();
		rmSync(scratch, { recursive: true, force: true });
	});
	const started = await first.tools.get("monitor").execute("room", {
		description: "vendor room",
		command: roomCommand(scratch),
		persistent: true,
		max_wakes: 9,
	});
	const monitorId = started.details.monitor_id;
	await postMessage(first, scratch, 1);
	assert.equal((await first.pending()).watching, 1);
	await first.stop();
	const suspended = manifestOf(sessionManager.getSessionDir());
	assert.equal(suspended.monitors[0].suspended, true);
	assert.equal(suspended.monitors[0].maxWakes, 9);

	second = await startGeneration({ scratch, sessionManager });
	const digest = await second.waitFor((entry) => /Terminal state after restart/.test(entry.message.content), "a restore digest");
	assert.match(digest.message.content, /restarted 1 \(vendor room\)/);
	assert.doesNotMatch(digest.message.content, /lost/);
	assert.equal((await second.pending()).watching, 1, "the watch runs again");
	const restored = manifestOf(sessionManager.getSessionDir()).monitors;
	assert.deepEqual(
		restored.map((entry) => [entry.monitorId, entry.durabilityClass, entry.maxWakes, entry.suspended]),
		[[monitorId, "restartable-command", 9, false]],
		"the restored watch keeps its id and grant for the next restart",
	);
	// The restarted command starts its own count again; a fresh message reaches the session.
	writeFileSync(join(scratch, "m2"), "");
	await second.waitFor((entry) => /Monitor event\(vendor room\): MSG/.test(entry.message.content), "an event from the restored watch");
	for (let n = 3; n <= 6; n++) await postMessage(second, scratch, n);
	assert.ok(wakes(second.sent).length > INTERMEDIATE_WAKE_LIMIT, "the restored watch keeps its raised allowance");
});

test("a file watch resumes for its remaining time, or reports that the file appeared while nothing watched", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-watch-file-"));
	const sessionManager = sessionManagerFor(join(scratch, "session"), "restore-file-session");
	const first = await startGeneration({ scratch, sessionManager });
	let second;
	t.after(async () => {
		await first.stop();
		await second?.stop();
		rmSync(scratch, { recursive: true, force: true });
	});
	await first.tools.get("monitor").execute("early", {
		description: "report appears",
		path: join(scratch, "report.txt"),
		timeout_ms: 600_000,
	});
	await first.tools.get("monitor").execute("late", {
		description: "summary appears",
		path: join(scratch, "summary.txt"),
		timeout_ms: 600_000,
	});
	await first.stop();
	writeFileSync(join(scratch, "report.txt"), "done");

	second = await startGeneration({ scratch, sessionManager });
	const digest = await second.waitFor((entry) => /Terminal state after restart/.test(entry.message.content), "a restore digest");
	assert.match(digest.message.content, /restarted 1 \(summary appears\)/);
	assert.match(digest.message.content, /already happened while down 1 \(report appears\)/);
	writeFileSync(join(scratch, "summary.txt"), "done");
	await second.waitFor((entry) => /Monitor event\(summary appears\)/.test(entry.message.content), "the resumed file watch firing");
});

test("a one-shot run restarts no watch, so it cannot be held open by one", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-watch-oneshot-"));
	const sessionManager = sessionManagerFor(join(scratch, "session"), "restore-oneshot-session");
	const first = await startGeneration({ scratch, sessionManager });
	let second;
	t.after(async () => {
		await first.stop();
		await second?.stop();
		rmSync(scratch, { recursive: true, force: true });
	});
	await first.tools.get("monitor").execute("room", {
		description: "vendor room",
		command: roomCommand(scratch),
		persistent: true,
	});
	await first.stop();
	second = await startGeneration({ scratch, sessionManager, mode: "json" });
	await delay(200);
	assert.equal((await second.pending()).watching, 0);
	assert.ok(!existsSync(join(scratch, "m1")));
});

test("restored persistent watch keeps spent wake count across restarts until a person speaks (#66)", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-watch-wake-persist-"));
	const sessionManager = sessionManagerFor(join(scratch, "session"), "restore-wake-budget-session");
	const first = await startGeneration({ scratch, sessionManager });
	let second;
	let third;
	t.after(async () => {
		await first.stop();
		await second?.stop();
		await third?.stop();
		rmSync(scratch, { recursive: true, force: true });
	});
	// Cursor file ensures each restarted process emits only fresh events after the previous generation.
	const cursor = join(scratch, "cursor");
	const command = `i=$(cat '${cursor}' 2>/dev/null || echo 1); while true; do while [ ! -f '${scratch}/m'$i ]; do sleep 0.05; done; printf 'MSG %s\\n' $i; i=$((i+1)); printf '%s' "$i" > '${cursor}'; done`;
	const started = await first.tools.get("monitor").execute("room", {
		description: "vendor room",
		command,
		persistent: true,
		max_wakes: 5,
	});
	const monitorId = started.details.monitor_id;

	// Spend 3 of 5 wakes before the first restart.
	for (let n = 1; n <= 3; n++) await postMessage(first, scratch, n);
	assert.equal(wakes(first.sent).length, 3);
	await first.stop();
	assert.equal(manifestOf(sessionManager.getSessionDir()).monitors[0].wakeCount, 3);

	// After restart without person input, only 2 wakes remain (total 5 across restarts).
	second = await startGeneration({ scratch, sessionManager });
	await second.waitFor((entry) => /Terminal state after restart/.test(entry.message.content), "restore digest");
	assert.equal(manifestOf(sessionManager.getSessionDir()).monitors[0].wakeCount, 3);
	await postMessage(second, scratch, 4);
	await postMessage(second, scratch, 5);
	assert.equal(wakes(second.sent).length, 2, "remaining budget allows 2 wakes (5 total across restart)");
	await second.stop();
	const exhaustedManifest = manifestOf(sessionManager.getSessionDir()).monitors[0];
	assert.equal(exhaustedManifest.wakeCount, 5);
	assert.equal(exhaustedManifest.deliveryPaused, true);

	// Second restart with exhausted budget must still refuse to wake the model even after manual rearm.
	third = await startGeneration({ scratch, sessionManager });
	await third.waitFor((entry) => /Terminal state after restart/.test(entry.message.content), "second restore digest");
	assert.equal(manifestOf(sessionManager.getSessionDir()).monitors[0].wakeCount, 5);
	writeFileSync(join(scratch, "m6"), "");
	await delay(250);
	assert.equal(wakes(third.sent).length, 0, "exhausted watch stays quiet after restart");
	await third.tools.get("monitor").execute("rearm", { action: "rearm", bash_id: monitorId });
	writeFileSync(join(scratch, "m7"), "");
	await third.waitFor((entry) => entry.message.content?.includes("MSG 7"), "quiet delivery of MSG 7 after rearm");
	assert.equal(wakes(third.sent).length, 0, "manual rearm without person input still cannot wake");

	// Genuine person input resets both the live budget and the persisted manifest wakeCount, resuming wakes.
	third.personSays("keep watching");
	await delay(100);
	assert.equal(manifestOf(sessionManager.getSessionDir()).monitors[0].wakeCount, 0);
	await postMessage(third, scratch, 8);
	assert.equal(wakes(third.sent).length, 1, "watch wakes normally again after person input");
});
