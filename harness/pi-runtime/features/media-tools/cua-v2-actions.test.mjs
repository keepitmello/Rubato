import assert from "node:assert/strict";
import test from "node:test";
import { actionRequest, classifyAction, chunks, validatePlan } from "./src/research/cua-v2/actions.mjs";
import { modalStack } from "./src/research/cua-v2/observation.mjs";

test("each input is strictly projected; never pass a model-owned driver option", () => {
	for (const [op, args, tool] of [["press", {key:"left"}, "press_key"], ["hotkey", {keys:["cmd","a"]}, "hotkey"],
		["type", {text:"한글"}, "type_text"], ["click", {}, "click"], ["fill", {text:"draft"}, "set_value"],
		["menu", {path:["A","B"]}, "invoke_menu"], ["scroll", {direction:"down"}, "scroll"]]) {
		const step = { op, ref:"e0", ...args };
		validatePlan({steps:[step]});
		const unsafe = {...step, locked_input:true, delivery_mode:"foreground"};
		assert.throws(() => validatePlan({steps:[unsafe]}));
		const [name, params] = actionRequest({}, unsafe);
		assert.equal(name, tool);
		assert.equal(params.locked_input, undefined);
		assert.notEqual(params.delivery_mode, "foreground");
	}
});
test("Korean composition and the system clipboard cannot be committed by a model shortcut", () => {
	const grant = {editDraft:true};
	const field = {token:"s:0", role:"AXTextArea"};
	assert.equal(classifyAction(grant, field, {op:"press", key:"return"}), "approve");
	assert.equal(classifyAction(grant, field, {op:"hotkey", keys:["cmd","v"]}), "deny");
	assert.equal(classifyAction(grant, {...field, composing:true}, {op:"fill"}), "deny");
	assert.deepEqual([...chunks("가나다한👩‍💻", 5)], ["가나다", "한", "👩‍💻"]);
});
test("nested picker sheets pop without treating dismissal as save evidence", () => {
	const sheet = {role:"AXSheet", element_index:1, element_token:"s:1"};
	const child = {...sheet, element_index:2, parent_index:1, element_token:"s:2"};
	assert.equal(modalStack({elements:[sheet,child]}).length, 2);
	assert.equal(modalStack({elements:[sheet]}).length, 1);
	assert.throws(() => modalStack({elements:[sheet,{...child,secure:true}]}));
	const panel = {blocksTask:true,matchesTask:true,identity:"tip",effect:"dismiss"};
	for (const change of [{blocksTask:false},{matchesTask:false},{effect:"submit"}])
		assert.equal(classifyAction({panel:{...panel,...change}}, {token:"s:1",identity:"tip"}, {op:"click"}), "deny");
});
