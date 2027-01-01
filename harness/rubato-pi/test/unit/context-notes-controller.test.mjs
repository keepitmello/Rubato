import test from "node:test";
import assert from "node:assert/strict";
import {
  assertStorageAvailable,
  ContextNotesController,
  GUIDANCE,
  IN_FLIGHT_CONTEXT_USAGE,
  ON_WINDOW_ROLLOVER_SCHEDULED,
} from "../../src/context-notes/controller.mjs";
import { contextNotesConfig } from "../../src/context-notes/config.mjs";
import { CHECKPOINT_NOTE, NOTE_ENTRY, SOURCE, decodeBootstrap, messageText } from "../../src/context-notes/protocol.mjs";
import { createContextNotesTools } from "../../src/context-notes/tools.mjs";
import { fakeSession } from "../helpers/context-notes-fake.mjs";

function setup(t, { env } = {}) {
  const f=fakeSession(t); f.addMessage("user", "Fix the cache. Preserve the public API.");
  const c=new ContextNotesController(f.pi,f.ctx,{ requireEngine:false, ...(env ? { env } : {}),
    config:contextNotesConfig({ RUBATO_CONTEXT_WINDOW_TOKENS:"12000" }),
    handoffOptions: { loadModels: async () => [], runAgyTurn: async () => ({ code: 1, stdout: "" }) } });
  t.after(()=>c.close());
  return {...f,c};
}
const save=(f,text="Goal: fix cache. Next: run tests. Original requirement in history.")=>f.c.writeNote({path:CHECKPOINT_NOTE,text},f.ctx,{operationId:"save1"});

test("new_context schedules at tool boundary; new active input has only hints", async(t)=>{
  const f=setup(t); const old=f.c.window.windowId;
  const original=f.c.store.branch.find(e=>e.type==="message");
  const raw=JSON.stringify(original); save(f,"PRIVATE CHECKPOINT BODY");
  f.c.requestWindow(f.ctx);
  assert.equal(f.c.window.windowId,old);
  f.addMessage("toolResult","result from the last tool in the group",{toolName:"new_context",toolCallId:"n1"});
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.notEqual(f.c.window.windowId,old);
  const active=f.build().messages;
  assert.equal(active.length,1); assert.equal(active[0].role,"user");
  const text=messageText(active[0]); assert.ok(text.includes(CHECKPOINT_NOTE));
  assert.ok(!text.includes("PRIVATE CHECKPOINT BODY")); assert.ok(!text.includes("Fix the cache"));
  assert.equal(JSON.stringify(f.entries.find(e=>e.id===original.id)),raw);
  assert.ok(f.c.store.readItem({window_id:old,item_id:original.id}).content.includes("Fix the cache"));
  assert.equal(f.c.store.listItems({query:"last tool"},true).items.length,1);
  assert.equal(f.c.store.noteText(CHECKPOINT_NOTE),"PRIVATE CHECKPOINT BODY");
  assert.equal(f.c.store.diagnostics().filter(e=>e.event==="transition_committed").length,1);
});
test("window reset requires a checkpoint and cannot silently use a summary", async(t)=>{
  const f=setup(t); const old=f.c.window.windowId;
  f.c.requestCheckpoint();
  assert.throws(()=>f.c.requestWindow(f.ctx),/handoff\.md/);
  await assert.rejects(f.c.roll(f.ctx),/노트/);
  assert.equal(f.c.window.windowId,old); assert.equal(f.entries.filter(e=>e.type==="compaction").length,0);
});
test("new user request after checkpoint vetoes a queued transition", async(t)=>{
  const f=setup(t); save(f); f.c.requestWindow(f.ctx); const old=f.c.window.windowId;
  f.addMessage("user","Also preserve browser login");
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.windowId,old); assert.ok(f.abort.signal.aborted); assert.ok(f.c.paused);
});
test("user input racing with prepare is not discarded", async(t)=>{
  const f=setup(t); save(f); const append=f.pi.appendEntry;
  f.pi.appendEntry=(type,data)=>{append(type,data); if(type.includes("prepare")) f.addMessage("user","RACING INPUT");};
  await assert.rejects(f.c.roll(f.ctx),/바뀌/);
  assert.ok(f.build().messages.some(m=>messageText(m).includes("RACING INPUT")));
  assert.equal(f.c.window.number,0);
});
test("engine rejects stale apply without advancing window", async(t)=>{
  const f=setup(t); save(f); const old=f.c.window.windowId;
  f.ctx.applyCompaction=async()=>({applied:false,reason:"stale"});
  await assert.rejects(f.c.roll(f.ctx),/stale/);
  assert.equal(f.c.window.windowId,old); assert.ok(f.c.store.noteText(CHECKPOINT_NOTE));
  assert.ok(f.build().messages.some(m=>messageText(m).includes("Fix the cache")));
});
test("post-commit hook rejection does not cause duplicate reset", async(t)=>{
  const f=setup(t); save(f); const apply=f.ctx.applyCompaction;
  f.ctx.applyCompaction=async(...args)=>{await apply(...args);return {applied:false,reason:"post-hook"};};
  await assert.rejects(f.c.roll(f.ctx),/후처리/);
  assert.ok(f.c.fatal); assert.throws(()=>f.c.admit([]),/후처리/);
  await assert.rejects(f.c.roll(f.ctx),/후처리/);
  assert.equal(f.c.window.number,1); assert.equal(f.entries.filter(e=>e.type==="compaction").length,1);
});
test("cancellation between tool request and boundary preserves current window", async(t)=>{
  const f=setup(t); save(f); f.c.requestWindow(f.ctx);
  const cancel=new AbortController(); cancel.abort(); f.ctx.signal=cancel.signal;
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,0); assert.equal(f.c.pending,null);
});
test("cancelled write/transition never reports success", async(t)=>{
  const f=setup(t); const signal=AbortSignal.abort();
  assert.throws(()=>f.c.writeNote({path:"a",text:"b"},f.ctx,{signal}));
  save(f); f.ctx.signal=signal;
  await assert.rejects(f.c.roll(f.ctx)); assert.equal(f.c.window.number,0);
});
test("oversized live context stops explicitly, without deletion or summary", async(t)=>{
  const f=setup(t); const large="a".repeat(40000); f.addMessage("toolResult",large,{toolName:"read"});
  f.c.refresh(f.ctx); assert.doesNotThrow(()=>f.c.admit(f.build().messages));
  await f.c.turnEnd({},f.ctx); assert.equal(f.c.window.number,0);
  assert.equal(f.c.store.listItems({role:"tool"}).items[0].total_chars,large.length);
});
test("budget limit requests one checkpoint turn and rolls after the note is saved", async(t)=>{
  const f=setup(t); f.addMessage("toolResult","a".repeat(40000),{toolName:"read"});
  f.c.refresh(f.ctx); await f.c.turnEnd({},f.ctx);
  assert.equal(f.sent.length,1); assert.equal(f.c.paused,null);
  assert.doesNotThrow(()=>f.c.admit(f.build().messages));
  save(f); await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.c.pending,null);
});
test("manual new-context can recover after the budget gate stopped a user request", async(t)=>{
  const f=setup(t); f.addMessage("toolResult","a".repeat(40000),{toolName:"read"});
  f.c.refresh(f.ctx); assert.doesNotThrow(()=>f.c.admit(f.build().messages));
  assert.equal((await f.c.manual(f.ctx)).requested,true);
  assert.equal(f.sent.length,1);
  assert.doesNotThrow(()=>f.c.admit(f.build().messages));
});
test("near-limit request includes warning and stable, readable source IDs", (t)=>{
  const f=setup(t); f.addMessage("toolResult","a".repeat(19000),{toolName:"read",toolCallId:"r1"});
  const input=f.build().messages; const snapshot=JSON.stringify(input);
  const {messages}=f.c.prepareContext({messages:input},f.ctx);
  assert.equal(JSON.stringify(input),snapshot);
  assert.ok(messages.some(m=>messageText(m).includes("context_window_reminder")));
  assert.ok(messages.some(m=>messageText(m).includes(`[history: item_id=`)));
  assert.equal(messageText(messages[0]),f.c.bootstrap);
});
test("large notes enforce UTF-8 byte limit and append is exact", (t)=>{
  const f=setup(t);
  assert.throws(()=>save(f,"가".repeat(333334)),/1,000,000/);
  save(f,"A");
  const first=f.c.writeNote({path:CHECKPOINT_NOTE,text:"B"},f.ctx,{append:true,operationId:"append1"});
  const repeated=f.c.writeNote({path:CHECKPOINT_NOTE,text:"B"},f.ctx,{append:true,operationId:"append1"});
  assert.equal(f.c.store.noteText(CHECKPOINT_NOTE),"AB"); assert.equal(first.revision_id,repeated.revision_id);
});
test("failed journal flush refuses success and prevents a reset", async(t)=>{
  const f=setup(t); f.c.flushJournal=()=>{throw new Error("disk failure");};
  assert.throws(()=>save(f),/disk failure/);
  await assert.rejects(f.c.roll(f.ctx),/disk failure/); assert.equal(f.c.window.number,0);
});
test("resume recovers window and checkpoint from persisted journal", async(t)=>{
  const f=setup(t); save(f); await f.c.roll(f.ctx); const id=f.c.window.windowId; f.c.close();
  const next=new ContextNotesController(f.pi,f.ctx,{requireEngine:false});
  try { assert.equal(next.window.windowId,id); assert.ok(next.store.noteText(CHECKPOINT_NOTE)); }
  finally { next.close(); }
});
test("manual command uses the same model via a queued checkpoint request", async(t)=>{
  const f=setup(t); const outcome=await f.c.manual(f.ctx);
  assert.equal(outcome.requested,true); assert.equal(f.sent.length,1);
  assert.equal(f.sent[0][1].triggerTurn,true); assert.equal(f.sent[0][1].deliverAs,"steer");
  assert.equal(f.c.window.number,0);
});
test("manual checkpoint turn rolls after saving a note even below the budget", async(t)=>{
  const f=setup(t); await f.c.manual(f.ctx); save(f); await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.c.checkpointRequested,false);
});
test("an incomplete checkpoint gets one repair turn before stopping", async(t)=>{
  const f=setup(t); await f.c.manual(f.ctx);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  f.addMessage("assistant","continued without checkpoint");
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.abort.signal.aborted,false);
  assert.equal(f.c.checkpointRequested,true); assert.equal(f.sent.length,2);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  f.addMessage("assistant","still no checkpoint");
  await f.c.turnEnd({},f.ctx);
  assert.match(f.c.paused,new RegExp(`최신 ${CHECKPOINT_NOTE}가 완성되지 않았`));
  assert.equal(f.abort.signal.aborted,true); assert.equal(f.sent.length,2);
  assert.equal(f.c.checkpointRequested,false); assert.equal(f.c.window.number,0);
});
test("a queued checkpoint is not retried before its own delivery", async(t)=>{
  const f=setup(t); await f.c.manual(f.ctx);
  f.append({type:"custom_message",customType:"unrelated-notification",content:"Keep working"});
  f.addMessage("assistant","has not received the checkpoint yet");
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.sent.length,1);
  assert.equal(f.c.checkpointRetried,false);
  assert.equal(f.abort.signal.aborted,false);
});
test("checkpoint turn never consumes the provider safety reserve", async(t)=>{
  const f=setup(t); f.addMessage("toolResult","a".repeat(120000),{toolName:"read"});
  f.c.refresh(f.ctx);
  // No checkpoint turn fits and no note covers the request: the cut carries the request.
  await f.c.manual(f.ctx);
  assert.equal(f.sent.length,0); assert.equal(f.c.checkpointRequested,false);
  assert.equal(f.c.window.number,1);
  assert.match(decodeBootstrap(f.c.bootstrap).hint,/Fix the cache\. Preserve the public API\./);
});
test("reasoning payloads do not inflate the experiment budget", (t)=>{
  const f=setup(t);
  f.addMessage("assistant",[{type:"reasoning",encrypted:"x".repeat(80000)}]);
  f.c.refresh(f.ctx);
  assert.doesNotThrow(()=>f.c.admit(f.build().messages));
});
test("engine sample wins over a larger byte estimate for the experiment gate", (t)=>{
  const f=setup(t); f.addMessage("toolResult","a".repeat(40000),{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:1000});
  f.c.refresh(f.ctx);
  assert.doesNotThrow(()=>f.c.admit(f.build().messages));
  assert.equal(f.c.usage().tokens,1000);
});
test("physical safety line follows the engine meter, not a larger payload estimate", (t)=>{
  const f=setup(t); f.addMessage("toolResult","a".repeat(90000),{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:8000});
  f.c.refresh(f.ctx);
  assert.doesNotThrow(()=>f.c.admit(f.build().messages));
});
test("admit over the experiment budget starts a checkpoint turn instead of dead-ending", async(t)=>{
  const f=setup(t); f.addMessage("toolResult","a".repeat(40000),{toolName:"read"});
  f.c.refresh(f.ctx);
  assert.doesNotThrow(()=>f.c.admit(f.build().messages));
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.checkpointRequested,true); assert.equal(f.sent.length,1);
  assert.doesNotThrow(()=>f.c.admit(f.build().messages));
});
test("95 percent hard line asks for a checkpoint turn before it would cut with a stale note", async(t)=>{
  const f=setup(t); save(f);
  f.addMessage("toolResult","more work after the note",{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:31000}); // past 95% (30,400) of the 32K window, below the physical limit
  f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,0); assert.equal(f.c.checkpointRequested,true); assert.equal(f.sent.length,1);
  // The rollover-only turn is ignored twice: only then the harness cuts with the stale note.
  f.append({type:"custom_message",...f.sent.at(-1)[0]}); f.addMessage("assistant","kept working");
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,0); assert.equal(f.sent.length,2);
  f.append({type:"custom_message",...f.sent.at(-1)[0]}); f.addMessage("assistant","still working");
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1);
  assert.equal(f.c.store.diagnostics().filter(e=>e.event==="hard_rollover_stale_note").length,1);
});
test("a fresh note past the 90% target rolls at the turn boundary without another turn", async(t)=>{
  const f=setup(t);
  f.addMessage("toolResult","a".repeat(40000),{toolName:"read"});
  save(f); f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.sent.length,0);
});
// 2026-10-12, Astra: the checkpoint turn saved its notes, then searched for new_context (it
// starts inactive). That search counted as new work, the repair turn no longer fit, and the
// session stopped with "체크포인트 턴을 안전하게 실행할 여유도 남지 않았어요".
test("a checkpoint turn that searches for new_context after saving still rolls", async(t)=>{
  const f=setup(t);
  f.ctx.getContextUsage=()=>({tokens:31000}); // past the 95% hard line of the 32K window
  f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.checkpointRequested,true); assert.equal(f.sent.length,1);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  save(f);
  f.addMessage("assistant",[{type:"toolCall",id:"search1",name:"tool_search",arguments:{query:"new_context"}}]);
  f.addMessage("toolResult","Activated: new_context",{toolName:"tool_search",toolCallId:"search1"});
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.sent.length,1);
});
test("past the physical window a stale note cuts instead of dead-ending, since no repair turn fits", async(t)=>{
  const f=setup(t);
  f.ctx.getContextUsage=()=>({tokens:31000});
  f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  save(f);
  f.addMessage("toolResult","more work after the note",{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:32500}); // over the whole window: a repair turn cannot run
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.abort.signal.aborted,false); assert.equal(f.c.paused,null);
  assert.equal(f.c.store.diagnostics().filter(e=>e.event==="hard_rollover_stale_note").length,1);
});
// 2026-10-12 14:45, Astra at 255k of a 272k window (past 90%, under 95%): the note was saved
// in an eval that also read a file, so it read as stale; the repair turns failed and the run
// was aborted instead of handing the window over.
test("past the target line a failed repair turn cuts with the latest note instead of aborting", async(t)=>{
  const f=setup(t);
  f.ctx.getContextUsage=()=>({tokens:29500}); // past 90% (28,800), under 95% (30,400) of 32K
  f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  save(f); f.addMessage("toolResult","read during the save",{toolName:"read"});
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,0); assert.equal(f.sent.length,2);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  f.addMessage("toolResult","read again",{toolName:"read"});
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.abort.signal.aborted,false);
});
test("past the target line /new-context opens the next window from a stale note", async(t)=>{
  const f=setup(t);
  save(f); f.addMessage("toolResult","read during the save",{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:29500});
  f.c.refresh(f.ctx);
  await f.c.manual(f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.sent.length,0);
});
test("a new request that overflows the window before any note covers it still reaches a new window", async(t)=>{
  const f=setup(t);
  save(f);
  f.addMessage("user","Now rewrite question two around the payment work.");
  f.addMessage("toolResult","x",{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:32500}); // over the whole 32K window
  f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.sent.length,0); assert.equal(f.abort.signal.aborted,false);
  const hint=decodeBootstrap(f.c.bootstrap).hint;
  assert.match(hint,/Now rewrite question two around the payment work\./);
  assert.match(hint,/session_read \{sessionId:"current", entryId:/);
  assert.ok(hint.includes(`"${CHECKPOINT_NOTE}"`),"the earlier note is still listed");
});
test("past the target line a repair turn that writes no note at all still cuts", async(t)=>{
  const f=setup(t);
  f.ctx.getContextUsage=()=>({tokens:29500});
  f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  for (let i=0;i<2;i+=1) {
    f.append({type:"custom_message",...f.sent.at(-1)[0]});
    f.addMessage("assistant","kept working without a note");
    await f.c.turnEnd({},f.ctx);
  }
  assert.equal(f.c.window.number,1); assert.equal(f.abort.signal.aborted,false);
  assert.match(decodeBootstrap(f.c.bootstrap).hint,/Fix the cache/);
});
test("a long request is cut to fit the window opening", async(t)=>{
  const f=setup(t);
  f.addMessage("user","가".repeat(3000));
  f.ctx.getContextUsage=()=>({tokens:32500});
  f.c.refresh(f.ctx);
  await f.c.manual(f.ctx);
  const hint=decodeBootstrap(f.c.bootstrap).hint;
  assert.ok(Buffer.byteLength(hint)<=4000); assert.match(hint,/가…/);
});
// The provider gate refuses a request that no longer fits. It used to abort the run, and
// turn_end skips an aborted run, so the session sat there until someone typed /new-context.
test("a request refused over the window ends the run as an error, cuts and carries on by itself", async(t)=>{
  const f=setup(t);
  save(f);
  f.addMessage("user","Now rewrite question two around the payment work.");
  f.addMessage("toolResult","a huge read",{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:32500});
  f.c.refresh(f.ctx);
  // What the provider gate does (registerSessionGate in the controller).
  try { f.c.admit(f.build().messages); assert.fail("must refuse"); } catch (error) { f.c.fail(error); }
  assert.equal(f.abort.signal.aborted,false,"the run ends as an error, not an abort");
  await f.c.turnEnd({message:{stopReason:"error"}},f.ctx);
  assert.equal(f.c.window.number,1);
  assert.match(decodeBootstrap(f.c.bootstrap).hint,/Now rewrite question two/);
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0][0].customType,"rubato-context-continue");
  assert.equal(f.sent[0][1].triggerTurn,true);
});
test("a pending checkpoint turn that no longer fits is cut and carried on the same way", async(t)=>{
  const f=setup(t);
  f.ctx.getContextUsage=()=>({tokens:31000});
  f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.checkpointRequested,true);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  f.addMessage("toolResult","a huge read",{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:32500}); f.c.refresh(f.ctx);
  await f.c.turnEnd({message:{stopReason:"error"}},f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.c.checkpointRequested,false);
  assert.equal(f.sent.at(-1)[0].customType,"rubato-context-continue");
});
test("a session already stopped over the window reopens from its notes with /new-context", async(t)=>{
  const f=setup(t);
  save(f);
  f.addMessage("assistant",[{type:"toolCall",id:"search1",name:"tool_search",arguments:{query:"new_context"}}]);
  f.addMessage("toolResult","Activated: new_context",{toolName:"tool_search",toolCallId:"search1"});
  // The stopped request left an empty aborted turn behind; it did no work.
  f.addMessage("assistant",[],{stopReason:"aborted",errorMessage:"체크포인트 턴을 안전하게 실행할 여유도 남지 않았어요."});
  f.ctx.getContextUsage=()=>({tokens:32500});
  f.c.refresh(f.ctx);
  assert.throws(()=>f.c.admit(f.build().messages),/새 창으로 넘어간/);
  await f.c.manual(f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.sent.length,0);
});
test("over the window, /new-context opens the next window even from a note that work came after", async(t)=>{
  const f=setup(t);
  save(f);
  f.addMessage("toolResult","more work after the note",{toolName:"read"});
  f.ctx.getContextUsage=()=>({tokens:32500});
  f.c.refresh(f.ctx);
  await f.c.manual(f.ctx);
  assert.equal(f.c.window.number,1); assert.equal(f.sent.length,0);
  assert.equal(f.c.store.diagnostics().filter(e=>e.event==="hard_rollover_stale_note").length,1);
});
test("turn end remains idle while no model context window is available", async(t)=>{
  const f=setup(t); f.ctx.model={}; f.c.refresh(f.ctx);
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.paused,null); assert.equal(f.sent.length,0);
});
test("manual checkpoint carries trigger reason and avoids duplicate requests while in flight", async(t)=>{
  const f=setup(t);
  const first=await f.c.manual(f.ctx,{reason:"pre-expiry"});
  assert.equal(first.requested,true);
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0][0].details.reason,"pre-expiry");
  assert.match(f.sent[0][0].content,/캐시가 곧 만료/);
  const second=await f.c.manual(f.ctx,{reason:"pre-expiry"});
  assert.deepEqual(second,{requested:true,repeated:true});
  assert.equal(f.sent.length,1);
});
test("saveCheckpoint saves now.md without rolling, accepts closing text reply as fresh, and rollOnReturn rolls zero-cost", async(t)=>{
  const f=setup(t);
  const savedReq=await f.c.saveCheckpoint(f.ctx,{reason:"pre-expiry-save"});
  assert.equal(savedReq.requested,true);
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0][0].details.saveOnly,true);
  assert.match(f.sent[0][0].content,/new_context는 호출하지 마세요/);
  assert.match(f.sent[0][0].content,/파일명이나 내부 용어/);
  assert.doesNotMatch(f.sent[0][0].content,/reply로 보내지 말고/);
  f.append({type:"custom_message",...f.sent[0][0]});
  save(f);
  await f.c.turnEnd({message:{stopReason:"toolUse"}},f.ctx);
  assert.equal(f.c.requestWindow(f.ctx).scheduled,false,"the model cannot cut during a save-only turn");
  // Closing text-only assistant acknowledgement of a saveOnly turn must keep now.md fresh.
  f.addMessage("assistant","Saved now.md.");
  f.ctx.getContextUsage=()=>({tokens:11000});
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.c.window.number,0,"saveCheckpoint must not roll the window on turnEnd");
  assert.equal(f.c.checkpointRequested,false);
  assert.equal(f.c.checkpointSaveOnly,false);

  // Subsequent saveCheckpoint sees alreadyFresh and does not call the model.
  const noop=await f.c.saveCheckpoint(f.ctx,{reason:"pre-expiry-save"});
  assert.deepEqual(noop,{requested:false,alreadyFresh:true});
  assert.equal(f.sent.length,1);

  // Zero-cost rollOnReturn commits the rollover with no additional model request.
  const rolled=await f.c.rollOnReturn(f.ctx);
  assert.equal(rolled.applied,true);
  assert.equal(f.c.window.number,1);
  assert.equal(f.sent.length,1);
});
test("companion saveCheckpoint asks for a silent internal save without reply", async(t)=>{
  const f=setup(t,{env:{RUBATO_PI_ROLE:"companion"}});
  const savedReq=await f.c.saveCheckpoint(f.ctx,{reason:"pre-expiry-save"});
  assert.equal(savedReq.requested,true);
  assert.match(f.sent[0][0].content,/사용자에게 reply로 보내지 말고/);
  assert.doesNotMatch(f.sent[0][0].content,/편하게 이어서 말해도 된다고/);
});
test("a failed save-only request neither triggers hard rescue nor leaves a pending checkpoint",async(t)=>{
  const f=setup(t);
  await f.c.saveCheckpoint(f.ctx);
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  f.ctx.getContextUsage=()=>({tokens:13000});
  await f.c.turnEnd({message:{stopReason:"error"}},f.ctx);
  assert.equal(f.c.window.number,0);
  assert.equal(f.c.checkpointRequested,false);
  assert.equal(f.sent.length,1);
});
test("saveCheckpoint failure skips retries, leaves the window intact without aborting, and rollOnReturn skips stale notes without model calls", async(t)=>{
  const f=setup(t);
  await f.c.saveCheckpoint(f.ctx,{reason:"pre-expiry-save"});
  f.append({type:"custom_message",...f.sent.at(-1)[0]});
  f.addMessage("assistant","forgot to write note");
  await f.c.turnEnd({},f.ctx);
  assert.equal(f.sent.length,1,"an abandoned session gets one save-only turn at most");
  assert.equal(f.abort.signal.aborted,false,"does not abort session on saveOnly failure");
  assert.equal(f.c.window.number,0);
  assert.equal(f.c.checkpointRequested,false);

  const skipped=await f.c.rollOnReturn(f.ctx);
  assert.deepEqual(skipped,{applied:false,reason:"missing-note"});
  assert.equal(f.sent.length,1,"rollOnReturn never triggers a model call");
});
test("SDK-owned remote conversation is refused for a notes experiment", (t)=>{
  const f=setup(t); f.ctx.model={...f.ctx.model,provider:"claude-sdk-oauth"}; f.c.refresh(f.ctx);
  assert.throws(()=>f.c.admit(),/외부 실행기/);
});

test("engine mirror trimming cannot hide prior original history or rewrite IDs",async(t)=>{
  const f=setup(t);save(f);const old=f.c.window.windowId;
  const user=f.entries.find(e=>e.type==="message");
  const originalApply=f.ctx.applyCompaction;
  f.ctx.applyCompaction=async(...args)=>{
    const result=await originalApply(...args);
    // Simulate the documented Senpi mirror optimization: getBranch returns a
    // rewired subset, while getEntries retains the original persisted graph.
    f.manager.getBranch=()=>f.branch().filter(e=>e.type!=="message").map((e,i,a)=>({...e,parentId:i?a[i-1].id:null}));
    return result;
  };
  await f.c.roll(f.ctx);
  assert.equal(f.c.store.readItem({window_id:old,item_id:user.id}).content,"Fix the cache. Preserve the public API.");
  assert.equal(f.c.lastUser,user.id);
  assert.equal(f.c.window.number,1);
});
test("a full disk stops turns only until space is back", (t)=>{
  const f=setup(t); const db=f.c.store.db;
  db.exec(`PRAGMA max_page_count=${db.prepare("PRAGMA page_count").get().page_count}`);
  const big=f.addMessage("user","x".repeat(200_000));
  assert.throws(()=>f.c.refresh(f.ctx),/database or disk is full/);
  assert.equal(f.c.fatal,null);
  assert.throws(()=>f.c.admit([]),/database or disk is full/);
  db.exec("PRAGMA max_page_count=1073741823");
  f.c.admit([]);
  assert.equal(f.c.storageFailure,null);
  assert.ok(f.c.store.listItems({ role:"user" }).items.some((item)=>item.item_id===big.id));
});

for (const errcode of [10, 778, 13]) {
  test(`SQLite storage error ${errcode} refuses requests until a successful resync, without poisoning the session`, (t)=>{
    const f=setup(t); const sync=f.c.store.sync.bind(f.c.store);
    const error=Object.assign(new Error("disk I/O error"), {code:"ERR_SQLITE_ERROR",errcode});
    f.c.store.sync=()=>{throw error;};
    const request=f.addMessage("user","Keep this request after storage recovers.");
    assert.throws(()=>f.c.refresh(f.ctx),e=>e===error);
    f.c.fail(error,true); // turn_end's fatal report must not reclassify the same outage.
    assert.equal(f.c.fatal,null);
    assert.throws(()=>f.c.admit([]),e=>e===error);
    f.c.store.sync=sync;
    assert.doesNotThrow(()=>f.c.admit([]));
    assert.equal(f.c.storageFailure,null);
    assert.ok(f.c.store.listItems({role:"user"}).items.some(item=>item.item_id===request.id));
  });
}

test("SQLite corruption still permanently refuses provider admission", (t)=>{
  const f=setup(t);
  const error=Object.assign(new Error("database disk image is malformed"), {code:"ERR_SQLITE_ERROR",errcode:11});
  f.c.latch(error);
  assert.throws(()=>f.c.admit([]),/malformed/);
  assert.equal(f.c.storageFailure,null);
});

test("low disk space refuses admission clearly and recovers without dropping the pending input", (t)=>{
  const f=setup(t);
  let bavail=128;
  f.c.checkStorage=file=>assertStorageAvailable(file,()=>({bavail,bsize:1024*1024}));
  const request=f.addMessage("user","Preserve me while disk space is low.");
  assert.throws(()=>f.c.admit([]),e=>e.code==="ENOSPC" && /128MB/.test(e.message));
  assert.equal(f.c.fatal,null);
  bavail=256;
  assert.doesNotThrow(()=>f.c.admit([]));
  assert.equal(f.c.storageFailure,null);
  assert.ok(f.c.store.listItems({role:"user"}).items.some(item=>item.item_id===request.id));
});

test("incremental refresh matches a full rebuild as a branch grows", (t)=>{
  const f=setup(t);
  const u1=f.addMessage("user","First turn");
  const a1=f.addMessage("assistant","First reply");
  f.c.refresh(f.ctx,true);
  const refsBefore=f.c.references;

  const u2=f.addMessage("user","Second turn");
  const a2=f.addMessage("assistant","Second reply");
  f.c.refresh(f.ctx);

  assert.equal(f.c.references,refsBefore,"reuses existing reference map on append-only growth");
  assert.equal(f.c.lastUser,u2.id);
  assert.ok(f.c.referenceById.has(u1.id));
  assert.ok(f.c.referenceById.has(a1.id));
  assert.ok(f.c.referenceById.has(u2.id));
  assert.ok(f.c.referenceById.has(a2.id));

  const incrementalKeys=[...f.c.referenceById.keys()];
  const incrementalLastUser=f.c.lastUser;
  f.c.refresh(f.ctx,true);
  assert.deepEqual([...f.c.referenceById.keys()],incrementalKeys);
  assert.equal(f.c.lastUser,incrementalLastUser);
});

test("new-window bootstrap hint directs reading handoff.md without mandatory user.md and GUIDANCE keeps restoration rule", async (t)=>{
  const f=setup(t);
  const oldWindowId=f.c.window.windowId;
  save(f,"# State\n- Ref: window "+oldWindowId);
  f.c.requestWindow(f.ctx);
  await f.c.turnEnd({},f.ctx);

  assert.equal(f.c.window.number,1);
  const compaction=f.entries.findLast(e=>e.type==="compaction");
  const bootstrap=decodeBootstrap(compaction.summary);
  assert.equal(bootstrap.previousWindowId,oldWindowId);
  assert.match(bootstrap.hint,new RegExp(oldWindowId));
  assert.match(bootstrap.hint,/"handoff\.md"/);
  assert.doesNotMatch(bootstrap.hint,/"user\.md"/);
  assert.match(bootstrap.hint,/notes_read_file/);
  assert.match(bootstrap.hint,/session_search/);
  assert.match(bootstrap.hint,/session_read/);
  assert.doesNotMatch(bootstrap.hint,/history_/);
  assert.doesNotMatch(GUIDANCE,/history_/);
  assert.doesNotMatch(GUIDANCE,/when needed/i);
  assert.match(GUIDANCE,/Do not read "user\.md" automatically/);
  assert.match(GUIDANCE,/3–4 lines and confirm before editing/);
  assert.match(GUIDANCE,/2–3 line\nrestoration note and continue without stalling/);
});

test("transition_cancelled is recorded only when a pending transition was actually cancelled", async (t)=>{
  const f=setup(t);
  await f.c.turnEnd({message:{stopReason:"error"}},f.ctx);
  let cancels=f.c.store.diagnostics().filter(e=>e.event==="transition_cancelled").length;
  assert.equal(cancels,0);

  save(f,"# Ready to roll");
  f.c.requestWindow(f.ctx);
  await f.c.turnEnd({message:{stopReason:"aborted"}},f.ctx);
  cancels=f.c.store.diagnostics().filter(e=>e.event==="transition_cancelled").length;
  assert.equal(cancels,1);
});

test("a new session checks free space before its journal directory exists", () => {
  const dirs = [];
  assertStorageAvailable("sessions/new/log.jsonl", dir => {
    dirs.push(dir);
    if (dir !== "sessions") throw Object.assign(new Error(), { code: "ENOENT" });
    return { bavail: 512, bsize: 1024 * 1024 };
  });
  assert.equal(dirs.length, 2);
  assert.throws(() => assertStorageAvailable("sessions/new/log.jsonl", () => {
    throw Object.assign(new Error(), { code: "EACCES" });
  }), { code: "EACCES" });
});

test("ACP multi-round turn commits proactive new_context on first try and continues in fresh window for ordinary threads", async (t) => {
  const f = setup(t);
  f.ctx.model = { provider: "agy", api: "rubato-ordinary-acp", id: "main/gemini-4-neon", contextWindow: 512000 };
  let rolloverNotified = 0;
  f.ctx.sessionManager[IN_FLIGHT_CONTEXT_USAGE] = () => ({
    liveUsed: 385000,
    deltaTokens: 0,
    deltaBytes: 0,
    completedToolIds: ["agy-read-1", "agy-bash-1"],
  });
  f.ctx.sessionManager[ON_WINDOW_ROLLOVER_SCHEDULED] = () => { rolloverNotified += 1; };

  // Model finished read+bash earlier in the ACP turn, then wrote now.md and called new_context.
  f.c.writeNote({ path: CHECKPOINT_NOTE, text: "Design done; start full rewrite in fresh window." }, f.ctx, { operationId: "agy-note-1" });
  const scheduled = f.c.requestWindow(f.ctx);
  assert.equal(scheduled.scheduled, true);
  assert.equal(rolloverNotified, 1);

  // ACP appends one combined assistant message + toolResults at turn end, after NOTE_ENTRY.
  f.addMessage("assistant", [
    { type: "toolCall", id: "agy-read-1", name: "read", arguments: { path: "a.md" } },
    { type: "toolCall", id: "agy-bash-1", name: "bash", arguments: { command: "git status" } },
    { type: "toolCall", id: "agy-note-1", name: "notes_write_file", arguments: { path: CHECKPOINT_NOTE, text: "..." } },
    { type: "toolCall", id: "agy-roll-1", name: "new_context", arguments: {} },
  ], { api: "rubato-ordinary-acp", stopReason: "stop" });
  f.addMessage("toolResult", "a.md body", { toolName: "read", toolCallId: "agy-read-1" });
  f.addMessage("toolResult", "clean", { toolName: "bash", toolCallId: "agy-bash-1" });
  f.addMessage("toolResult", "saved", { toolName: "notes_write_file", toolCallId: "agy-note-1" });
  f.addMessage("toolResult", JSON.stringify(scheduled), { toolName: "new_context", toolCallId: "agy-roll-1" });

  await f.c.turnEnd({ message: { stopReason: "stop" } }, f.ctx);

  assert.equal(f.c.window.number, 1, "prior completed ACP tools must not mark now.md stale");
  assert.equal(f.c.checkpointRequested, false);
  assert.equal(f.sent.length, 1, "ordinary ACP thread schedules continuation turn in the fresh window");
  assert.equal(f.sent[0][0].customType, "rubato-context-continue");
  assert.match(f.sent[0][0].content, /handoff\.md/);
  assert.doesNotMatch(f.sent[0][0].content, /user\.md/);
  assert.deepEqual(f.sent[0][1], { triggerTurn: true, deliverAs: "steer" });
});

test("ACP turn still rejects rollover when a non-management tool ran after or concurrently with now.md", async (t) => {
  const f = setup(t);
  f.ctx.model = { provider: "agy", api: "rubato-ordinary-acp", id: "main/gemini-4-neon", contextWindow: 512000 };
  f.ctx.sessionManager[IN_FLIGHT_CONTEXT_USAGE] = () => ({
    liveUsed: 385000,
    deltaTokens: 0,
    deltaBytes: 0,
    completedToolIds: ["agy-read-1"],
  });

  f.c.writeNote({ path: CHECKPOINT_NOTE, text: "Checkpoint before extra bash." }, f.ctx, { operationId: "agy-note-1" });
  f.c.requestWindow(f.ctx);

  f.addMessage("assistant", [
    { type: "toolCall", id: "agy-read-1", name: "read", arguments: {} },
    { type: "toolCall", id: "agy-note-1", name: "notes_write_file", arguments: {} },
    { type: "toolCall", id: "agy-roll-1", name: "new_context", arguments: {} },
    { type: "toolCall", id: "agy-bash-late", name: "bash", arguments: {} },
  ], { api: "rubato-ordinary-acp", stopReason: "stop" });
  f.addMessage("toolResult", "ok", { toolName: "read", toolCallId: "agy-read-1" });
  f.addMessage("toolResult", "saved", { toolName: "notes_write_file", toolCallId: "agy-note-1" });
  f.addMessage("toolResult", "scheduled", { toolName: "new_context", toolCallId: "agy-roll-1" });
  f.addMessage("toolResult", "mutated files", { toolName: "bash", toolCallId: "agy-bash-late" });

  await f.c.turnEnd({ message: { stopReason: "stop" } }, f.ctx);

  assert.equal(f.c.window.number, 0, "work not completed before now.md must block the cut");
  assert.equal(f.c.checkpointRequested, true);
});

test("ACP companion and explicit checkpoint turns do not emit extra rubato-context-continue steers", async (t) => {
  // Companion: control-tower owns the wake on the new-window boundary.
  const comp = setup(t, { env: { RUBATO_PI_ROLE: "companion" } });
  comp.ctx.model = { provider: "agy", api: "rubato-companion-acp", id: "main/gemini-4-neon", contextWindow: 512000 };
  comp.ctx.sessionManager[IN_FLIGHT_CONTEXT_USAGE] = () => ({ completedToolIds: ["agy-read-1"] });
  comp.c.writeNote({ path: CHECKPOINT_NOTE, text: "Going to sleep." }, comp.ctx, { operationId: "agy-note-1" });
  comp.c.requestWindow(comp.ctx);
  comp.addMessage("assistant", [
    { type: "toolCall", id: "agy-read-1", name: "read", arguments: {} },
    { type: "toolCall", id: "agy-note-1", name: "notes_write_file", arguments: {} },
    { type: "toolCall", id: "agy-roll-1", name: "new_context", arguments: {} },
  ], { api: "rubato-companion-acp", stopReason: "stop" });
  comp.addMessage("toolResult", "ok", { toolName: "read", toolCallId: "agy-read-1" });
  comp.addMessage("toolResult", "saved", { toolName: "notes_write_file", toolCallId: "agy-note-1" });
  comp.addMessage("toolResult", "scheduled", { toolName: "new_context", toolCallId: "agy-roll-1" });
  await comp.c.turnEnd({ message: { stopReason: "stop" } }, comp.ctx);
  assert.equal(comp.c.window.number, 1);
  assert.equal(comp.sent.length, 0, "companion rollover lets control-tower wake the new window");

  // Ordinary ACP manual /new-context checkpoint turn: no unsolicited continuation steer.
  const manual = setup(t);
  manual.ctx.model = { provider: "agy", api: "rubato-ordinary-acp", id: "main/gemini-4-neon", contextWindow: 512000 };
  await manual.c.manual(manual.ctx);
  assert.equal(manual.sent.length, 1);
  manual.append({ type: "custom_message", ...manual.sent[0][0] });
  manual.c.writeNote({ path: CHECKPOINT_NOTE, text: "Manual checkpoint." }, manual.ctx, { operationId: "m-note" });
  manual.c.requestWindow(manual.ctx);
  manual.addMessage("assistant", [
    { type: "toolCall", id: "m-note", name: "notes_write_file", arguments: {} },
    { type: "toolCall", id: "m-roll", name: "new_context", arguments: {} },
  ], { api: "rubato-ordinary-acp", stopReason: "stop" });
  manual.addMessage("toolResult", "saved", { toolName: "notes_write_file", toolCallId: "m-note" });
  manual.addMessage("toolResult", "scheduled", { toolName: "new_context", toolCallId: "m-roll" });
  await manual.c.turnEnd({ message: { stopReason: "stop" } }, manual.ctx);
  assert.equal(manual.c.window.number, 1);
  assert.equal(manual.sent.length, 1, "manual checkpoint turn does not trigger extra continuation");

  // Native Pi toolUse turn: engine loop already continues after rollover.
  const native = setup(t);
  native.ctx.model = { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-6-astra", contextWindow: 272000 };
  save(native, "Native rollover state.");
  native.c.requestWindow(native.ctx);
  await native.c.turnEnd({ message: { stopReason: "toolUse" } }, native.ctx);
  assert.equal(native.c.window.number, 1);
  assert.equal(native.sent.length, 0, "native Pi relies on toolUse loop continuation");
});

test("new_context tool contract stays concise and states handoff compilation and continuation", () => {
  const stubType = {
    Optional: (x) => x,
    String: () => ({}),
    Integer: () => ({}),
    Boolean: () => ({}),
    Union: () => ({}),
    Literal: () => ({}),
    Object: () => ({}),
  };
  const tools = createContextNotesTools(() => { throw new Error("unused"); }, stubType, () => true);
  const tool = tools.find((item) => item.name === "new_context");
  assert.ok(tool);
  assert.ok(tool.description.length <= 280, `tool description should stay concise (${tool.description.length} chars)`);
  assert.match(tool.description, /handoff\.md/);
  assert.match(tool.description, /compiles handoff\.md/i);
  assert.match(tool.description, /fallback/i);
  assert.doesNotMatch(tool.description, /non-management/i);
  assert.match(tool.description, /commits and continues/i);
});
