import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createController } from "./src/research/cua-v2/controller.mjs";
import { createCuaDriver } from "./src/research/cua-v2/driver.mjs";
import { saveCuaCheckpoint, unresolvedSibling } from "./src/research/worker-control.mjs";
import { readComputerUseSettings } from "./src/research/computer-use-config.mjs";

function scenario({ lag = 0, effect = "confirmed", scope = {} } = {}) {
	const source = {pid:2}, target = {pid:1};
	const f = { time:0, calls:0, writes:[], events:[], document:"a", value:"original" };
	const driver = {
		observe(owner) {
			const n = ++f.calls, id = "s" + n;
			if (f.pending && f.time >= lag) f.value = f.pending;
			const elements = [{role:"AXTextArea", value:owner === source ? "한글" : f.value}];
			if (n > 1) elements.unshift({role:"AXStaticText", value:"badge" + n});
			return {snapshot_id:id, pid:owner.pid, document:f.document, ui_tree_revision:n, frontmost:n % 2,
				elements:elements.map((e,i) => ({...e, element_index:i, element_token:id + ":" + i}))};
		},
		perform(owner, step) {
			assert.equal(owner, target);
			assert.equal(step.revision, f.calls);
			assert.equal(step.token, "s" + f.calls + ":1");
			f.writes.push(step.op);
			f.pending = step.text;
			return { effect, requiresReadback:effect === "unknown" };
		},
	};
	const controller = createController({ driver, source, target, signal:new AbortController().signal, lease:{held:true},
		clock:() => f.time, delay:async ms => { f.time += ms; }, checkpoint:event => f.events.push(event),
		grant:{editDraft:true, budget:8, expiresAt:60000, ...scope} });
	f.request = (tool, args = {}) => controller.handleRequest({tool,args});
	f.fill = (state, text) => f.request("act", {observation:state.observation,steps:[{op:"fill",ref:state.controls.at(-1).ref,text}]});
	return {f,controller};
}

test("source → destination without shared clipboard, despite fronting, badge churn and row moves", async () => {
	const {f} = scenario();
	const source = await f.request("observe",{role:"source"});
	const post = await f.fill(await f.request("observe"),source.controls[0].value);
	assert.equal(post.controls.at(-1).value,"한글");
	assert.deepEqual(f.writes,["fill"]);
	assert.doesNotMatch(JSON.stringify(f.events),/한글|original|badge/);
	await f.request("finish",{observation:post.observation,answer:"verified"});
});

test("source is immutable; document edits and document replacement both invalidate grants", async () => {
	for (const mode of ["source","document","value"]) {
		const {f} = scenario();
		const state = await f.request("observe",{role:mode === "source" ? mode : "destination"});
		f[mode] = "changed";
		await assert.rejects(f.fill(state,"new"));
		assert.equal(f.writes.length,0);
	}
});

test("delayed AppKit readback settles once without resending", async () => {
	const {f} = scenario({effect:"unknown",lag:1200});
	await f.fill(await f.request("observe"),"안녕하세요");
	assert.equal(f.time,1450);
	assert.equal(f.writes.length,1);
	assert.equal(f.events.at(-1).unresolved,false);
});

for (const effect of ["unverifiable","partial","refused","suspected_noop"]) test(effect + " prevents replay even under another job id", async t => {
	const dir = mkdtempSync(join(tmpdir(),"cua-queue-"));
	t.after(() => rmSync(dir,{recursive:true,force:true}));
	const first = join(dir,randomUUID());
	mkdirSync(first);
	const {f,controller} = scenario({effect,lag:6000});
	const state = await f.request("observe");
	await assert.rejects(f.fill(state,"once"));
	assert.ok(controller.unresolved);
	assert.equal(controller.resumeData,undefined);
	await assert.rejects(f.fill(state,"again"));
	assert.equal(f.writes.length,1);
	saveCuaCheckpoint(first,f.events.at(-1));
	assert.ok(unresolvedSibling(join(dir,randomUUID())));
	assert.doesNotMatch(readFileSync(join(first,"cua-state.json"),"utf8"),/once|original|AXTextArea/);
});

const app = process.env.RUBATO_CUA_SPARSE_APP;
const enabled = process.env.RUBATO_CUA_LIVE_SMOKE === "1" && process.platform === "darwin" && !!app;
test("opt-in sparse window: bounded local visual inspection only", {skip:!enabled}, async t => {
	const signal = AbortSignal.timeout(15000);
	const driver = createCuaDriver({session:randomUUID(),signal});
	t.after(async () => { try { await driver.endSession(); } finally { await driver.close(); } });
	await driver.connect();
	const target = await driver.discoverTarget({app});
	const c = createController({driver,target,signal,lease:{held:true},grant:{budget:0,expiresAt:Date.now()+15000},
		allowVisualCrops:() => readComputerUseSettings().allowVisualCrops});
	const {observation} = await c.handleRequest({tool:"observe",args:{}});
	const result = await c.handleRequest({tool:"inspect",args:{observation,regions:true}});
	assert.ok(result.visual && result.regions.length <= 12);
});


test("remote navigation targets only the registered peer viewport, verifies new text and ignores local toolbar OCR", async () => {
	let now = 0, writes = 0, reads = 0;
	const target = {pid:1,window_id:2};
	const snapshot = () => {
		const snapshot_id = "s" + ++reads;
		return {snapshot_id, elements:[{role:"AXImage", label:"viewport", element_token:snapshot_id + ":0",
			screenshot_frame:{x:0,y:80,width:800,height:500}}]};
	};
	const driver = {
		observe:snapshot,
		windows:async () => [{...target,title:"peer",is_on_screen:true,bounds:{x:-1867,y:-47}}],
		capture:async () => ({...snapshot(),capture_id:"c"+reads}),
		regions:async () => [
			{text:"local",kind:"text",bounds:{x:10,y:10,width:20,height:20}},
			{text:now >= 1200 ? "next" : "first",kind:"text",bounds:{x:10,y:120,width:20,height:20}},
		],
		perform:async (_,step) => {
			assert.equal(step.op,"scroll");
			assert.equal(step.token,"s" + reads + ":0");
			writes++;
			return {effect:"confirmed"};
		},
	};
	const c = createController({driver,target,signal:new AbortController().signal,lease:{held:true},clock:()=>now,
		delay:async ms => {now+=ms;}, allowVisualCrops:()=>true, checkpoint(){},
		grant:{budget:3,expiresAt:10000,navigate:true,remote:{peer:"peer",landmark:"viewport"}}});
	const {observation} = await c.handleRequest({tool:"observe",args:{}});
	const result = await c.handleRequest({tool:"inspect",args:{observation,regions:true}});
	assert.deepEqual(result.regions.map(r=>r.text),["first"]);
	now += 1000;
	await c.handleRequest({tool:"act",args:{observation,steps:[{op:"scroll",direction:"down",ref:"e0",expect:{role:"visualText",name:"next"}}]}});
	assert.equal(writes,1);
	assert.equal(c.unresolved,false);
});
