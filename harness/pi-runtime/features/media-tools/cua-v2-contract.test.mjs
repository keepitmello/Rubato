import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { projectObservation } from "./src/research/cua-v2/observation.mjs";

// Synthetic 0.73.7 wire projections. Never record a desktop session into this directory.
const dir = new URL("./test-fixtures/cua-driver/0.73.7/", import.meta.url);
for (const file of readdirSync(dir)) test(`anonymous contract: ${file}`, () => {
	const data = readFileSync(new URL(file, dir), "utf8");
	assert.doesNotMatch(data, /@|https?:|[\\/]|\d{10}|"(?:title|url|path|description)"/i);
	const raw = JSON.parse(data, (_, value) => {
		if (typeof value === "string") assert.match(value, /^(?:s0000000[12](?::0)?|AX(?:TextArea|Group|WebArea|Table|Window|Sheet|Dialog)|Frame|Tip|Panel|View|안녕|표|ax_window_unresolved|no_change|no change)$/);
		return value;
	});
	if (file === "spaces.json") return assert.ok(raw.pid === 1 && raw.bounds.x < 0 && !raw.on_current_space);
	for (const e of raw.elements) {
		assert.equal(e.element_token, `${raw.snapshot_id}:${e.element_index}`);
		assert.ok(["Frame", "Tip", "Panel", "View", "안녕", "표"].includes(e.label));
		assert.ok(!e.value || e.value === "안녕");
	}
	if (raw.since_status) return assert.equal(raw.since_status, "no_change");
	if (/modal|overlay/.test(file)) return assert.throws(() => projectObservation(raw), /modal/);
	assert.equal(projectObservation(raw).controls.length, raw.elements.length);
});

test("0.73.7 stripped macOS capability and observation contract", async () => {
	const { driverHealth } = await import("./src/research/cua-v2/health.mjs");
	const snapshot = { driver_version: "0.73.7", checks: [
		{ name: "ax_capability", status: "pass" }, { name: "tcc_screen_recording", status: "pass" },
		{ name: "screen_capture_capability", status: "skip" }, { name: "bundle_identity", status: "fail" },
	] };
	assert.equal(driverHealth(snapshot).captureVerified, false);
	const observations = [{ role: "AXStaticText", label: "최근 표현식", value: "7 × 8" },
		{ role: "AXStaticText", label: "필드 편집", value: "56" }];
	const state = projectObservation({ elements: [], observations });
	assert.deepEqual(state.observations, observations);
	assert.equal(state.coverage.content, "semantic");
});

test("desktop tool declarations and static prompt are byte frozen", async () => {
	const { createHash } = await import("node:crypto");
	const source = file => readFileSync(new URL(`./src/research/${file}`, import.meta.url), "utf8");
	const prompt = source("cua-worker-run.mjs").split("\n").find(line => line.startsWith("const STATIC_PROMPT"));
	assert.equal(createHash("sha256").update(source("cua-v2/extension.mjs") + prompt).digest("hex"), "de1e4231a9bf3da91aaa065cbd6102a7ae364b8aee75c3be20487b58261b9f75");
});
