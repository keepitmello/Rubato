import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { acquireDesktopLease, createController } from "./src/research/cua-v2/controller.mjs";
import { createCuaDriver } from "./src/research/cua-v2/driver.mjs";

// Manual only: open one disposable unsaved TextEdit window containing exactly the sentinel.
const enabled = process.platform === "darwin" && process.env.RUBATO_CUA_LIVE_SMOKE === "1";
test("TextEdit: verify reversible background edit, peek and manual conflict", { skip: !enabled }, async (t) => {
	const sentinel = "RUBATO-CUA-DISPOSABLE";
	const signal = AbortSignal.timeout(60_000);
	const lease = await acquireDesktopLease({ lockPath: join(homedir(), ".rubato/desktop.sqlite"), signal });
	const session = "smoke-" + randomUUID();
	const driver = createCuaDriver({ session, signal });
	t.after(async () => {
		try { await driver.endSession(); } finally { try { await driver.close(); } finally { lease.release(); } }
	});
	await driver.connect();
	const target = await driver.discoverTarget({ app: "TextEdit" });
	const controller = createController({ grant: { id: session, app: target.app, editDraft: true, expiresAt: Date.now() + 60_000, budget: 4 },
		driver, signal, lease, target, checkpoint() {} });
	let state = await controller.handleRequest({ tool: "observe", args: {} });
	const fill = (value, text) => {
		const control = state.controls.find((c) => c.value === value && /TextArea/i.test(c.role));
		assert.ok(control, "Prepare one unsaved TextEdit draft containing only RUBATO-CUA-DISPOSABLE");
		return controller.handleRequest({ tool: "act", args: { observation: state.observation, steps: [{ op: "fill", ref: control.ref, text }] } });
	};
	state = await fill(sentinel, sentinel + "-한글 ABC 123 👩‍💻");
	console.log("Bring TextEdit forward now without changing its content (5 seconds).");
	await sleep(5000);
	state = await fill(sentinel + "-한글 ABC 123 👩‍💻", sentinel);
	console.log("Append a character to this disposable draft now (8 seconds).");
	await sleep(8000);
	await assert.rejects(fill(sentinel, sentinel), /changed/);
});
