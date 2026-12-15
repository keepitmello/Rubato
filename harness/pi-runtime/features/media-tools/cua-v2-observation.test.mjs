import test from "node:test";
import assert from "node:assert/strict";
import { actionGuard, projectObservation, rematch } from "./src/research/cua-v2/observation.mjs";
import { normalizeDriverResult } from "./src/research/cua-v2/driver.mjs";

test("semantic guard follows moved target, not a snapshot offset", () => {
	const target = { role: "AXTextField", label: "A", value: "한" };
	const raw = { document: "D", snapshot_id: "s1", elements: [target] };
	const guard = actionGuard(projectObservation(raw), "e0");
	const fresh = { ...raw, snapshot_id: "s2", truncated: true, elements: [{role:"AXClock"}, { ...target, element_token: "s2:1" }] };
	assert.equal(rematch(projectObservation(fresh), guard).token, "s2:1");
	for (const change of [{document:"other"}, {elements:[target,target]}, {elements:[{...target,value:"edit"}]}])
		assert.throws(() => rematch(projectObservation({...fresh,...change}), guard));
});
test("ambiguous AppKit errors require independent readback", () => {
	for (const code of [-25200,-25205,-25206]) assert.ok(normalizeDriverResult({isError:true,structuredContent:{code}}).requiresReadback);
});
