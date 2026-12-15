import test from "node:test";
import assert from "node:assert/strict";
import { createVisualSurface, checkRemote } from "./src/research/cua-v2/visual.mjs";
import { actionRequest } from "./src/research/cua-v2/actions.mjs";

const target = {pid:1, window_id:1};
const state = { id:"o1", coverage:{ walk:"complete", projection:"complete" } };
const box = {space:"screenshot",x1:100,y1:100,x2:200,y2:200};
const point = {space:"zoom",x:5,y:6};
function fixture() {
	const f = { now:0, allowed:true, captures:0, parses:0, w:{...target, bounds:{x:-1867,y:-47}, is_on_screen:true} };
	f.driver = {
		windows: async () => [f.w],
		capture: async () => ({capture_id:"c" + ++f.captures, elements:[]}),
		regions: async id => { f.parses++; assert.equal(id,"c1"); return Array(22).fill({text:"item"}); },
		zoom: async () => ({mimeType:"image/jpeg", data:"crop"}),
	};
	f.surface = createVisualSurface({driver:f.driver, allowed:() => f.allowed, clock:() => f.now, check() {}});
	return f;
}
test("capture cache and parse cap; opt-out also stops cached OCR and late results", async () => {
	const f = fixture();
	for (let i=0;i<2;i++) assert.equal((await f.surface.inspect(target,state)).regions.length,12);
	assert.equal(f.parses,1);
	f.allowed = false;
	await assert.rejects(f.surface.inspect(target,state));
	assert.equal(f.captures,1);
	const late = fixture();
	late.driver.regions = async () => { late.allowed=false; return [{text:"private"}]; };
	await assert.rejects(late.surface.inspect(target,state));
});
test("single-use mapping, no desktop coordinate math, off-Space and protected capture rejected", async () => {
	const f = fixture();
	await assert.rejects(f.surface.inspect(target,{...state,protectedContent:true}));
	f.w.on_current_space=false;
	await assert.rejects(f.surface.inspect(target,state,box));
	assert.equal(f.captures,0);
	f.w.on_current_space=true;
	await f.surface.inspect(target,state,box);
	const pixel = await f.surface.consume(target,state,point);
	assert.equal(actionRequest(target,{op:"click",pixel})[1].x,5);
	assert.equal(actionRequest(target,{op:"type",pixel})[1].from_zoom,undefined);
	await assert.rejects(f.surface.consume(target,state,point));
	await f.surface.inspect(target,state,box);
	f.w.bounds.x++;
	await assert.rejects(f.surface.consume(target,state,point));
});
test("missing perception offers zoom and fresh capture is rate limited", async () => {
	const f = fixture();
	f.driver.regions = async () => { throw new Error("absent"); };
	assert.equal((await f.surface.inspect(target,state)).next,"zoom");
	assert.equal((await f.surface.inspect(target,{...state,id:"o2"})).signal,"slow_or_loading");
});
test("remote peer, padded viewport and resolution are bound", () => {
	const remote = {peer:"A", landmark:"workspace", frame:{width:900}, viewport:{...box,x1:0,y1:80,x2:900,y2:800}};
	const frame = {title:"A",elements:[{label:"workspace",screenshot_frame:remote.frame}]};
	checkRemote(remote,box,frame);
	assert.throws(() => checkRemote(remote,box,{...frame,title:"B"}));
	assert.throws(() => checkRemote(remote,{...box,y1:90},frame));
	assert.throws(() => checkRemote({...remote,frame:{width:700}},box,frame));
});
