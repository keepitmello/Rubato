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
