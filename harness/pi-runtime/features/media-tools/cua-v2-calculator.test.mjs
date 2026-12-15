import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createCuaDriver } from "./src/research/cua-v2/driver.mjs";

const enabled = process.platform === "darwin" && process.env.RUBATO_CUA_LIVE_SMOKE === "1";
test("Calculator: bind a running calculator and find the numeric keypad", { skip: !enabled }, async t => {
	const driver = createCuaDriver({session: randomUUID()});
	t.after(async () => { try { await driver.endSession(); } finally { await driver.close(); } });
	await driver.connect();
	const target = await driver.discoverTarget({app:"com.apple.calculator"});
	const {elements} = await driver.observe(target);
	assert.ok(elements.filter(e => e.role === "AXButton" && e.element_token).length >= 10);
});
