import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDesktopLease } from "./src/research/cua-v2/controller.mjs";
import { createCuaDriver, closeDriverTransport } from "./src/research/cua-v2/driver.mjs";
import { workerProcessCleanup } from "./src/research/worker-control.mjs";

function scratch(t) {
	const dir = mkdtempSync(join(tmpdir(), "driver lifecycle "));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("Windows simulation: two independent MCP lifetimes, end_session then stdin EOF", async t => {
	const dir = scratch(t);
	const file = join(dir, "runtime.cjs");
	const log = join(dir, "events");
	writeFileSync(file, `
		const write = event => require("node:fs").appendFileSync(process.argv[2], event + "\\n");
		require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
			const { method, params, id } = JSON.parse(line);
			if (id == null) return;
			write(params.name || method);
			const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
				serverInfo: { name: "bare-mcp", version: "1" } } : { content: [] };
			console.log(JSON.stringify({ jsonrpc: "2.0", result, id }));
		});
		process.stdin.on("end", () => write("EOF"));
	`);
	for (const session of ["original", "wake"]) {
		const driver = createCuaDriver({ executable: process.execPath, args: [file, log], platform: "win32", session });
		try { await driver.connect(); await driver.endSession(); } finally { await driver.close(); }
	}
	assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), Array(2).fill(["initialize", "end_session", "EOF"]).flat());
});

test("Windows simulation: hung runtime tree is terminated before SDK parent escalation", async () => {
	let alarm;
	const events = [];
	const timers = { setTimeout(fn, ms) { assert.ok(ms < 2000); alarm = fn; }, clearTimeout() { alarm = null; } };
	const cleanup = (child, options) => workerProcessCleanup(child, { ...options, exec(cmd, args) {
		assert.match(cmd, /taskkill.exe$/); events.push(args);
	} });
	await closeDriverTransport({ close() { events.push("EOF"); alarm(); } }, { pid: 111 }, { platform: "win32", timers, cleanup });
	assert.equal(alarm, null);
	assert.deepEqual(events, ["EOF", ["/pid", "111", "/T", "/F"]]);
	workerProcessCleanup({ pid: 111, exitCode: 0 }, { platform: "win32", exec: assert.fail })();
});

test("missing node:sqlite fails closed without creating a timestamp fallback", async t => {
	const dir = scratch(t);
	for (const loadSQLite of [async () => { throw new Error("node:sqlite unavailable"); }, async () => ({})]) {
		await assert.rejects(acquireDesktopLease({ signal: new AbortController().signal, lockPath: join(dir, "desktop.sqlite"), loadSQLite }), /node:sqlite/);
	}
	assert.deepEqual(readdirSync(dir), []);
});

test("resume uses a new session and retains unconfirmed orphan cleanup across restarts", async t => {
	const { desktopSessions, interruptionGuard } = await import("./src/research/cua-v2/lifecycle.mjs");
	const dir = scratch(t);
	const first = desktopSessions(dir);
	const driver = { startSession() {}, reconcileSession: () => false };
	await first.start(driver, 0);
	const next = desktopSessions(dir);
	assert.notEqual(first.session, next.session);
	await next.start(driver, 1);
	next.ended();
	const final = desktopSessions(dir);
	const removed = [];
	await final.start({ ...driver, reconcileSession: id => removed.push(id) }, 2);
	assert.deepEqual(removed, [first.session]);
	final.ended();
	assert.deepEqual(readdirSync(dir), []);
	const interrupted = interruptionGuard(dir);
	assert.equal(interrupted(), false);
	writeFileSync(`${dir}/desktop-interruption`, "suspend");
	assert.equal(interrupted(), true);
});

test("a crash during start preserves the orphan for the next owner", async t => {
	const { desktopSessions } = await import("./src/research/cua-v2/lifecycle.mjs");
	const home = scratch(t);
	const first = desktopSessions(home);
	await assert.rejects(first.start({ startSession() { throw new Error("disconnect"); } }, 0));
	const recovered = desktopSessions(home);
	let orphan;
	await recovered.start({ reconcileSession(id) { orphan = id; return true; }, startSession() {} }, 1);
	assert.equal(orphan, first.session);
	recovered.ended();
});
