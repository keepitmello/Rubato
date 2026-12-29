import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { serveProfile } from '../../pi-server/src/profile-server.mjs';
import { RpcWorker } from '../../pi-server/src/rpc-worker.mjs';
import { SessionClient } from '../../pi-server/src/client.mjs';
import { createCompanionAgyProvider, HYDROGEN } from '../../pi-server/src/companion-agy.mjs';
import { findFfmpegPair } from '../../pi-runtime/features/media-tools/src/read-media/ffmpeg.mjs';
import { RubatoPiBridge, THREAD_REQUEST_PASSES } from '../src/bridge.mjs';
import { RubatoRpcConnection } from '../src/rpc-connection.mjs';
import { compactOutlineEntry, outlineEntry } from '../../pi-server/src/session-worker.mjs';
import { CATALOGUE_REUSE_MS, catalogueConfigStamp, companionCut, companionEntry, handleAutoCompactRequest, handleCacheWarmingRequest, rewindPlan, stepRewindPlan, textGenerationCandidates, userStartedSession } from '../src/bridge.mjs';
import { errorDetail, EventProjection, sessionMessageId, windowFromModels } from '../src/events.mjs';
import { TURN_RETRY_SUPPRESSION_PREFIX } from '../../pi-runtime/features/providers/auth-pool/classify.mjs';
import { AGY_CONTEXT_WINDOW, GROK_HARD_TOKENS } from '../../rubato-pi/src/context-budget.mjs';
import {t3Modules} from './t3-source.mjs';
import { CODEX_ULTRAFAST_MODEL_IDS } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { SCHEDULED_AGY_CLAUDE_EFFORTS, SCHEDULED_AGY_EFFORTS, scheduledAgy } from '../../pi-server/src/scheduled-agy.mjs';
import { SESSION_MESSAGE_TYPE } from '../../pi-runtime/features/session-link/message.mjs';
const fixture = fileURLToPath(new URL('../../pi-server/test/fixtures/rpc.mjs', import.meta.url));
const until = async (predicate) => { for (let i=0;i<500;i++) { if (await predicate()) return; await delay(10); } throw new Error('Condition did not settle'); };
// On T3's V2 orchestrator these records feed only the session-state fold (session-state.mjs);
// T3 itself reads the Pi stream through upstream's adapter, so no T3 schema decodes them.
const decodeEvent = (value) => value;
async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-t3-'));
  const service = await serveProfile({ agentDir: root, idleMs: 60, workerFactory: (metadata) => new RpcWorker(metadata, { cliPath: fixture }) });
  const events = [];
  const bridge = new RubatoPiBridge({ descriptorPath: service.descriptorPath, instanceId: 'rubato-test',
    // 이 파일의 시험은 전송·부착 의미를 본다. 시험 세션은 임시 폴더에서 도니
    // 기본 정책이면 목록에서 빠진다. 정책 자체는 아래 별도 시험에서 본다.
    shows: () => true, emit: (event) => events.push(decodeEvent(event)) });
  const external = await new SessionClient(service.descriptor).connect();
  t.after(async () => { await bridge.close(); await external.close(); await service.close(); await rm(root, { force:true, recursive:true }); });
  return { root, service, events, bridge, external };
}
test('a delegated native or AGY lead crosses the engine socket with one settle after its worker wakes', async (t) => {
  const { root, bridge, service, external } = await setup(t);
  bridge.isPeerDelegation = async () => true;
  for (const [provider, modelId] of [['fixture', 'local'], ['agy', 'sub/gemini-4-neon']]) {
    const { sessionId } = await external.create({ cwd: root, title: `Peer ${provider}` });
    const records = [];
    const connection = await bridge.openRpc({ threadId: `peer-${provider}`, cwd: root, onRecord: record => records.push(record) });
    try {
      await connection.request({ type: 'switch_session', sessionPath: sessionId });
      await connection.request({ type: 'set_model', provider, modelId });
      const worker = service.host.getSessionWorker(sessionId);
      const pending = data => worker.request({ type: 'extension_request', name: 'fixture.pending-work', data });
      await pending(1);
      await connection.request({ type: 'prompt', message: 'reply:intermediate' });
      await until(() => records.some(record => record.type === 'agent_settled' || record.type === 'tool_execution_start'));
      assert.equal(records.some(record => record.type === 'agent_settled'), false);
      await pending(0);
      await worker.request({ type: 'prompt', message: 'reply:final' });
      await until(() => records.some(record => record.type === 'agent_settled'));
      assert.deepEqual(records.flatMap(record => record.type === 'message_end' ? [record.message.content[0].text]
        : record.type === 'agent_settled' ? ['settled'] : []), ['answer to intermediate', 'answer to final', 'settled']);
    } finally { await connection.close(); }
  }
});

test('T3 discovers stored/live sessions and attaches without a duplicate worker; stopping T3 only detaches', async (t) => {
  const { root, service, events, bridge, external } = await setup(t);
  const created = await external.create({ cwd: root, title: 'Existing' });
  assert.equal((await bridge.inventory()).length, 1);
  assert.equal(service.host.metrics.runtimeStarts, 0);
  await external.attach(created.sessionId);
  await external.command({ type:'prompt', message:'background' });
  const before = await external.snapshot();
  const input = { threadId:'t3-thread', runtimeMode:'full-access', cwd:root, resumeCursor:bridge.cursor(created.sessionId) };
  const [one, two] = await Promise.all([bridge.startSession(input), bridge.startSession(input)]);
  assert.deepEqual(one, two);
  assert.equal(service.host.metrics.runtimeStarts, 1);
  assert.equal(bridge.sessions.get(input.threadId).runtimeId, before.runtimeId);
  assert.ok(events.some((event) => event.type==='session.state.changed' && event.payload.state==='running'));
  await bridge.stopSession(input.threadId);
  assert.equal((await external.snapshot()).state.isStreaming, true);
  await bridge.startSession(input);
  assert.equal(bridge.sessions.get(input.threadId).runtimeId, before.runtimeId);
  await bridge.interruptTurn(input.threadId);
  assert.equal((await external.snapshot()).state.isStreaming, false);
});
test('a fork is a new session the inventory shows under the asked name, not claimed by this bridge', async (t) => {
  const { root, bridge, external } = await setup(t);
  const source = await external.create({ cwd: root, title: 'Source' });
  const forked = await bridge.forkSession(source.sessionId, 'Source (fork)');
  assert.notEqual(forked.sessionId, source.sessionId);
  assert.equal(forked.title, 'Source (fork)');
  assert.equal(forked.cwd, source.cwd);
  assert.equal(bridge.ownsSession(forked.sessionId), false, 'the inventory imports it as a thread of its own');
  assert.ok((await bridge.inventory()).some((entry) => entry.sessionId === forked.sessionId));
  await assert.rejects(bridge.forkSession('absent', 'x'), /not found/i);
  await assert.rejects(bridge.forkSession(source.sessionId, 'x', { at: '0'.repeat(24) }), /not on this conversation/,
    'a fork point reaches the engine');
});
test('a side chat fork stays out of the inventory and is the only session the bridge can discard', async (t) => {
  const { root, bridge, external } = await setup(t);
  const source = await external.create({ cwd: root, title: 'Source' });
  const side = await bridge.forkSession(source.sessionId, 'Source (side chat)', { side: true });
  assert.equal(side.sideChatOf, source.sessionId);
  assert.equal((await bridge.inventory()).some((entry) => entry.sessionId === side.sessionId), false,
    'its thread comes from /rubato/side-chat, not the inventory');
  assert.deepEqual((await bridge.sideChats()).map((entry) => entry.sessionId), [side.sessionId]);
  await assert.rejects(bridge.discardSession(source.sessionId), /Only a side chat/);
  await bridge.discardSession(side.sessionId);
  assert.equal((await external.list()).some((entry) => entry.sessionId === side.sessionId), false);
  assert.ok((await bridge.inventory()).some((entry) => entry.sessionId === source.sessionId));
});
test('a prompt prepared for a new thread is the system prompt its session opens with, and is fixed once it starts', async (t) => {
  const { root, service, bridge } = await setup(t);
  assert.deepEqual(await bridge.prepareSessionPrompt('soul-thread', { text: 'You are SOUL.', label: 'SOUL' }), { label: 'SOUL' });
  const session = await bridge.startSession({ threadId: 'soul-thread', runtimeMode: 'full-access', cwd: root });
  const sessionId = session.resumeCursor.sessionId;
  const listed = await bridge.sessionPrompt(sessionId);
  assert.equal(listed.label, 'SOUL');
  const { readFile } = await import('node:fs/promises');
  const { file } = await service.host.resolveSession(sessionId);
  const entries = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(entries.find((entry) => entry.customType === 'rubato.system-prompt')?.data.value, 'You are SOUL.');
  assert.equal(bridge.pendingPrompts.has('soul-thread'), false);
  await assert.rejects(bridge.prepareSessionPrompt('soul-thread', { text: 'Too late.' }), /already started/);

  const plain = await bridge.startSession({ threadId: 'plain-thread', runtimeMode: 'full-access', cwd: root });
  assert.equal(await bridge.sessionPrompt(plain.resumeCursor.sessionId), null);
  await assert.rejects(bridge.prepareSessionPrompt('empty-thread', { text: '   ' }), /empty/);
});
test('T3 creates a new Pi session, forwards questions, reconnects and continues the same worker', async (t) => {
  const { root, service, events, bridge } = await setup(t);
  const session = await bridge.startSession({ threadId:'new-thread', runtimeMode:'full-access', cwd:root });
  const turn = await bridge.sendTurn({ threadId:'new-thread', input:'question' });
  assert.ok(turn.turnId);
  await until(() => events.some((event) => event.type==='user-input.requested'));
  const context = bridge.sessions.get('new-thread'); const runtimeId=context.runtimeId; const presentationClient=context.client;
  context.client.client.disconnect();
  const firstRecovery = bridge.recover();
  const secondRecovery = bridge.recover();
  assert.equal(firstRecovery, secondRecovery);
  await Promise.all([firstRecovery, secondRecovery]);
  assert.equal(context.client, presentationClient);
  assert.equal(context.runtimeId, runtimeId);
  assert.equal(service.host.metrics.runtimeStarts, 1);
  await bridge.respondToUserInput('new-thread','question-1',{'question-1':'yes'});
  await until(() => events.some((event) => event.type==='turn.completed'));
  assert.equal((await bridge.inventory())[0].sessionId, session.resumeCursor.sessionId);
});
test('continuation without a live Pi turn settles instead of leaving thinking open', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'idle-thread', runtimeMode:'full-access', cwd:root });
  const before = events.filter((event) => event.type==='turn.started').length;
  await assert.rejects(
    () => bridge.sendTurn({ threadId:'idle-thread', continuation:true }),
    /no running turn/,
  );
  const context = bridge.sessions.get('idle-thread');
  assert.equal(context.session.status, 'ready');
  assert.equal(context.projection.turnId, undefined);
  assert.equal(events.filter((event) => event.type==='turn.started').length, before);
});
test('a dead socket on an inventory request reconnects inside the bridge instead of failing the caller', async (t) => {
  const { root, bridge, external } = await setup(t);
  await external.create({ cwd: root, title: 'Kept' });
  const stale = await bridge.connection();
  let failures = 0;
  stale.list = () => { failures += 1; return Promise.reject(new Error('Byte transport closed')); };
  assert.equal((await bridge.inventory()).length, 1);
  // 두 번째 요청은 이미 새 연결을 쓴다. 죽은 클라이언트는 한 번만 맞고 버려진다.
  assert.deepEqual((await bridge.catalogue(root)).models, []);
  assert.equal(failures, 1);
  assert.notEqual(bridge.inventoryClient, stale);
});
test('a message that reaches the bridge during a live turn is a steer, not a second queue', async () => {
  const projection = new EventProjection({threadId:'busy-thread',sessionId:'busy-session',instanceId:'instance',emit:()=>{}});
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.skillNames = new Set();
  const commands = [];
  const state = {isStreaming:false,isCompacting:false,pendingMessageCount:0,requestTimeline:{pendingInputs:[]}};
  const context = {sessionId:'busy-session',projection,session:{threadId:'busy-thread',status:'ready'},queue:Promise.resolve(),stopped:false,
    client:{command:async(command)=>{commands.push(command); if(command.type==='prompt') state.isStreaming=true; if(command.type==='get_state') return state;}}};
  bridge.sessions = new Map([['busy-thread',context]]);
  await bridge.sendTurn({threadId:'busy-thread',input:'first'});
  await bridge.sendTurn({threadId:'busy-thread',input:'promoted with Send now'});
  // T3 holds a queued message until the turn ends, so anything arriving mid-turn
  // was promoted on purpose. Parking it in Pi's queue made both row buttons mean
  // the same thing and hid the text from the surface that queued it.
  assert.deepEqual(commands,[
    {type:'get_state'},
    {type:'prompt',message:'first'},
    {type:'get_state'},
    {type:'steer',message:'promoted with Send now'},
  ]);
});

test('a message steers into a run Pi is streaming even when the thread still reads ready', async () => {
  const events = [];
  const projection = new EventProjection({threadId:'woken-thread',sessionId:'woken-session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.skillNames = new Set();
  const commands = [];
  // A wake started this run after a late settle for the previous one closed the
  // thread's turn, so the thread says ready while Pi streams. A prompt here is
  // refused as already processing and the user sees an internal server error.
  const state = {isStreaming:true,isCompacting:false,pendingMessageCount:0,requestTimeline:{pendingInputs:[]}};
  const context = {sessionId:'woken-session',projection,session:{threadId:'woken-thread',status:'ready'},queue:Promise.resolve(),stopped:false,
    client:{command:async(command)=>{commands.push(command); if(command.type==='get_state') return state;}}};
  bridge.sessions = new Map([['woken-thread',context]]);
  await bridge.sendTurn({threadId:'woken-thread',input:'are you done?'});
  assert.deepEqual(commands,[{type:'get_state'},{type:'steer',message:'are you done?'}]);
  assert.equal(context.session.status,'running');
  assert.equal(events.filter((event)=>event.type==='turn.started').length,1,'the run gets a turn the thread can close when Pi settles');
  context.session.status='ready';
  await assert.rejects(bridge.sendTurn({threadId:'woken-thread',input:'/compact'}),/Interrupt the current turn/);
});

function interruptHarness(threadId) {
  const events = [];
  const projection = new EventProjection({threadId,sessionId:`${threadId}-session`,instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.skillNames = new Set();
  const commands = [];
  const state = {isStreaming:true,isCompacting:false,pendingMessageCount:0,requestTimeline:{pendingInputs:[]}};
  let finishAbort;
  const abortReturned = new Promise((resolveAbort) => { finishAbort = resolveAbort; });
  const context = {sessionId:`${threadId}-session`,projection,session:{threadId,status:'running'},queue:Promise.resolve(),stopped:false,
    client:{command:async(command)=>{
      commands.push(command);
      if(command.type==='get_state') return state;
      if(command.type==='prompt') state.isStreaming=true;
      if(command.type==='abort') await abortReturned;
    }}};
  bridge.sessions = new Map([[threadId,context]]);
  projection.project({type:'agent_start'});
  // Pi announces the settle before it answers the abort command.
  const settle = () => { state.isStreaming=false; projection.project({type:'agent_settled'}); };
  return { bridge, context, projection, events, commands, state, settle, finishAbort };
}

test('an interrupt does not close the turn a wake started while the abort returned', async () => {
  const { bridge, context, projection, events, state, settle, finishAbort } = interruptHarness('race-thread');
  const stopped = bridge.interruptTurn('race-thread');
  settle();
  // A child's completion or a monitor event lands right after the stop and starts a run.
  state.isStreaming = true;
  projection.project({type:'agent_start'});
  const next = projection.turnId;
  assert.ok(next);
  finishAbort();
  await stopped;
  assert.equal(projection.turnId, next, 'the new turn stays open');
  assert.equal(context.session.status, 'running');
  assert.deepEqual(events.filter((event)=>event.type==='turn.completed').map((event)=>event.payload.state), ['interrupted']);
});

test('a message sent while an interrupt is in flight starts the next turn instead of a dying steer', async () => {
  const { bridge, commands, events, settle, finishAbort } = interruptHarness('promote-thread');
  const stopped = bridge.interruptTurn('promote-thread');
  const sent = bridge.sendTurn({threadId:'promote-thread',input:'send now after stop'});
  await delay(10);
  settle();
  finishAbort();
  await Promise.all([stopped, sent]);
  assert.equal(commands.some((command)=>command.type==='steer'), false);
  assert.deepEqual(commands.filter((command)=>command.type==='prompt'), [{type:'prompt',message:'send now after stop'}]);
  assert.equal(events.some((event)=>event.type==='runtime.warning'), false);
});

test('a steer the stopped turn never read is drained back into the thread', async () => {
  const events = [];
  const projection = new EventProjection({threadId:'stale-thread',sessionId:'stale-session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.skillNames = new Set();
  const commands = [];
  // An abort can strand a steer Pi had not read: count above zero with no
  // pending-input record behind it. Left alone it used to block every later
  // prompt; run later it would surface inside an unrelated turn.
  const state = {isStreaming:false,isCompacting:false,pendingMessageCount:1,requestTimeline:{pendingInputs:[]}};
  const context = {sessionId:'stale-session',projection,session:{threadId:'stale-thread',status:'ready'},queue:Promise.resolve(),stopped:false,
    client:{command:async(command)=>{commands.push(command); if(command.type==='get_state') return state; if(command.type==='clear_queue') return {steering:['stranded'],followUp:[]};}}};
  bridge.sessions = new Map([['stale-thread',context]]);
  await bridge.sendTurn({threadId:'stale-thread',input:'new'});
  assert.deepEqual(commands,[{type:'get_state'},{type:'clear_queue'},{type:'prompt',message:'new'}]);
  assert.match(events.find((event)=>event.type==='runtime.warning').payload.message,/stranded/);
  assert.equal(events.some((event)=>event.type==='user-input.requested'),false,'a stranded message is reported, never asked about');
});

test('an empty provider queue costs no clear_queue call', async () => {
  const projection = new EventProjection({threadId:'idle-thread',sessionId:'idle-session',instanceId:'instance',emit:()=>{}});
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.skillNames = new Set();
  const commands = [];
  const state = {isStreaming:false,isCompacting:false,pendingMessageCount:0,requestTimeline:{pendingInputs:[]}};
  const context = {sessionId:'idle-session',projection,session:{threadId:'idle-thread',status:'ready'},queue:Promise.resolve(),stopped:false,
    client:{command:async(command)=>{commands.push(command); if(command.type==='get_state') return state;}}};
  bridge.sessions = new Map([['idle-thread',context]]);
  await bridge.sendTurn({threadId:'idle-thread',input:'new'});
  assert.deepEqual(commands,[{type:'get_state'},{type:'prompt',message:'new'}]);
});

test('a failure the socket did not cause still reaches the caller', async (t) => {
  const { bridge } = await setup(t);
  const client = await bridge.connection();
  let calls = 0;
  client.list = () => { calls += 1; return Promise.reject(new Error('Session directory is unreadable')); };
  await assert.rejects(bridge.inventory(), /unreadable/);
  assert.equal(calls, 1);
});
test('normalizer emits valid text, reasoning, tool, confirmation and settled events', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const message={role:'assistant',timestamp:123,model:'fixture',content:[{type:'text',text:'hello'},{type:'thinking',thinking:'reason'}]};
  p.project({type:'agent_start'}); p.project({type:'message_update',message});
  p.project({type:'tool_execution_start',toolName:'bash',toolCallId:'tool1',args:{command:'pwd'}});
  p.project({type:'tool_execution_update',toolName:'bash',toolCallId:'tool1',partialResult:{content:[{type:'text',text:'/tmp'}]}});
  p.project({type:'tool_execution_end',toolName:'bash',toolCallId:'tool1',result:{content:[{type:'text',text:'/tmp'}]},isError:false});
  p.project({type:'extension_ui_request',method:'confirm',id:'approve',title:'Run command?'});
  p.project({type:'message_end',message:{...message,stopReason:'stop'}}); p.project({type:'agent_settled'});
  assert.ok(events.some(e=>e.type==='content.delta'&&e.payload.streamKind==='reasoning_text'));
  assert.ok(events.some(e=>e.type==='request.opened'));
  assert.equal(events.filter(e=>e.type==='turn.completed').length,1);
  assert.equal(events.filter(e=>e.type==='content.delta'&&e.payload.streamKind==='assistant_text').map(e=>e.payload.delta).join(''),'hello');
});
test('thinking_end completes the reasoning stream before the turn settles', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const message={role:'assistant',timestamp:456,model:'fixture',content:[{type:'thinking',thinking:'plan',endedAt:1},{type:'text',text:'done'}]};
  p.project({type:'agent_start'});
  p.project({type:'message_update',message,assistantMessageEvent:{type:'thinking_end'}});
  const reasoningDone = events.find(e=>e.type==='item.completed'&&String(e.itemId||'').endsWith(':reasoning'));
  assert.ok(reasoningDone);
  assert.equal(reasoningDone.payload.status,'completed');
  assert.equal(reasoningDone.payload.itemType,'reasoning');
  assert.equal(events.some(e=>e.type==='item.completed'&&e.payload.itemType==='assistant_message'),false);
  assert.equal(events.some(e=>e.type==='turn.completed'),false);
  p.project({type:'message_end',message:{...message,stopReason:'stop'}});
  p.project({type:'agent_settled'});
  assert.equal(events.filter(e=>e.type==='item.completed').length,2);
});
test('text-only messages never fabricate a reasoning completion', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.message({role:'assistant',timestamp:457,content:[{type:'text',text:'answer'}],stopReason:'stop'},true);
  assert.deepEqual(events.filter(e=>e.type==='item.completed').map(e=>e.payload.itemType),['assistant_message']);
});
test('extension notify of every tone is a contract-valid runtime.warning, and setStatus is dropped', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const status = '문맥 1 · 약 1200/64000토큰 · 노트 3개\n사용할 수 있어요.';
  p.project({type:'extension_ui_request', id:'n-info', method:'notify', message:status, notifyType:'info'});
  p.project({type:'extension_ui_request', id:'n-warn', method:'notify', message:'작업 노트 모드에서는 가지 요약을 만들지 않아요.', notifyType:'warning'});
  p.project({type:'extension_ui_request', id:'n-err', method:'notify', message:'노트를 저장하지 못했어요.', notifyType:'error'});
  p.project({type:'extension_ui_request', id:'n-empty', method:'notify', message:'   ', notifyType:'info'});
  p.project({type:'extension_ui_request', id:'status-1', method:'setStatus', statusKey:'rubato-context-notes', statusText:'notes on'});
  p.project({type:'extension_ui_request', id:'status-2', method:'setStatus', statusKey:'rubato-context-notes', statusText:undefined});
  const warnings = events.filter((event) => event.type==='runtime.warning');
  assert.deepEqual(warnings.map((event) => event.payload.message), [
    status,
    '작업 노트 모드에서는 가지 요약을 만들지 않아요.',
    '노트를 저장하지 못했어요.',
  ]);
  assert.equal(warnings.every((event) => event.payload.detail === undefined), true);
  assert.equal(events.some((event) => event.type==='runtime.error'), false);
  assert.equal(events.filter((event) => event.type==='runtime.warning').length, 3);
});
test('a live notify on the session stream reaches T3 in the contract shape', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'notify-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('notify-thread');
  const message = '문맥 1 · 약 1200/64000토큰 · 노트 3개\n사용할 수 있어요.';
  const next = context.sequence + 1;
  bridge.applyState(context, {
    runtimeId: context.runtimeId, status: 'idle', sequence: next, pendingUi: [],
    events: [{ sequence: next, event: {
      type: 'extension_ui_request', id: 'notify-status', method: 'notify', message, notifyType: 'info',
    }}],
  });
  const warning = events.find((event) => event.type==='runtime.warning');
  assert.equal(warning?.payload.message, message);
  assert.equal(warning.payload.detail, undefined);
  assert.equal(warning.threadId, 'notify-thread');
  assert.equal(warning.provider, 'rubato-pi');
  assert.equal(warning.providerInstanceId, 'rubato-test');
  assert.equal(events.some((event) => event.type==='runtime.error'), false);
});
test('a subagent spawn is a collab agent item with the mobile task lifecycle', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_start', toolName:'Agent', toolCallId:'spawn-1', args:{prompt:'Inspect the auth path', summary:'Audit auth'}});
  p.project({type:'tool_execution_update', toolName:'Agent', toolCallId:'spawn-1', partialResult:{
    progress:{activity:'Audit auth · running read src/foo.ts', startedAt:1000}, childId:'st_1',
    currentTool:'read src/foo.ts', lastAssistantLine:'looking at middleware', turns:1, toolCalls:1,
  }});
  p.project({type:'tool_execution_end', toolName:'Agent', toolCallId:'spawn-1', isError:false,
    result:{content:[{type:'text', text:'Started'}], details:{agentId:'st_1', status:'running', task_summary:'Audit auth', name:'task-1', subagent_type:'quick'}}});
  const startedItem = events.find((event) => event.type==='item.started' && event.payload.itemType==='collab_agent_tool_call');
  assert.ok(startedItem, 'spawn was not classified as collab_agent_tool_call');
  assert.equal(startedItem.payload.title, 'Subagent task');
  assert.equal(startedItem.payload.detail, 'Audit auth');
  const started = events.find((event) => event.type==='task.started');
  assert.equal(started?.payload.taskId, 'st_1');
  assert.equal(started.payload.agentKind, 'agent');
  assert.equal(started.payload.taskType, 'subagent');
  assert.equal(started.payload.title, 'Audit auth');
  assert.equal(started.payload.description, undefined);
  assert.equal(started.payload.toolUseId, 'spawn-1');
  const progress = events.find((event) => event.type==='task.progress' && event.payload.lastToolName);
  assert.ok(progress, 'mobile spawn batch has no task.progress tick');
  assert.equal(progress.payload.agentKind, 'agent');
  assert.equal(progress.payload.taskId, started.payload.taskId);
  assert.equal(progress.payload.lastToolName, 'read src/foo.ts');
  assert.equal(events.filter((event) => event.type==='task.completed').length, 0, 'async spawn must not complete the task at ack');
  p.project({type:'tool_execution_start', toolName:'AgentOutput', toolCallId:'peek-1', args:{agentId:'st_1'}});
  p.project({type:'tool_execution_start', toolName:'AgentSend', toolCallId:'steer-1', args:{agentId:'st_1', message:'continue'}});
  p.project({type:'tool_execution_start', toolName:'team_task_list', toolCallId:'board-1', args:{}});
  const peek = events.filter((event) => event.itemId==='pi-tool:session:peek-1' || event.itemId==='pi-tool:session:steer-1' || event.itemId==='pi-tool:session:board-1');
  assert.equal(peek.every((event) => event.payload.itemType==='dynamic_tool_call'), true);
  assert.equal(events.filter((event) => event.type==='task.started').length, 1);
  p.project({type:'tool_execution_start', toolName:'team_create', toolCallId:'team-1', args:{team_name:'release-crew'}});
  p.project({type:'tool_execution_end', toolName:'team_create', toolCallId:'team-1', isError:false,
    result:{details:{kind:'created', team_run_id:'run-1', team_name:'release-crew', members:[{name:'alpha', status:'running', role:'implementer', task_id:'st_alpha', task_summary:'Ship the patch'}]}}});
  assert.ok(events.some((event) => event.type==='item.started' && event.payload.itemType==='collab_agent_tool_call' && event.payload.title==='Team'));
  const member = events.find((event) => event.type==='task.started' && event.payload.taskId==='st_alpha');
  assert.equal(member?.payload.agentKind, 'agent');
  assert.equal(member.payload.title, 'Ship the patch');
  assert.equal(member.payload.description, undefined);
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_1', task_summary:'Audit auth', status:'running',
    live_progress:{ activity:'Audit auth · running grep TODO', started_at:2000, current_tool:'grep TODO',
      last_assistant_line:'found three', turns:2, tool_calls:3 },
  }]}});
  const live = events.filter((event) => event.type==='task.progress' && event.payload.lastToolName==='grep TODO');
  assert.equal(live.length, 1);
  assert.equal(live[0].payload.taskId, started.payload.taskId, 'live tick must keep the child taskId');
  assert.equal(live[0].payload.taskId, 'st_1');
  assert.equal(live[0].payload.lastToolName, 'grep TODO');
  assert.equal(live[0].payload.summary, 'found three');
  assert.equal(live[0].payload.description, 'found three');
  assert.equal(live[0].payload.agentKind, 'agent');
  assert.equal(live[0].payload.description.includes('Speed'), false);
  assert.equal(live[0].payload.description.includes('$'), false);
  p.project({type:'tool_execution_end', toolName:'AgentCancel', toolCallId:'cancel-1', args:{agentId:'st_1'}, result:{details:{agentId:'st_1', status:'cancelled'}}});
  assert.ok(events.some((event) => event.type==='task.completed' && event.payload.taskId===started.payload.taskId && event.payload.status==='stopped'));
});

test('a team member tick updates that member only, and one finish does not complete the team', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_start', toolName:'team_create', toolCallId:'team-1', args:{team_name:'release-crew'}});
  p.project({type:'tool_execution_end', toolName:'team_create', toolCallId:'team-1', isError:false,
    result:{details:{kind:'created', team_run_id:'run-1', team_name:'release-crew', members:[
      {name:'alpha', status:'running', role:'implementer', task_id:'st_alpha', task_summary:'Ship the patch'},
      {name:'beta', status:'running', role:'reviewer', task_id:'st_beta', task_summary:'Review the patch'},
    ]}}});
  const teamId = events.find((event) => event.type==='task.started' && event.payload.taskType==='local_workflow').payload.taskId;
  const alphaStart = events.find((event) => event.type==='task.started' && event.payload.taskId==='st_alpha');
  const betaStart = events.find((event) => event.type==='task.started' && event.payload.taskId==='st_beta');
  assert.ok(alphaStart && betaStart && teamId);
  const before = events.length;
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_alpha', task_summary:'Ship the patch', status:'running',
    live_progress:{ activity:'Ship the patch · running bash git status', started_at:2000, current_tool:'bash git status', turns:1 },
  }]}});
  const ticks = events.slice(before).filter((event) => event.type==='task.progress');
  assert.deepEqual(ticks.map((event) => event.payload.taskId), ['st_alpha']);
  assert.equal(ticks[0].payload.lastToolName, 'bash git status');
  assert.equal(ticks[0].payload.description, 'bash git status');
  assert.equal(ticks[0].payload.description.includes('Speed'), false);
  assert.equal(events.slice(before).some((event) => event.type==='task.progress' && event.payload.taskId==='st_beta'), false);
  assert.equal(events.slice(before).some((event) => event.payload.taskId===teamId && event.type==='task.completed'), false);
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_alpha', task_summary:'Ship the patch', status:'completed', final_response:'done',
  }]}});
  assert.ok(events.some((event) => event.type==='task.completed' && event.payload.taskId==='st_alpha'));
  assert.equal(events.some((event) => event.type==='task.completed' && event.payload.taskId===teamId), false, 'one member finishing must not complete the team');
  assert.equal(events.some((event) => event.type==='task.completed' && event.payload.taskId==='st_beta'), false);
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_beta', task_summary:'Review the patch', status:'completed',
  }]}});
  assert.ok(events.some((event) => event.type==='task.completed' && event.payload.taskId==='st_beta'));
  const teamDone = events.filter((event) => event.type==='task.completed' && event.payload.taskId===teamId);
  assert.equal(teamDone.length, 1);
  assert.equal(teamDone[0].payload.status, 'completed');
});

test('a real Agent tool_execution_end payload opens one child row, and a tick emits task.progress', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_start', toolName:'Agent', toolCallId:'toolu_spawn', args:{summary:'Audit auth', prompt:'Inspect auth'}});
  assert.equal(events.filter((event) => event.type==='task.started').length, 0, 'start must wait for agentId');
  // Shape taken from the live JSONL toolResult for Agent (content + details.agentId).
  p.project({type:'tool_execution_end', toolName:'Agent', toolCallId:'toolu_spawn', isError:false,
    result:{content:[{type:'text', text:'Started agent Audit auth (st_01a0a358, running).'}],
      details:{agentId:'st_01a0a358', status:'running', mode:'spawn', task_summary:'Audit auth', name:'st_01a0a358',
        execution_mode:'in-process', model:'xai/grok-4.7'}}});
  const started = events.filter((event) => event.type==='task.started');
  assert.equal(started.length, 1);
  assert.equal(started[0].payload.taskId, 'st_01a0a358');
  assert.equal(started[0].payload.toolUseId, 'toolu_spawn');
  assert.equal(started[0].payload.title, 'grok-4.7 · Audit auth');
  assert.equal(started[0].payload.description, undefined);
  const before = events.length;
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_01a0a358', task_summary:'Audit auth', status:'running', model:'xai/grok-4.7',
    live_progress:{ activity:'Audit auth · model:xai/grok-4.7 · turn 13 (18 tools) · running · $0.0000 · Speed 488',
      started_at:2000, current_tool:'read src/foo.ts', last_assistant_line:'looking at middleware', turns:13, tool_calls:18,
      total_tokens:1200, output_tokens:80 },
  }]}});
  const ticks = events.slice(before).filter((event) => event.type==='task.progress');
  assert.equal(ticks.length, 1, 'a running snapshot must emit task.progress');
  assert.equal(ticks[0].payload.taskId, 'st_01a0a358');
  assert.equal(ticks[0].payload.lastToolName, 'read src/foo.ts');
  assert.equal(ticks[0].payload.summary, 'looking at middleware');
  assert.equal(ticks[0].payload.description, 'looking at middleware');
  assert.equal(ticks[0].payload.status, 'running');
  assert.equal(ticks[0].payload.title, 'grok-4.7 · Audit auth');
  assert.equal(JSON.stringify(ticks[0].payload).includes('Speed 488'), false);
  assert.equal(JSON.stringify(ticks[0].payload).includes('$0.0000'), false);
  assert.equal(ticks[0].payload.typedUsage?.totalTokens, 1200);
  assert.equal(events.filter((event) => event.type==='task.started').length, 1);
});

test('task speed index is a number, and the packed footer string stays off the wire', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_end', toolName:'Agent', toolCallId:'toolu_spawn', isError:false,
    result:{content:[{type:'text', text:'Started'}], details:{agentId:'st_speed', status:'running', task_summary:'Audit auth', model:'xai/grok-4.7'}}});
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_speed', task_summary:'Audit auth', status:'running', model:'xai/grok-4.7',
    live_progress:{ activity:'Audit auth · Speed 488', total_tokens:1200 },
    run_stats:{ total_tokens:1200, speed_index:488 },
  }]}});
  const tick = events.find((event) => event.type==='task.progress');
  assert.equal(tick.payload.typedUsage.speedIndex, 488);
  assert.equal(JSON.stringify(tick.payload).includes('Speed 488'), false);
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_speed', status:'completed', final_response:'done',
    run_stats:{ total_tokens:1400, speed_index:120 },
  }]}});
  const done = events.find((event) => event.type==='task.completed');
  assert.equal(done.payload.typedUsage.speedIndex, 120);
});

test('lead speed is a metadata number, including an honest dash', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'extension_event', name:'rubato.speed.updated', data:{ speed: 140 }});
  p.project({type:'extension_event', name:'rubato.speed.updated', data:{ speed: null }});
  p.project({type:'extension_event', name:'rubato.speed.updated', data:{ speed: 'fast' }});
  const speeds = events.filter((event) => event.type==='thread.metadata.updated');
  assert.deepEqual(speeds.map((event) => event.payload.metadata.speedIndex), [140, null]);
});

test('a snapshot that arrives before spawn-ack still opens only one row', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_start', toolName:'Agent', toolCallId:'toolu_spawn', args:{summary:'Audit auth'}});
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_01a0a358', task_summary:'Audit auth', status:'running', model:'xai/grok-4.7',
  }]}});
  p.project({type:'tool_execution_end', toolName:'Agent', toolCallId:'toolu_spawn', isError:false,
    result:{content:[{type:'text', text:'Started'}], details:{agentId:'st_01a0a358', status:'running', task_summary:'Audit auth', model:'xai/grok-4.7'}}});
  const started = events.filter((event) => event.type==='task.started');
  assert.equal(started.length, 1);
  assert.equal(started[0].payload.taskId, 'st_01a0a358');
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_01a0a358', task_summary:'Audit auth', status:'running',
    live_progress:{ current_tool:'read src/foo.ts', last_assistant_line:'looking at middleware', started_at:1 },
  }]}});
  const tick = events.find((event) => event.type==='task.progress' && event.payload.lastToolName==='read src/foo.ts');
  assert.equal(tick.payload.taskId, 'st_01a0a358');
  assert.equal(tick.payload.toolUseId, 'toolu_spawn');
});

test('a resync snapshot does not grow the task.started row count', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_end', toolName:'Agent', toolCallId:'toolu_spawn', isError:false,
    result:{content:[{type:'text', text:'Started'}], details:{agentId:'st_live', status:'running', task_summary:'Audit auth', model:'fixture/model'}}});
  const snapshot = {type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_live', task_summary:'Audit auth', status:'running', model:'fixture/model',
    live_progress:{ activity:'Audit auth · running read src/foo.ts', started_at:2000,
      current_tool:'read src/foo.ts', last_assistant_line:'looking at middleware', turns:1, tool_calls:1 },
  }]}};
  p.project(snapshot);
  const starts = events.filter((event) => event.type==='task.started').length;
  const progress = events.filter((event) => event.type==='task.progress').length;
  assert.equal(starts, 1);
  assert.ok(progress >= 1, 'tick must produce task.progress');
  // synchronize() replays the snapshot without reset(); maps persist, so a second
  // announcement of the same running child must not open another start row.
  p.project(snapshot);
  p.project(snapshot);
  assert.equal(events.filter((event) => event.type==='task.started').length, starts);
  assert.equal(new Set(events.filter((event) => event.type==='task.started').map((event) => event.payload.taskId)).size, 1);
});

test('spawn item and task share a toolCallId so mobile can drop the tool row', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_start', toolName:'Agent', toolCallId:'toolu_spawn',
    args:{summary:'Audit auth', model:'xai/grok-4.7', effort:'high'}});
  p.project({type:'tool_execution_end', toolName:'Agent', toolCallId:'toolu_spawn', isError:false,
    result:{details:{agentId:'st_01', status:'running', task_summary:'Audit auth', model:'xai/grok-4.7'}}});
  const item = events.find((event) => event.type==='item.started' && event.payload.itemType==='collab_agent_tool_call');
  const task = events.find((event) => event.type==='task.started');
  assert.equal(item.itemId, 'toolu_spawn');
  assert.equal(item.payload.data.toolCallId, 'toolu_spawn');
  assert.equal(task.payload.toolUseId, 'toolu_spawn');
  assert.equal(item.itemId, task.payload.toolUseId);
});

test('subagent model and effort stay structured and reach the title mobile paints', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'tool_execution_start', toolName:'Agent', toolCallId:'toolu_spawn',
    args:{summary:'재연결 직후 잘못된 컨텍스트 창 크기 전송 수정', model:'xai/grok-4.7', effort:'high', prompt:'do the work'}});
  p.project({type:'tool_execution_end', toolName:'Agent', toolCallId:'toolu_spawn', isError:false,
    result:{details:{agentId:'st_01', status:'running', task_summary:'재연결 직후 잘못된 컨텍스트 창 크기 전송 수정',
      model:'xai/grok-4.7', resolved_model:{reasoning:'high', reasoning_effort:'high'}}}});
  const started = events.find((event) => event.type==='task.started');
  assert.equal(started.payload.model, 'xai/grok-4.7');
  assert.equal(started.payload.effort, 'high');
  assert.equal(started.payload.title.includes('xai/'), false);
  assert.equal(started.payload.title.includes('grok-4.7'), true);
  assert.equal(started.payload.title.includes('high'), true);
  assert.ok(started.payload.title.length <= 37, started.payload.title);
  p.project({type:'extension_event', name:'rubato.task.updated', data:{ parent_session_id:'session', tasks:[{
    task_id:'st_01', task_summary:'재연결 직후 잘못된 컨텍스트 창 크기 전송 수정', status:'running', model:'xai/grok-4.7', effort:'high',
    live_progress:{ last_assistant_line:"I will start from the usage-reporting commit", current_tool:'read events.mjs' },
  }]}});
  const tick = events.find((event) => event.type==='task.progress');
  assert.equal(tick.payload.description, "I will start from the usage-reporting commit");
  assert.equal(tick.payload.description.includes('grok'), false);
  assert.equal(tick.payload.model, 'xai/grok-4.7');
  assert.equal(tick.payload.effort, 'high');
  assert.equal(tick.payload.title.includes('grok-4.7'), true);
});

test('reconnect does not append a full answer over text already projected or still in flight', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const message={role:'assistant',timestamp:12,content:[{type:'text',text:'abc'}]};
  p.message(message,false); const itemId=events[0].itemId;
  p.seed([{id:`assistant:${itemId}`,text:'a',streaming:true}]);
  p.message({...message,content:[{type:'text',text:'abcdef'}]},true);
  assert.deepEqual(events.filter(e=>e.type==='content.delta').map(e=>e.payload.delta),['abc','def']);
});

test('re-attaching a thread whose assistant message errored does not fail the session', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const failed={role:'assistant',timestamp:1,stopReason:'error',errorMessage:'Request timed out.',content:[]};
  // The error is final only once its turn settles; a retry would have replaced it.
  p.begin(); p.message(failed,true); p.settle();
  const itemId=events.find((event)=>event.type==='item.completed').itemId;
  // T3 keeps the provider error as that item's text, so the next attach seeds it.
  p.seed([{id:`assistant:${itemId}`,text:'Request timed out.',streaming:false}]);
  events.length=0;
  p.message(failed,true);
  assert.deepEqual(events,[]);
});

test('the app is offered work a person opened, not a scratch run', () => {
  assert.equal(userStartedSession({ sessionId:'a', cwd:'/private/tmp/bench', runtimeId:'r', status:'running' }), true);
  assert.equal(userStartedSession({ sessionId:'b', cwd:'/private/tmp/bench', runtimeId:null, status:'stored' }), false);
  assert.equal(userStartedSession({ sessionId:'c', cwd:path.join(tmpdir(), 'gone-' + Date.now()), status:'stored' }), false);
  assert.equal(userStartedSession({ sessionId:'d', cwd:'/Users/nobody/deleted-project', status:'stored' }), false);
  assert.equal(userStartedSession({ sessionId:'e', cwd:process.cwd(), status:'stored' }), true);
  assert.equal(userStartedSession({ sessionId:'f', cwd:'relative/path', status:'stored' }), false);
});

test('a stored companion lead reaches the inventory even in a temporary working folder', async (t) => {
  const { root, service, external } = await setup(t);
  const bridge = new RubatoPiBridge({ descriptorPath: service.descriptorPath, instanceId: 'rubato-policy' });
  t.after(() => bridge.close());
  const ids = {};
  for (const [title, kind, companion] of [['lead', 'create', true], ['later-message', 'message', true], ['ordinary', 'create', false]]) {
    const { sessionId } = await external.create({ cwd: root, title });
    ids[title] = sessionId;
    const { file } = await service.host.resolveSession(sessionId);
    await appendFile(file, JSON.stringify({ type: 'custom_message', customType: SESSION_MESSAGE_TYPE,
      id: 'handoff', parentId: null, timestamp: new Date().toISOString(),
      content: 'Check this folder', display: true, details: { kind, from: { companion } } }) + '\n');
  }
  await until(async () => (await bridge.inventory()).some((entry) => entry.sessionId === ids.lead));
  const rows = await bridge.inventory();
  assert.deepEqual(rows.map((row) => row.sessionId), [ids.lead]);
  assert.equal(rows[0].companionLead, true);
  assert.equal(rows[0].cwd, await realpath(root));
  assert.equal(rows[0].runtimeId, null);
});

test('a scratch session never reaches the app, and the app keeps what it made itself', async (t) => {
  const { root, service, bridge } = await setup(t);
  const policy = new RubatoPiBridge({ descriptorPath: service.descriptorPath, instanceId: 'rubato-policy' });
  const external = await new SessionClient(service.descriptor).connect();
  t.after(async () => { await policy.close(); await external.close(); });
  const scratch = await external.create({ cwd: root, title: 'Bench run' });
  const real = await external.create({ cwd: process.cwd(), title: 'Real work' });
  const offered = await policy.inventory();
  assert.equal(offered.some((entry) => entry.sessionId === scratch.sessionId), false, '임시 폴더 세션이 앱으로 넘어갔다');
  assert.equal(offered.some((entry) => entry.sessionId === real.sessionId), true, '진짜 작업 폴더 세션이 빠졌다');
  // 앱이 직접 만든 세션은 임시 폴더에서 돌아도 앱의 것이다.
  const own = await policy.startSession({ threadId:'policy-thread', runtimeMode:'full-access', cwd:root });
  assert.equal((await policy.inventory()).some((entry) => entry.sessionId === own.resumeCursor.sessionId), true,
    '앱이 만든 세션이 정책에 걸려 사라졌다');
  assert.ok((await bridge.inventory()).length >= 2, '정책은 이 다리에만 걸린다');
});

const userContent = (message) => typeof message?.content === 'string' ? message.content
  : (message?.content ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('');

test('a live child tick on rubato.task.updated reaches T3 as task.progress', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'tick-thread', runtimeMode:'full-access', cwd:root });
  await bridge.sendTurn({ threadId:'tick-thread', input:'task-tick' });
  await until(() => events.some((event) => event.type==='task.progress' && event.payload?.lastToolName==='read src/foo.ts'));
  const progress = events.find((event) => event.type==='task.progress' && event.payload.lastToolName==='read src/foo.ts');
  assert.equal(typeof progress.payload.taskId, 'string');
  assert.ok(progress.payload.taskId.length > 0);
  assert.equal(progress.payload.agentKind, 'agent');
  assert.equal(progress.payload.lastToolName, 'read src/foo.ts');
  assert.equal(progress.payload.summary, 'looking at middleware');
  assert.equal(progress.payload.description.includes('Speed'), false);
  assert.equal(progress.payload.description.includes('$0'), false);
});

// T3's own view of a thread as the rewind reads it: its messages in order and the turn
// each checkpoint closed. User messages are T3's (no turn yet); answers carry Pi ids.
// `reverted` plays T3 applying a revert: the dropped turns and the prompt before them go.
function t3Thread(log, reverted = []) {
  let messages = []; let checkpoints = [];
  for (const event of log) {
    if (event.type === 'test.user') messages.push({ id: `user-${messages.length}`, role: 'user', text: event.text, turnId: null, createdAt: event.createdAt });
    if (event.type === 'item.completed' && event.payload?.itemType === 'assistant_message')
      messages.push({ id: `assistant:${event.itemId}`, role: 'assistant', text: event.payload.detail ?? '', turnId: event.turnId, createdAt: event.createdAt });
    if (event.type === 'turn.completed') checkpoints.push({ turnId: event.turnId, checkpointTurnCount: checkpoints.length + 1 });
    if (event.type === 'test.reverted') {
      const dropped = new Set(checkpoints.slice(event.keep).map((checkpoint) => checkpoint.turnId));
      let cut = messages.findIndex((message) => dropped.has(message.turnId));
      if (cut < 0) cut = messages.length;
      while (cut > 0 && messages[cut - 1].role === 'user') cut -= 1;
      messages = messages.slice(0, cut);
      checkpoints = checkpoints.slice(0, event.keep);
    }
  }
  return { messages, checkpoints };
}
const piTexts = (items, role) => items.filter((message) => message.role === role).map(userContent);

test('rewinding a Rubato thread stays in its Pi session and cuts where T3 does, even past a turn a child woke', async (t) => {
  const { root, service, events, bridge } = await setup(t);
  bridge.projectedThread = async () => t3Thread(events);
  const session = await bridge.startSession({ threadId:'rewind-thread', runtimeMode:'full-access', cwd:root });
  const sessionId = session.resumeCursor.sessionId;
  const turns = () => events.filter((event) => event.type==='turn.completed').length;
  const send = async (input) => {
    const before = turns();
    events.push({ type: 'test.user', text: input, createdAt: new Date().toISOString() });
    await bridge.sendTurn({ threadId:'rewind-thread', input });
    await until(() => turns() > before);
  };
  // Rewind as T3 does: the rollback, then T3 applies the revert to its own view.
  const rewind = async (numTurns) => {
    const keep = t3Thread(events).checkpoints.length - numTurns;
    const rolled = await bridge.rollbackThread('rewind-thread', numTurns);
    events.push({ type: 'test.reverted', keep });
    await until(() => !bridge.sessions.get('rewind-thread').holding);
    return rolled;
  };
  await send('reply:one');
  await send('task-tick'); // a live child the projection tracks
  await send('wake:two');
  await until(() => turns() >= 4); // its answer, then a child finishes and wakes the lead: a turn with no user message
  await send('reply:three');
  const tracked = bridge.sessions.get('rewind-thread').projection.tasks.size;
  assert.ok(tracked > 0);
  await assert.rejects(bridge.rollbackThread('rewind-thread', 0), /integer >= 1/);
  // T3 drops its last two turns: the wake and "three". Counting user messages would also take "two".
  const rolled = await rewind(2);
  assert.deepEqual(piTexts(rolled.turns[0].items, 'user'), ['reply:one', 'task-tick', 'wake:two']);
  assert.deepEqual(piTexts(rolled.turns[0].items, 'assistant'), ['answer to one', 'answer to two']);
  // Same session: nothing was replaced, so children and teams keep running and stay tracked.
  const live = bridge.listSessions().find((item) => item.threadId==='rewind-thread');
  assert.equal(live.resumeCursor.sessionId, sessionId);
  assert.equal(service.host.getSessionWorker(sessionId)?.metadata.id, sessionId);
  assert.equal(bridge.sessions.get('rewind-thread').projection.tasks.size, tracked);
  assert.equal(events.filter((event) => event.type==='runtime.error').length, 0);
  // Pi's events wait until T3 has applied the revert, and are not let through before it.
  await send('/name Renamed');
  await bridge.rollbackThread('rewind-thread', 1);
  await delay(200);
  assert.ok(bridge.sessions.get('rewind-thread').holding, 'released before T3 applied the revert');
  events.push({ type: 'test.reverted', keep: t3Thread(events).checkpoints.length - 1 });
  await until(() => !bridge.sessions.get('rewind-thread').holding);
  // A /name turn left nothing in the model's history: rewinding it keeps every prompt.
  assert.deepEqual(piTexts((await bridge.readThread('rewind-thread')).turns[0].items, 'user'), ['reply:one', 'task-tick', 'wake:two']);
  // The next prompt continues the rewound branch.
  await send('reply:edited');
  assert.deepEqual(piTexts((await bridge.readThread('rewind-thread')).turns[0].items, 'user'), ['reply:one', 'task-tick', 'wake:two', 'reply:edited']);
  // Rewinding the turn that started a live child keeps the child on screen: T3 dropped its
  // rows with the turn, so it is announced again, without a turn.
  await rewind(3);
  const again = events.filter((event) => event.type === 'task.started' && event.payload.taskId === 'st_livechild');
  assert.equal(again.length, 2);
  assert.equal(again.at(-1).turnId, undefined);
  assert.deepEqual(piTexts((await bridge.readThread('rewind-thread')).turns[0].items, 'user'), ['reply:one']);
  // Without T3's turns there is nothing to name, and the rewind is refused rather than guessed.
  bridge.projectedThread = async () => null;
  await assert.rejects(bridge.rollbackThread('rewind-thread', 1), /could not read this thread's turns/);
  bridge.projectedThread = async () => { throw new Error('projection offline'); };
  await assert.rejects(bridge.rollbackThread('rewind-thread', 1), /projection offline/);
  // Pi's refusal reaches the app with its reason, not as "Internal server error".
  bridge.projectedThread = async () => ({ messages: [{ id: 'assistant:pi:x:000000000000000000000000', role: 'assistant', turnId: 't1', createdAt: '2026-01-01T00:00:00.000Z' }],
    checkpoints: [{ turnId: 't1', checkpointTurnCount: 1 }, { turnId: 't2', checkpointTurnCount: 2 }] });
  await assert.rejects(bridge.rollbackThread('rewind-thread', 1), /not on the current branch/);
  assert.equal(bridge.sessions.get('rewind-thread').holding, undefined, 'a refused rewind left events held');
  await bridge.recover();
  assert.equal(bridge.sessions.get('rewind-thread').sessionId, sessionId);
});

// T3's view for a step rewind: messages, checkpoints and finished tool rows. `test.cut`
// plays T3 applying it: turns past the step's go, and in its turn every row after `after`.
function t3StepThread(log) {
  let messages = []; let checkpoints = []; let activities = [];
  for (const event of log) {
    if (event.type === 'test.user') messages.push({ id: `user-${messages.length}`, role: 'user', text: event.text, turnId: null, createdAt: event.createdAt });
    if (event.type === 'item.completed' && event.payload?.itemType === 'assistant_message')
      messages.push({ id: `assistant:${event.itemId}`, role: 'assistant', text: event.payload.detail ?? '', turnId: event.turnId, createdAt: event.createdAt });
    if (event.type === 'item.completed' && event.payload?.itemType === 'dynamic_tool_call')
      activities.push({ kind: 'tool.completed', turnId: event.turnId, createdAt: event.createdAt, toolCallId: event.itemId, step: event.payload.data?.rubatoStep });
    if (event.type === 'turn.completed') checkpoints.push({ turnId: event.turnId, checkpointTurnCount: checkpoints.length + 1 });
    if (event.type === 'test.cut') {
      const keepTurns = new Set(checkpoints.slice(0, event.keep).map((checkpoint) => checkpoint.turnId));
      const kept = (row) => (row.turnId == null ? row.role === 'user' : keepTurns.has(row.turnId))
        && !(Date.parse(row.createdAt) > Date.parse(event.after) && (row.turnId === event.turnId || row.turnId == null));
      messages = messages.filter(kept); activities = activities.filter(kept);
      checkpoints = checkpoints.slice(0, event.keep);
    }
  }
  return { messages, checkpoints, activities };
}

test('a step rewind lands after the whole tool batch, keeps the session and the cached history, and continues without a message', async (t) => {
  const { root, events, bridge } = await setup(t);
  bridge.projectedThread = async () => t3StepThread(events);
  const session = await bridge.startSession({ threadId:'step-thread', runtimeMode:'full-access', cwd:root });
  const sessionId = session.resumeCursor.sessionId;
  const turns = () => events.filter((event) => event.type==='turn.completed').length;
  const send = async (input) => {
    const before = turns();
    events.push({ type: 'test.user', text: input, createdAt: new Date().toISOString() });
    await bridge.sendTurn({ threadId:'step-thread', input });
    await until(() => turns() > before);
  };
  await send('tools:a|b,c|d');
  const tool = (call) => events.findLast((event) => event.type === 'item.completed' && event.itemId === `pi-tool:${sessionId}:${call}`);
  // Calls made together carry one step; the app rewinds after all of them.
  assert.equal(tool('b').payload.data.rubatoStep, tool('c').payload.data.rubatoStep);
  assert.notEqual(tool('a').payload.data.rubatoStep, tool('b').payload.data.rubatoStep);
  const historyBefore = (await bridge.readThread('step-thread')).turns[0].items;
  // T3 names the row the person picked (b), its turn and when that batch finished.
  const after = [tool('b'), tool('c')].map((event) => event.createdAt).sort().at(-1);
  const step = { toolCallId: tool('b').itemId, turnId: tool('b').turnId, after };
  const rolled = await bridge.rollbackThread('step-thread', 0, step);
  const items = rolled.turns[0].items;
  assert.deepEqual(items.map((message) => message.role), ['user', 'assistant', 'toolResult', 'assistant', 'toolResult', 'toolResult']);
  // Every message kept is the one the model saw before: the cached prefix stays byte for byte.
  assert.deepEqual(items, historyBefore.slice(0, items.length));
  assert.ok(bridge.sessions.get('step-thread').holding, 'released before T3 applied the cut');
  events.push({ type: 'test.cut', keep: 1, turnId: step.turnId, after });
  await until(() => !bridge.sessions.get('step-thread').holding);
  assert.deepEqual(t3StepThread(events).activities.map((row) => row.toolCallId.split(':').at(-1)), ['a', 'b', 'c']);
  // Continuing adds no message: the next reply answers the kept tool results.
  const before = turns();
  await bridge.continueThread('step-thread');
  await until(() => turns() > before);
  const continued = (await bridge.readThread('step-thread')).turns[0].items;
  assert.deepEqual(continued.slice(0, items.length), items);
  assert.deepEqual(continued.slice(items.length).map((message) => [message.role, userContent(message)]), [['assistant', 'continued']]);
  // Continuing is only for a conversation stopped at a tool result.
  await assert.rejects(bridge.continueThread('step-thread'), /stops at a tool result/);
  // A message added at a step goes right after its results, like a steer would.
  await send('tools:e|f');
  const again = { toolCallId: tool('e').itemId, turnId: tool('e').turnId, after: tool('e').createdAt };
  await bridge.rollbackThread('step-thread', 0, again);
  events.push({ type: 'test.cut', keep: t3StepThread(events).checkpoints.length, turnId: again.turnId, after: again.after });
  await until(() => !bridge.sessions.get('step-thread').holding);
  await send('reply:instead');
  const tail = (await bridge.readThread('step-thread')).turns[0].items.slice(-3);
  assert.deepEqual(tail.map((message) => message.role), ['toolResult', 'user', 'assistant']);
  assert.equal(tail[0].toolCallId, 'e');
  assert.equal(bridge.sessions.get('step-thread').sessionId, sessionId);
  // Pi decides whether the step can be rewound, and its reason reaches the app.
  await assert.rejects(bridge.rollbackThread('step-thread', 1, { ...again, toolCallId: `pi-tool:${sessionId}:zzz` }), /not on the current branch/);
  assert.equal(bridge.sessions.get('step-thread').holding, undefined, 'a refused rewind left events held');
});

test('a step rewind plan names the Pi call, keeps the step\'s turn and drops the turns after it', () => {
  const checkpoints = [{ turnId: 't1', checkpointTurnCount: 1 }, { turnId: 't2', checkpointTurnCount: 2 }, { turnId: 't3', checkpointTurnCount: 3 }];
  const after = '2026-01-01T00:00:00.000Z';
  assert.deepEqual(stepRewindPlan({ messages: [], checkpoints }, 1, { toolCallId: 'pi-tool:s1:call_7', turnId: 't2', after }),
    { step: 'call_7', dropped: ['t3'], cut: { turnId: 't2', after } });
  // A spawn row carries the bare call id.
  assert.equal(stepRewindPlan({ messages: [], checkpoints }, 0, { toolCallId: 'toolu_1', turnId: 't3', after }).step, 'toolu_1');
  assert.throws(() => stepRewindPlan({ messages: [], checkpoints }, 0, { toolCallId: 'pi-tool:s1:x', turnId: 't2', after }), /not in the turn/);
  assert.throws(() => stepRewindPlan({ messages: [], checkpoints }, 0, { toolCallId: 'pi-tool:s1:x', turnId: 't3' }), /must name/);
  assert.throws(() => stepRewindPlan({ messages: [], checkpoints: [] }, 0, { toolCallId: 'x', turnId: 't1', after }), /could not read/);
});

test('a rewind plan pairs each prompt with the reply after it, as T3 keeps them on revert', () => {
  let clock = 0;
  const at = () => `2026-09-01T00:00:${String(clock++).padStart(2, '0')}.000Z`;
  const user = (text) => ({ id: `user-${clock}`, role: 'user', text, turnId: null, createdAt: at() });
  const reply = (key, turnId) => ({ id: `assistant:pi:s:${key.padEnd(24, '0')}`, role: 'assistant', text: '', turnId, createdAt: at() });
  const messages = [
    user('ask'), reply('a1', 't1'), user('steer'), reply('a1b', 't1'), // a steer joins the kept turn
    reply('b2', 't2'), // a turn a finished child woke
    user('/name Renamed'), user('stopped before any answer'), // kept prompts with no Pi answer after them
    reply('c3', 't3'),
    user('rewound'), reply('d4', 't4'),
  ];
  const checkpoints = ['t1', 't2', 't3', 't4'].map((turnId, index) => ({ turnId, checkpointTurnCount: index + 1 }));
  assert.deepEqual(rewindPlan({ messages, checkpoints }, 1),
    { keep: ['a1', 'a1b', 'b2', 'c3'].map((key) => key.padEnd(24, '0')), skip: 0, dropped: ['t4'] });
  // Dropping t3 as well: its two prompts go, the /name one never reached Pi.
  assert.deepEqual(rewindPlan({ messages, checkpoints }, 2).keep, ['a1', 'a1b', 'b2'].map((key) => key.padEnd(24, '0')));
  // A kept turn stopped before any answer shows only T3's placeholder; its prompt is counted for Pi to pass.
  const stopped = [user('ask'), reply('a1', 't1'), user('stopped'), { id: 'assistant:t2', role: 'assistant', text: '', turnId: 't2', createdAt: at() },
    user('next'), reply('f6', 't3')];
  const three = ['t1', 't2', 't3'].map((turnId, index) => ({ turnId, checkpointTurnCount: index + 1 }));
  assert.deepEqual(rewindPlan({ messages: stopped, checkpoints: three }, 1), { keep: ['a1'.padEnd(24, '0')], skip: 1, dropped: ['t3'] });
  // T3 always keeps history imported from the CLI; so does Pi.
  const imported = [{ id: `import:rubato:pi:s:${'c1'.padEnd(24, '0')}`, role: 'assistant', text: '', turnId: null, createdAt: at() },
    user('first live prompt'), reply('d9', 't1')];
  assert.deepEqual(rewindPlan({ messages: imported, checkpoints: [{ turnId: 't1', checkpointTurnCount: 1 }] }, 1),
    { keep: ['c1'.padEnd(24, '0')], skip: 0, dropped: ['t1'] });
  // A steer stamped the same millisecond as the reply after it still joins that reply's turn.
  const ask = user('ask'); const first = reply('a1', 't1');
  const steer = { id: 'zzz', role: 'user', text: 'steer', turnId: null, createdAt: at() };
  const tied = [ask, first, { ...reply('a2', 't1'), createdAt: steer.createdAt }, steer, user('rewound'), reply('e3', 't2')];
  assert.deepEqual(rewindPlan({ messages: tied, checkpoints: [{ turnId: 't1', checkpointTurnCount: 1 }, { turnId: 't2', checkpointTurnCount: 2 }] }, 1).keep,
    ['a1', 'a2'].map((key) => key.padEnd(24, '0')));
  assert.throws(() => rewindPlan({ messages, checkpoints: [] }, 1), /could not read this thread's turns/);
  assert.throws(() => rewindPlan({ messages, checkpoints }, 5), /more turns/);
});

test('catalogue lists Rubato control commands and hides TUI duplicates', async (t) => {
  const { root, bridge } = await setup(t);
  const catalogue = await bridge.catalogue(root);
  assert.deepEqual(catalogue.slashCommands.map((item) => item.name), ['compact', 'name', 'reload', 'rewind']);
  assert.equal(catalogue.skills.length, 0);
  assert.equal(catalogue.slashCommands.some((item) => item.name === 'model' || item.name === 'fork'), false);
});

test('an extension command typed as composer text still reaches Pi as a prompt', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'ext-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('ext-thread');
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => { calls.push(command); return original(command); };
  await bridge.sendTurn({ threadId:'ext-thread', input:'/audit now' });
  assert.equal(calls.at(-1).type, 'prompt');
  assert.equal(calls.at(-1).message, '/audit now');
  await until(() => events.some((event) => event.type==='turn.completed'));
});

// 2026-10-12: /new-context opened the next window and ran no model, so the turn the bridge
// opened for it never closed and the thread stayed "running".
test('an extension command Pi handled without a model run closes its turn', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'handled-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('handled-thread');
  context.client.command = async (command) => {
    if (command.type === 'get_state') return { isStreaming: false, isCompacting: false };
    if (command.type === 'prompt') return { disposition: 'handled' };
    return { ok: true };
  };
  const { turnId } = await bridge.sendTurn({ threadId:'handled-thread', input:'/new-context' });
  assert.ok(events.some((event) => event.type==='turn.completed' && event.turnId===turnId));
  assert.equal(context.projection.turnId, undefined);
  assert.equal(context.session.status, 'ready');
});

test('an extension command that starts its own model run leaves the turn to that run', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'handled-run', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('handled-run');
  context.client.command = async (command) => {
    if (command.type === 'get_state') return { isStreaming: true, isCompacting: false };
    if (command.type === 'prompt') return { disposition: 'handled' };
    return { ok: true };
  };
  const { turnId } = await bridge.sendTurn({ threadId:'handled-run', input:'/new-context' });
  assert.equal(events.some((event) => event.type==='turn.completed' && event.turnId===turnId), false);
  assert.equal(context.projection.turnId, turnId);
});

test('a control command typed as composer text becomes its RPC command and T3 is told', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'ctl-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('ctl-thread');
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => {
    calls.push(command);
    if (command.type === 'compact' || command.type === 'reload') return { ok: true };
    return original(command);
  };
  await bridge.sendTurn({ threadId:'ctl-thread', input:'/compact keep the plan' });
  // 브리지는 컴팩션을 보내기 전에 세션이 확장 compact 명령을 싣고 있는지 한 번 묻는다.
  assert.deepEqual(calls.filter((command) => !['get_state','get_commands'].includes(command.type)), [
    { type: 'compact', customInstructions: 'keep the plan' },
  ]);
  assert.ok(events.some((event) => event.type==='thread.state.changed' && event.payload.state==='compacted'));
  calls.length = 0;
  await bridge.sendTurn({ threadId:'ctl-thread', input:'/name Rewound' });
  assert.deepEqual(calls.filter((command) => command.type === 'set_session_name'), [{ type: 'set_session_name', name: 'Rewound' }]);
  assert.ok(events.some((event) => event.type==='thread.metadata.updated' && event.payload.name==='Rewound'));
});

test('/rewind sends Pi nothing and asks T3 to revert after its own turn, refusing more turns than T3 shows', async (t) => {
  const { root, bridge } = await setup(t);
  await bridge.startSession({ threadId:'rw-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('rw-thread');
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => { calls.push(command); return original(command); };
  const asked = [];
  bridge.rewindConversation = async (threadId, request) => { asked.push([threadId, request]); };
  // Two turns: one with an answer, one only numbered (a turn T3 shows by its checkpoint).
  bridge.projectedThread = async () => ({
    messages: [{ id: 'assistant:t1', role: 'assistant', text: 'one', turnId: 't1', createdAt: '2026-01-01T00:00:00.000Z' }],
    checkpoints: [{ turnId: 't1', checkpointTurnCount: 1 }, { turnId: 't2', checkpointTurnCount: 2 }],
  });
  await assert.rejects(bridge.sendTurn({ threadId:'rw-thread', input:'/rewind 3' }), /only 2 turns/);
  const sent = await bridge.sendTurn({ threadId:'rw-thread', input:'/rewind 2' });
  await until(() => asked.length === 1);
  assert.deepEqual(asked, [['rw-thread', { afterTurn: sent.turnId, turns: 2 }]]);
  assert.deepEqual(calls.filter((command) => ['prompt', 'steer', 'rewind'].includes(command.type)), [], 'Pi rewinds only through T3\'s revert');
  assert.equal(context.session.status, 'ready', 'the command\'s turn settled');
});

test('a $skill chip is rewritten to /skill:name so Pi expands it', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'skill-thread', runtimeMode:'full-access', cwd:root });
  bridge.skillNames = new Set(['ship-it']);
  const context = bridge.sessions.get('skill-thread');
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => { calls.push(command); return original(command); };
  await bridge.sendTurn({ threadId:'skill-thread', input:'$ship-it the patch' });
  assert.equal(calls.at(-1).type, 'prompt');
  assert.equal(calls.at(-1).message, '/skill:ship-it the patch');
  await until(() => events.some((event) => event.type==='turn.completed'));
});

// Pi remembers fast per model, so a new session can start fast while T3 paints Off.
// A bridge that trusted its own guess left that session sending `speed: fast`.
test('the Fast toggle overrides what Pi remembered and stays quiet when they agree', async (t) => {
  const { root, bridge } = await setup(t);
  await bridge.startSession({ threadId:'fast-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('fast-thread');
  context.session.model = 'anthropic/claude-opus-5';
  await context.client.command({ type:'prompt', message:'/fast on' });
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => { calls.push(command); return original(command); };
  const selection = (fast) => ({ model:'anthropic/claude-opus-5', options:[{ id:'fastMode', value:fast }] });
  const sent = () => calls.filter((command) => command.type === 'prompt').map((command) => command.message);

  await bridge.selectModel(context, selection(false));
  assert.deepEqual(sent(), ['/fast off']);
  assert.equal((await original({ type:'get_service_tier' })).active, false);

  calls.length = 0;
  await bridge.selectModel(context, selection(false));
  assert.deepEqual(sent(), []);

  await bridge.selectModel(context, selection(true));
  assert.deepEqual(sent(), ['/fast on']);
});

// The speed picker on an Ultrafast model is one select: Normal, Fast or Ultrafast. Each pick sends
// only what moves Pi there, and the two switches replace each other on the Pi side.
test('the speed picker moves Pi between Normal, Fast and Ultrafast with the fewest commands', async (t) => {
  const { root, bridge } = await setup(t);
  await bridge.startSession({ threadId:'ultra-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('ultra-thread');
  const model = `openai-codex/${CODEX_ULTRAFAST_MODEL_IDS[0]}`;
  context.session.model = model;
  await context.client.command({ type:'prompt', message:'__ultrafast_supported' });
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => { calls.push(command); return original(command); };
  const pick = async (value) => {
    calls.length = 0;
    await bridge.selectModel(context, { model, options:[{ id:'serviceTier', value }] });
    return calls.filter((command) => command.type === 'prompt').map((command) => command.message);
  };
  const state = () => original({ type:'get_service_tier' });

  assert.deepEqual(await pick('default'), []);
  assert.deepEqual(await pick('ultrafast'), ['/ultrafast on']);
  assert.deepEqual([(await state()).ultrafast, (await state()).active], [true, false]);
  assert.deepEqual(await pick('ultrafast'), []);
  assert.deepEqual(await pick('priority'), ['/fast on']);
  assert.deepEqual([(await state()).ultrafast, (await state()).active], [false, true]);
  assert.deepEqual(await pick('ultrafast'), ['/ultrafast on']);
  assert.deepEqual(await pick('default'), ['/ultrafast off']);
  assert.deepEqual([(await state()).ultrafast, (await state()).active], [false, false]);
});

// `/fast` on a model Pi cannot serve fast only warns; the toggle there has nothing to do.
test('a model Pi cannot serve fast gets no Fast command either way', async (t) => {
  const { root, bridge } = await setup(t);
  await bridge.startSession({ threadId:'plain-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('plain-thread');
  context.session.model = 'anthropic/claude-haiku-5-5';
  await context.client.command({ type:'prompt', message:'__fast_unsupported' });
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => { calls.push(command); return original(command); };
  const selection = (fast) => ({ model:'anthropic/claude-haiku-5-5', options:[{ id:'fastMode', value:fast }] });
  await bridge.selectModel(context, selection(false));
  await bridge.selectModel(context, selection(true));
  assert.deepEqual(calls.filter((command) => command.type === 'prompt'), []);
});

// A lead Segno opened on Neon runs on the engine's Antigravity route, at the effort it was created
// with. The thread carries that effort as `thought_level` so the composer shows it; sending it back
// must not ask Pi for a thinking level its route model does not have, nor move the model.
test('a thread on an engine-hosted Antigravity route sends its own route and effort without changing either', async (t) => {
  const { root, bridge } = await setup(t);
  await bridge.startSession({ threadId:'route-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('route-thread');
  context.session.model = 'agy/main/gemini-4-neon';
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => { calls.push(command); return original(command); };
  for (const effort of SCHEDULED_AGY_EFFORTS) {
    await bridge.selectModel(context, { model:'agy/main/gemini-4-neon', options:[{ id:'thought_level', value:effort }] });
    assert.deepEqual(calls.map((command) => command.type).filter((type) => type !== 'get_service_tier'), [], effort);
    assert.equal(context.session.model, 'agy/main/gemini-4-neon');
  }
  // Elsewhere the option stays unknown, as before.
  context.session.model = 'anthropic/claude-opus-5-5';
  await assert.rejects(bridge.selectModel(context, { model:'anthropic/claude-opus-5-5', options:[{ id:'thought_level', value:'medium' }] }),
    /Unsupported Pi option: thought_level/);
});

test('video metadata crosses ordinary and companion sockets and AGY prompts without media blocks', async t => {
  const pair = findFfmpegPair();
  if (!pair) return t.skip('requires ffmpeg and ffprobe');
  const { root, bridge, external } = await setup(t);
  const original = path.join(root, 'source.mp4');
  const saved = path.join(root, '화면 녹화.mov');
  execFileSync(pair.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=8:duration=1.5',
    '-c:v', 'mpeg4', original]);
  execFileSync(pair.ffmpeg, ['-v', 'error', '-display_rotation:v:0', '90', '-i', original, '-c', 'copy', saved]);
  const attachment = { name: 'recording "1"\n.mov', mimeType: 'application/octet-stream' };
  const before = await readFile(saved);
  const description = await bridge.describeVideoAttachment(attachment, saved);
  assert.deepEqual(JSON.parse(description.slice(description.indexOf('{'), -1)), {
    name: attachment.name, path: saved, sizeBytes: before.length, durationSeconds: 1.5, width: 180, height: 320,
  });
  const message = `어떤 장면이야?\n\n${description}`;
  for (const companion of [false, true]) {
    bridge.companionSession = async () => companion;
    const { sessionId } = await external.create({ cwd: root });
    const connection = await bridge.openRpc({ threadId: `video-${companion}`, cwd: root, onRecord() {} });
    await connection.request({ type: 'switch_session', sessionPath: sessionId });
    assert.equal(connection.companion, companion);
    await connection.request({ type: 'prompt', message, rubatoAppText: '어떤 장면이야?' });
    const { messages } = await connection.command({ type: 'get_messages' });
    assert.equal(messages.at(-1).content, message);
    await connection.close();

    let blocks;
    const route = createCompanionAgyProvider({
      ordinary: !companion, companionId: 'video-test', account: { model: HYDROGEN },
      getCurrentSystemPrompt: () => 'Video test', markResolved() {},
      createAssistantMessageEventStream() {
        const { promise, resolve } = Promise.withResolvers();
        return { push() {}, end: resolve, result: promise };
      },
      open: async () => ({
        sessionId, close() {},
        async prompt({ prompt, onUpdate }) {
          blocks = prompt;
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
        },
      }),
    });
    t.after(() => route.close());
    const result = await route.config.streamSimple(route.config.models[0], { messages }, {
      providerExecCwd: root, providerExecuteTool: async () => assert.fail('unexpected tool call'),
      providerOpenSessionMcp: async () => ({ url: 'http://localhost/mock', headers: [{ value: 'test' }], close() {} }),
    }).result;
    assert.equal(result.stopReason, 'stop', result.errorMessage);
    assert.deepEqual(blocks, [{ type: 'text', text: message }]);
  }
  assert.deepEqual(await readFile(saved), before);
  const broken = path.join(root, 'broken.mp4');
  await writeFile(broken, 'invalid media');
  const fallback = await bridge.describeVideoAttachment(attachment, broken);
  assert.deepEqual(JSON.parse(fallback.slice(fallback.indexOf('{'), -1)), {
    name: attachment.name, path: broken, sizeBytes: (await stat(broken)).size,
  });
  assert.match(await bridge.describeVideoAttachment(attachment, path.join(root, 'missing.mov')), /unavailable/);
});

// The production path of a V2 turn: the Pi adapter opens the bridge's connection (openRpc), selects the
// model, then sends the picker's options as `rubato_selection` (pi-adapter-edits.mjs selectionRecord).
// On 2026-11-30 05:51 that record failed every turn of an imported Neon lead with "Unsupported Pi
// option: thought_level". Here it crosses the real engine socket to a real worker.
test('a route thread\'s selection crosses the engine to its worker without failing or changing the effort', async (t) => {
  const { root, bridge, external } = await setup(t);
  const created = await external.create({ cwd: root, title: 'Neon lead' });
  const records = [];
  const connection = await bridge.openRpc({ threadId: 'route-thread', cwd: root, onRecord: (record) => records.push(record) });
  const ask = async (record) => {
    connection.send(record);
    await until(() => records.some((item) => item.type === 'response' && item.command === record.type && !item.seen));
    const reply = records.find((item) => item.type === 'response' && item.command === record.type && !item.seen);
    reply.seen = true;
    return reply;
  };
  assert.equal((await ask({ type: 'switch_session', sessionPath: created.sessionId })).success, true);
  assert.equal((await ask({ type: 'set_model', provider: 'agy', modelId: 'sub/gemini-4-neon' })).success, true);
  // Every effort a route can run at; a record that names its model, and one from an adapter that does not.
  for (const effort of SCHEDULED_AGY_EFFORTS) {
    for (const named of [true, false]) {
      const selection = await ask({ type: 'rubato_selection', ...(named ? { model: 'agy/sub/gemini-4-neon' } : {}),
        options: [{ id: 'thought_level', value: effort }] });
      assert.deepEqual({ success: selection.success, error: selection.error }, { success: true, error: undefined }, `${effort} ${named}`);
      const state = (await ask({ type: 'get_state' })).data;
      assert.deepEqual([state.model, state.thinkingLevel, state.sessionFile], [{ provider: 'agy', id: 'sub/gemini-4-neon' }, 'off', created.sessionId], `${effort} ${named}`);
    }
  }
  await connection.close();
});

// Every account form the engine accepts for a route (scheduled-agy.mjs), across Gemini model shapes and every
// effort a route can be created at: the session the engine lists becomes the thread's selection
// (inventory), and that selection crosses the engine to the worker on the adapter's path without
// failing or changing the model, the session or Pi's thinking. Fixture engine: no real Antigravity runs.
test('every route form, Gemini model shape and effort crosses the engine from its listed session', async (t) => {
  const { root, bridge, external } = await setup(t);
  const forms = (model) => [`agy/${model}`, `agy/sub/${model}`, `rubato-agy-cli/agy-rubato-lead/${model}`,
    `rubato-agy-profile/agy-rubato-lead-sub2/${model}`];
  const models = ['gemini-4-argon', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4.1-neon', 'gemini-10-neon', 'claude-opus-5-5', 'claude-sonnet-5-5'];
  const effortsFor = (model) => [...(model.startsWith('claude-') ? SCHEDULED_AGY_CLAUDE_EFFORTS : SCHEDULED_AGY_EFFORTS), null];
  const records = [];
  const connection = await bridge.openRpc({ threadId: 'route-matrix', cwd: root, onRecord: (record) => records.push(record) });
  t.after(() => connection.close());
  let seen = 0;
  const ask = async (record) => {
    connection.send(record);
    await until(() => records.slice(seen).some((item) => item.type === 'response' && item.command === record.type));
    const reply = records.slice(seen).find((item) => item.type === 'response' && item.command === record.type);
    seen = records.length;
    return reply;
  };
  const made = [];
  for (const model of models) {
    const modelEfforts = effortsFor(model);
    for (const agyModel of forms(model)) for (const thinking of modelEfforts)
      made.push({ model, agyModel, thinking, first: thinking === modelEfforts[0], created: await external.create({ cwd: root, agy: { model: agyModel, thinking } }) });
  }
  const listed = await bridge.inventory();
  let crossed = 0;
  for (const { model, agyModel, thinking, first, created } of made) {
    const row = listed.find((item) => item.sessionId === created.sessionId);
    assert.deepEqual([row.agyModel, row.agyThinking], [agyModel, thinking ?? undefined]);
    const selection = bridge.engineModelSelection(row);
    const route = scheduledAgy(agyModel, thinking);
    assert.deepEqual(selection, { model: `${route.provider}/${route.instanceId}/${model}`,
      options: thinking ? [{ id: 'thought_level', value: thinking }] : [] }, `${agyModel} ${thinking}`);
    // A worker per route (form and model); every effort's selection crosses to it, named and legacy.
    if (!first) continue;
    assert.equal((await ask({ type: 'switch_session', sessionPath: created.sessionId })).success, true);
    const split = selection.model.indexOf('/');
    assert.equal((await ask({ type: 'set_model', provider: selection.model.slice(0, split), modelId: selection.model.slice(split + 1) })).success, true);
    const validEfforts = model.startsWith('claude-') ? SCHEDULED_AGY_CLAUDE_EFFORTS : SCHEDULED_AGY_EFFORTS;
    for (const effort of validEfforts) for (const named of [true, false]) {
      const reply = await ask({ type: 'rubato_selection', ...(named ? { model: selection.model } : {}),
        options: [{ id: 'thought_level', value: effort }] });
      assert.deepEqual([reply.success, reply.error], [true, undefined], `${agyModel} ${effort} named=${named}`);
      const state = (await ask({ type: 'get_state' })).data;
      assert.deepEqual([`${state.model.provider}/${state.model.id}`, state.thinkingLevel, state.sessionFile],
        [selection.model, 'off', created.sessionId], `${agyModel} ${effort} named=${named}`);
      crossed++;
    }
  }
  const expectedMade = models.reduce((sum, model) => sum + 4 * effortsFor(model).length, 0);
  const expectedCrossed = models.reduce((sum, model) => sum + 4 * (model.startsWith('claude-') ? SCHEDULED_AGY_CLAUDE_EFFORTS.length : SCHEDULED_AGY_EFFORTS.length) * 2, 0);
  assert.deepEqual([made.length, crossed], [expectedMade, expectedCrossed]);
});

test('a session list row on an Antigravity route becomes the thread selection its engine runs', () => {
  const bridge = Object.create(RubatoPiBridge.prototype);
  for (const effort of SCHEDULED_AGY_EFFORTS) {
    assert.deepEqual(bridge.engineModelSelection({ agyModel:'agy/main/gemini-4-neon', agyThinking:effort }),
      { model:'agy/main/gemini-4-neon', options:[{ id:'thought_level', value:effort }] }, effort);
  }
  // The short form runs on the default account's route, which the engine names "default".
  assert.deepEqual(bridge.engineModelSelection({ agyModel:'agy/gemini-4-neon' }), { model:'agy/default/gemini-4-neon', options:[] });
  assert.deepEqual(bridge.engineModelSelection({ agyModel:'rubato-agy-profile/agy-sub/gemini-4-neon', agyThinking:'high' }),
    { model:'rubato-agy-profile/agy-sub/gemini-4-neon', options:[{ id:'thought_level', value:'high' }] });
  assert.deepEqual(bridge.engineModelSelection({ agyModel:'agy/main/claude-opus-5-5', agyThinking:'high' }),
    { model:'agy/main/claude-opus-5-5', options:[{ id:'thought_level', value:'high' }] });
  assert.deepEqual(bridge.engineModelSelection({ agyModel:'agy/claude-sonnet-5-5' }),
    { model:'agy/default/claude-sonnet-5-5', options:[] });
  assert.equal(bridge.engineModelSelection({ agyModel:'agy/main/claude-opus-5-5', agyThinking:'xhigh' }), null);
  assert.equal(bridge.engineModelSelection({}), null);
  assert.equal(bridge.engineModelSelection({ agyModel:'agy/main/not-a-gemini' }), null);
});

test('native compact issues the compact RPC and reports compacted to T3', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'cmp-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('cmp-thread');
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => {
    calls.push(command);
    if (command.type === 'compact') return { ok: true };
    return original(command);
  };
  await bridge.compact('cmp-thread');
  assert.deepEqual(calls.filter((command) => !['get_state','get_commands'].includes(command.type)), [{ type: 'compact' }]);
  assert.ok(events.some((event) => event.type==='thread.state.changed' && event.payload.state==='compacted'));
});

// 노트 모드(Astra 기본)에서는 요약 컴팩션이 금지돼 있다. 그 컷은 session_before_compact
// 훅 안에서 돌릴 수 없어서(엔진이 그 구간에 applyCompaction 을 거부한다) 확장의 compact
// 명령으로 보낸다. 완료는 실제 컷이 만드는 compaction_end 가 알리므로 브리지가
// 'compacted' 를 지어내면 안 된다.
/** 확장이 compact 명령을 싣고 있는 런타임을 흉내낸다. 다른 명령은 진짜 클라이언트로 넘긴다. */
const extensionCompact = (command) => command.type === 'get_commands'
  ? { commands: [{ name: 'compact', description: '정리', source: 'extension' }] }
  : undefined;
const compactedEvents = (events) => events.filter((event) => event.type==='thread.state.changed' && event.payload.state==='compacted');

test('a typed /compact reaches the extension command instead of the compact RPC', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'ext-thread', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('ext-thread');
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => {
    calls.push(command);
    return extensionCompact(command) ?? original(command);
  };
  await bridge.sendTurn({ threadId:'ext-thread', input:'/compact keep the plan' });
  assert.deepEqual(calls.filter((command) => command.type === 'prompt'), [
    { type: 'prompt', message: '/compact keep the plan' },
  ]);
  assert.equal(calls.some((command) => command.type === 'compact'), false);
  assert.deepEqual(compactedEvents(events), []);
});

test('native compact reaches the extension command and leaves completion to the real cut', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'ext-native', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('ext-native');
  const calls = [];
  const original = context.client.command.bind(context.client);
  context.client.command = async (command) => {
    calls.push(command);
    return extensionCompact(command) ?? original(command);
  };
  await bridge.compact('ext-native');
  assert.deepEqual(calls.filter((command) => command.type === 'prompt'), [{ type: 'prompt', message: '/compact' }]);
  assert.equal(calls.some((command) => command.type === 'compact'), false);
  assert.deepEqual(compactedEvents(events), []);
  // 컷이 나중에 끝나면 그 이벤트가 T3 의 완료를 채운다.
  context.projection.project({ type:'compaction_end', reason:'extension', aborted:false });
  assert.equal(compactedEvents(events).length, 1);
});

test('a notes cut that never starts fails instead of leaving T3 waiting ten minutes', async (t) => {
  const { root, bridge } = await setup(t);
  await bridge.startSession({ threadId:'ext-dead', runtimeMode:'full-access', cwd:root });
  const context = bridge.sessions.get('ext-dead');
  context.client.command = async (command) => {
    if (command.type === 'get_commands') return { commands: [{ name: 'compact', source: 'extension' }] };
    if (command.type === 'get_state') return { isStreaming: false, isCompacting: false };
    return { ok: true };
  };
  await assert.rejects(() => bridge.compact('ext-dead'), /new context window did not start/);
});

test('compaction_end from Pi is thread.state.changed compacted', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'compaction_end', reason:'manual', aborted:false});
  assert.equal(events.some((event) => event.type==='thread.state.changed' && event.payload.state==='compacted'), true);
  p.project({type:'compaction_end', reason:'manual', aborted:true});
  assert.equal(events.filter((event) => event.type==='thread.state.changed').length, 1);
});

test('notes transitions carry their mode, and failures never report a completed cut', () => {
  const events = [];
  const p = new EventProjection({ threadId:'thread', sessionId:'session', instanceId:'instance',
    emit:event=>events.push(decodeEvent(event)) });
  p.project({ type:'compaction_end', reason:'extension', aborted:false,
    result:{ details:{ source:'rubato-history-notes-v1', window:{ windowId:'window-2' } } } });
  assert.deepEqual(compactedEvents(events).map((e) => e.payload), [
    { state:'compacted', detail:{ contextMode:'history-notes', windowId:'window-2' } },
  ]);
  for (const type of ['compaction_end', 'auto_compaction_end']) {
    p.project({ type, aborted:true });
    p.project({ type, aborted:false, errorMessage:'storage failed' });
  }
  assert.equal(compactedEvents(events).length, 1);
  p.project({ type:'compaction_end', reason:'manual', result:{ summary:'Real summary' } });
  assert.deepEqual(compactedEvents(events).at(-1).payload, { state:'compacted' });
});

test('a retried error inside one turn does not close the finished turn as failed', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  // The provider drops an empty errored message and retries inside the same turn.
  p.project({type:'message_end', message:{role:'assistant', timestamp:1, stopReason:'error', content:[{type:'text', text:''}]}});
  p.project({type:'message_end', message:{role:'assistant', timestamp:2, stopReason:'stop', content:[{type:'text', text:'done'}]}});
  p.project({type:'agent_settled'});
  const completed = events.filter((event) => event.type==='turn.completed');
  assert.equal(completed.length, 1);
  assert.equal(completed[0].payload.state, 'completed');
});

test('a turn whose last assistant message errors still closes as failed', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'message_end', message:{role:'assistant', timestamp:1, stopReason:'stop', content:[{type:'text', text:'partial'}]}});
  p.project({type:'message_end', message:{role:'assistant', timestamp:2, stopReason:'error', content:[{type:'text', text:''}]}});
  p.project({type:'agent_settled'});
  const completed = events.filter((event) => event.type==='turn.completed');
  assert.equal(completed.length, 1);
  assert.equal(completed[0].payload.state, 'failed');
});

// Shape of session 01a0d770 (2026-09-25) lines 39-60: empty errored attempts,
// some retried into a real answer, one chain exhausted, one cancelled.
const failedAttempt = (timestamp, errorMessage) => ({ role:'assistant', timestamp, provider:'anthropic',
  model:'claude-opus-5-5', stopReason:'error', errorMessage, content:[] });
const answer = (timestamp, text = 'ok') => ({ role:'assistant', timestamp, provider:'anthropic',
  model:'claude-opus-5-5', stopReason:'toolUse', content:[{ type:'text', text }] });
const retryProjection = () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  const failedItems = () => events.filter((event) => event.type==='item.completed' && event.payload.status==='failed');
  // T3 upserts activities by id; collapse the stream the way the thread does.
  const retryRows = () => [...new Map(events.filter((event) => event.type==='runtime.warning')
    .map((event) => [event.eventId, event.payload.message])).values()];
  return { events, p, failedItems, retryRows };
};
const attempt = (p, message, retry, maxAttempts = 10) => {
  p.project({ type:'message_end', message });
  p.project({ type:'auto_retry_start', attempt:retry, maxAttempts, delayMs:2000, errorMessage:message.errorMessage });
  p.project({ type:'agent_start' });
};

test('failed attempts that a retry recovers leave one retry row, not an error line each', () => {
  const { events, p, failedItems, retryRows } = retryProjection();
  p.project({ type:'agent_start' });
  attempt(p, failedAttempt(1, 'Connection error.'), 1);
  attempt(p, failedAttempt(2, 'Request timed out.'), 2);
  p.project({ type:'message_end', message:answer(3, 'recovered') });
  p.project({ type:'auto_retry_end', success:true, attempt:2 });
  p.project({ type:'agent_settled' });
  assert.deepEqual(failedItems(), []);
  assert.deepEqual(retryRows(), ['Recovered after 2 retries: Request timed out.']);
  assert.equal(events.some((event) => event.type==='runtime.error'), false);
  assert.equal(events.find((event) => event.type==='turn.completed').payload.state, 'completed');
});

test('an exhausted retry chain still ends on the provider error', () => {
  const { events, p, failedItems, retryRows } = retryProjection();
  p.project({ type:'agent_start' });
  attempt(p, failedAttempt(1, 'Connection error.'), 1, 4);
  attempt(p, failedAttempt(2, 'Request timed out.'), 2, 4);
  attempt(p, failedAttempt(3, 'Connection error.'), 3, 4);
  attempt(p, failedAttempt(4, 'Connection error.'), 4, 4);
  p.project({ type:'message_end', message:failedAttempt(5, 'Connection error.') });
  p.project({ type:'auto_retry_end', success:false, attempt:4, finalError:'Connection error.' });
  p.project({ type:'agent_settled' });
  assert.deepEqual(failedItems().map((event) => event.payload.detail), ['Connection error.']);
  assert.deepEqual(retryRows(), ['Failed after 4 retries: Connection error.']);
  assert.deepEqual(events.filter((event) => event.type==='runtime.error').map((event) => event.payload.message), ['Connection error.']);
  assert.equal(events.find((event) => event.type==='turn.completed').payload.state, 'failed');
});

test('a retry cancelled during backoff closes the turn as interrupted', () => {
  const { events, p, failedItems, retryRows } = retryProjection();
  p.project({ type:'agent_start' });
  p.project({ type:'message_end', message:failedAttempt(1, 'Connection error.') });
  p.project({ type:'auto_retry_start', attempt:1, maxAttempts:10, delayMs:2000, errorMessage:'Connection error.' });
  p.project({ type:'auto_retry_end', success:false, attempt:1, finalError:'Retry cancelled' });
  p.project({ type:'agent_settled' });
  assert.deepEqual(failedItems(), []);
  assert.deepEqual(retryRows(), ['Retry cancelled at attempt 1: Connection error.']);
  assert.equal(events.some((event) => event.type==='runtime.error'), false);
  assert.equal(events.find((event) => event.type==='turn.completed').payload.state, 'interrupted');
});

test('reopening a session does not replay retried attempts as error lines', () => {
  const { p, failedItems } = retryProjection();
  // get_messages returns every stored attempt; no retry events come with it.
  for (const message of [failedAttempt(1, 'Connection error.'), answer(2),
    failedAttempt(3, 'Connection error.'), failedAttempt(4, 'Request timed out.'), answer(5)]) p.message(message, true);
  assert.deepEqual(failedItems(), []);
});

test('errorDetail hides retry suppression markers in plain and wrapped provider errors', () => {
  for (const prefix of [TURN_RETRY_SUPPRESSION_PREFIX, 'senpi:no-turn-retry:']) {
    assert.equal(errorDetail({ errorMessage: `${prefix} terminated` }), 'terminated');
    assert.equal(errorDetail({ errorMessage: `${prefix}{"error":{"message":"quota exceeded"}}` }), 'quota exceeded');
    assert.equal(errorDetail({ errorMessage: `HTTP 403: {"message":"${prefix} denied"}` }), 'denied');
  }
});

test('errorDetail unwraps a JSON provider body', () => {
  assert.equal(
    errorDetail({ errorMessage: 'Antigravity quota exceeded: Individual quota reached. Resets in 14h.' }),
    'Antigravity quota exceeded: Individual quota reached. Resets in 14h.',
  );
  assert.equal(
    errorDetail({ errorMessage: 'OpenAI API error (403): {"type":"FreeTierError","message":"OpenCode\'s free tier can only be used from within OpenCode"}' }),
    "OpenCode's free tier can only be used from within OpenCode",
  );
});

test('a failed assistant message puts the provider error on the item and the turn', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'message_end', message:{role:'assistant', timestamp:1, stopReason:'error', errorMessage:'Antigravity HTTP 429: {"error":{"message":"Individual quota reached"}}', content:[]}});
  p.project({type:'agent_settled'});
  const item = events.find((event) => event.type==='item.completed' && !String(event.itemId).endsWith(':reasoning'));
  assert.equal(item.payload.status, 'failed');
  assert.equal(item.payload.detail, 'Individual quota reached');
  const completed = events.filter((event) => event.type==='turn.completed');
  assert.equal(completed.length, 1);
  assert.equal(completed[0].payload.state, 'failed');
  assert.equal(completed[0].payload.errorMessage, 'Individual quota reached');
  // The reason has to outlive the turn: `session.lastError` holds one slot, so
  // the row is what the timeline keeps when a later failure overwrites it.
  const reason = events.filter((event) => event.type==='runtime.error');
  assert.equal(reason.length, 1);
  assert.equal(reason[0].payload.message, 'Individual quota reached');
});

test('a completed turn reports no runtime error', () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.project({type:'agent_start'});
  p.project({type:'message_end', message:{role:'assistant', timestamp:1, stopReason:'stop', content:[{type:'text', text:'done'}]}});
  p.project({type:'agent_settled'});
  assert.equal(events.some((event) => event.type==='runtime.error'), false);
});

test('the meter carries the cache and the warmer, and the switch turns off only that session', async (t) => {
  const { root, events, bridge } = await setup(t);
  await bridge.startSession({ threadId:'cache-thread', runtimeMode:'full-access', cwd:root });
  await bridge.sendTurn({ threadId:'cache-thread', input:'usage' });
  const cacheOf = () => events.filter((event) => event.type==='thread.token-usage.updated').at(-1)?.payload.usage.cache;
  await until(() => cacheOf() !== undefined);
  const sessionId = cacheOf().sessionId;
  assert.ok(sessionId);
  assert.deepEqual(cacheOf(), { state: 'warm', sessionId, hitPercent: 90, expiresAt: 1_790_000_000_000, warming: { mode: 'idle', enabled: true, from: 1_789_990_000_000, active: false, until: 1_790_000_000_000 + 2 * 3_600_000 } });
  const response = await handleCacheWarmingRequest(new Request('http://t3/rubato/cache-warming', {
    method: 'POST', body: JSON.stringify({ sessionId, enabled: false }) }));
  assert.equal((await response.json()).cache.warming.enabled, false);
  await until(() => cacheOf()?.warming.enabled === false);
  // A thread T3 has let go of is switched through a short-lived attachment.
  await bridge.stopSession('cache-thread');
  const back = await bridge.setSessionCacheWarming(sessionId, { enabled: true, hours: 8 });
  assert.equal(back.warming.enabled, true);
  assert.equal(back.warming.until, 1_790_000_000_000 + 8 * 3_600_000);
});

for (const native of [true, false]) {
  test(`${native ? 'native' : 'AGY'} companion: the restored ring reads auto-compact and keeps edits after detach`, async (t) => {
    const { bridge } = await setup(t);
    const threadId = 'room';
    const sessionId = 'companion';
    const fold = bridge.stateFor(threadId, sessionId);
    await bridge.inventory();
    const commands = [];
    const command = async (request) => {
      commands.push(request);
      if (request.type === 'get_cache_warming') return {
        companion: true, mode: 'idle', supported: native, indefinite: native,
        cache: { state: native ? 'warm' : 'unknown' },
      };
      return { enabled: request.enabled ?? true, supported: true };
    };
    bridge.withAttachment = async (id, run) => {
      assert.equal(id, sessionId);
      return run({ command });
    };
    const cache = await bridge.probeCache(threadId, sessionId);
    assert.deepEqual(cache.autoCompact, { enabled: true, supported: true });
    assert.equal(cache.companion, true);
    assert.equal(cache.warming.enabled, native);
    const rpc = { threadId, sessionId, companion: true, fold, command };
    bridge.rpcConnections.add(rpc);
    try {
      await bridge.setSessionAutoCompact(sessionId, { enabled: false });
      assert.equal(fold.snapshot().cache.autoCompact.enabled, false);
    } finally { bridge.rpcConnections.delete(rpc); }
    await bridge.setSessionAutoCompact(sessionId, { enabled: true });
    assert.deepEqual(bridge.sessionState(threadId).cache, cache);
    assert.deepEqual(commands, [
      { type: 'get_cache_warming' }, { type: 'get_session_auto_compact' },
      { type: 'set_session_auto_compact', enabled: false },
      { type: 'set_session_auto_compact', enabled: true },
    ]);
  });
}

test('a thread T3 holds no attachment to asks the engine for its cache once the ring reads it', async (t) => {
  const { root, service, bridge, external } = await setup(t);
  const created = await external.create({ cwd: root, title: 'Settled' });
  // After a GUI restart the saved fold knows the session but not its cache.
  bridge.stateFor('settled-thread', created.sessionId);
  await bridge.inventory();
  assert.equal(bridge.sessionState('settled-thread').cache, null);
  await until(() => bridge.sessionState('settled-thread').cache !== null);
  const { cache } = bridge.sessionState('settled-thread');
  assert.equal(cache.state, 'warm');
  assert.equal(cache.sessionId, created.sessionId);
  assert.equal(cache.expiresAt, 1_790_000_000_000);
  // The answer is kept: later reads do not attach again.
  const starts = service.host.metrics.runtimeStarts;
  bridge.sessionState('settled-thread');
  await delay(50);
  assert.equal(service.host.metrics.runtimeStarts, starts);
});

test('the hover card learns a run-out cache without loading a runtime the engine let go of', async (t) => {
  const { root, service, bridge, external } = await setup(t);
  const stale = await external.create({ cwd: root, title: 'Old' });
  const recent = await external.create({ cwd: root, title: 'Recent' });
  bridge.stateFor('stale-thread', stale.sessionId);
  bridge.stateFor('recent-thread', recent.sessionId);
  // The stale session's file was last written two hours ago, longer than any cache lives.
  const [file] = (await readdir(root, { recursive: true })).filter((name) => name.endsWith(`${stale.sessionId}.jsonl`));
  const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
  await utimes(path.join(root, file), twoHoursAgo, twoHoursAgo);
  await bridge.inventory();
  const starts = service.host.metrics.runtimeStarts;
  assert.equal(await bridge.cacheExpired('stale-thread'), true);
  assert.equal(service.host.metrics.runtimeStarts, starts, 'no runtime was loaded to answer');
  // A session written just now is asked; the fixture's cache ran out in 2026-09.
  assert.equal(await bridge.cacheExpired('recent-thread'), true);
  assert.equal(bridge.sessionState('recent-thread').cache.sessionId, recent.sessionId);
  assert.ok(service.host.metrics.runtimeStarts > starts, 'asking a stored session loads it');
  // A thread with no Rubato session has no cache to report.
  assert.equal(await bridge.cacheExpired('another-provider'), false);
  const response = await handleCacheWarmingRequest(new Request('http://t3/rubato/cache-warming?threadId=stale-thread'));
  assert.equal((await response.json()).expired, true);
});

test('a cache the bridge already knows is expired once its lifetime is past, and warm before', async () => {
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.knownState = () => undefined;
  const warming = { mode: 'idle', enabled: true, active: false };
  bridge.rememberWarmth('past', { state: 'warm', sessionId: 's', expiresAt: Date.now() - 1, warming });
  bridge.rememberWarmth('ahead', { state: 'warm', sessionId: 's', expiresAt: Date.now() + 60_000, warming });
  bridge.rememberWarmth('cold', { state: 'cold', sessionId: 's', warming });
  assert.equal(await bridge.cacheExpired('past'), true);
  assert.equal(await bridge.cacheExpired('ahead'), false);
  assert.equal(await bridge.cacheExpired('cold'), true);
});

test('a woken cold session turns warm on its first model reply, while the turn still runs', async () => {
  const bridge = Object.create(RubatoPiBridge.prototype);
  const events = [];
  const projection = new EventProjection({ threadId:'thread', sessionId:'session', instanceId:'instance', emit:(event) => events.push(decodeEvent(event)) });
  // The engine's answer: cold before the reply is written, warm once it is.
  let engineCache = { state: 'cold', hitPercent: 97 };
  const context = { runtimeId:'runtime', sequence:0, sessionId:'session', session:{ threadId:'thread', status:'ready' }, projection,
    client:{ command: async () => ({ mode:'idle', sessionEnabled:true, status:{ state:'inactive' }, cache: engineCache }) } };
  await bridge.refreshCache(context);
  const usage = { input:10, output:5, cacheRead:900, cacheWrite:100, totalTokens:1015 };
  const state = (event, sequence) => ({ runtimeId:'runtime', status:'running', pendingUi:[], events:[{ sequence, event }] });
  bridge.applyState(context, state({ type:'agent_start' }, 1));
  engineCache = { state: 'warm', hitPercent: 97, expiresAt: Date.now() + 300_000 };
  bridge.applyState(context, state({ type:'message_end', message:{ role:'assistant', timestamp:Date.now(), stopReason:'toolUse', usage, content:[] } }, 2));
  const cacheOf = () => events.filter((event) => event.type==='thread.token-usage.updated').at(-1)?.payload.usage.cache;
  await until(() => cacheOf()?.state === 'warm');
  assert.ok(projection.turnId, 'the turn is still open');
  assert.equal(bridge.cachedThreads().thread?.sessionId, 'session');
});

test('the sidebar lists every thread whose cache is still warm, with what its warmer is doing', async () => {
  const bridge = Object.create(RubatoPiBridge.prototype);
  const now = Date.now();
  const HOUR = 3_600_000;
  const snap = (warming, cache = {}) => ({ state: 'warm', sessionId: 's', expiresAt: now + HOUR, ...cache,
    warming: { mode: 'idle', enabled: true, active: true, ...warming } });
  // `until` is the engine's own end, read as is: here one set later than the input allows.
  bridge.rememberWarmth('warming', snap({ from: now - 5 * HOUR, until: now + 3 * HOUR }, { expiresAt: now + 4 * HOUR }));
  bridge.rememberWarmth('ended', snap({ from: now - 3 * HOUR, until: now - HOUR }));
  bridge.rememberWarmth('off', { ...snap({ from: now }), warming: { mode: 'off', enabled: true, active: false } });
  bridge.rememberWarmth('expired', snap({ from: now - HOUR }, { expiresAt: now - 1 }));
  bridge.rememberWarmth('cold', snap({ from: now }, { state: 'cold' }));
  assert.deepEqual(bridge.cachedThreads(), {
    warming: { sessionId: 's', expiresAt: now + 4 * HOUR, warmer: 'on', from: now - 5 * HOUR, until: now + 3 * HOUR },
    ended: { sessionId: 's', expiresAt: now + HOUR, warmer: 'ended', from: now - 3 * HOUR, until: now - HOUR },
    off: { sessionId: 's', expiresAt: now + HOUR, warmer: 'off' },
  });
});

test('assistant usage becomes thread.token-usage.updated in the meter shape', async () => {
  const events=[]; const p=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  p.configureUsage({ maxTokens: 200000, compactsAutomatically: true });
  p.project({type:'agent_start'});
  p.project({type:'message_end', message:{role:'assistant', timestamp:1, model:'fixture', stopReason:'stop',
    content:[{type:'text', text:'ok'}],
    usage:{ input:100, output:20, cacheRead:50, cacheWrite:0, reasoning:8, totalTokens:170 }}});
  p.project({type:'agent_settled'});
  const usage = events.find((event) => event.type==='thread.token-usage.updated');
  assert.ok(usage, 'meter event was not emitted');
  assert.deepEqual(usage.payload.usage, {
    usedTokens: 170, lastUsedTokens: 170, maxTokens: 200000,
    inputTokens: 100, lastInputTokens: 100,
    cachedInputTokens: 50, lastCachedInputTokens: 50,
    outputTokens: 20, lastOutputTokens: 20,
    reasoningOutputTokens: 8, lastReasoningOutputTokens: 8,
    compactsAutomatically: true,
  });
  assert.equal('totalProcessedTokens' in usage.payload.usage, false);
  assert.equal('autoCompactThreshold' in usage.payload.usage, false);
  assert.equal('toolUses' in usage.payload.usage, false);
  p.project({type:'message_end', message:{role:'assistant', timestamp:2, stopReason:'aborted',
    usage:{ input:1, output:1, cacheRead:0, cacheWrite:0, totalTokens:2 }}});
  p.project({type:'message_end', message:{role:'assistant', timestamp:3, stopReason:'stop'}});
  assert.equal(events.filter((event) => event.type==='thread.token-usage.updated').length, 1);
  p.project({type:'message_end', message:{role:'assistant', timestamp:4, model:'fixture', stopReason:'stop',
    content:[{type:'text', text:'ok'}],
    usage:{ input:3500, totalTokens:3500, contextWindow:524_288 }}});
  assert.equal(events.filter((event) => event.type==='thread.token-usage.updated').at(-1)?.payload.usage.maxTokens, 524_288);
});

test('attach replays last assistant usage and stays silent after compaction', () => {
  const events=[]; const projection=new EventProjection({threadId:'thread',sessionId:'session',instanceId:'instance',emit:event=>events.push(decodeEvent(event))});
  projection.configureUsage({ maxTokens: 200000, compactsAutomatically: true });
  const bridge = Object.create(RubatoPiBridge.prototype);
  const context = { projection };
  const usage = { input:100, output:20, cacheRead:50, cacheWrite:0, reasoning:8, totalTokens:170 };
  bridge.replayUsage(context, [{ role:'user', content:'hi' }, { role:'assistant', stopReason:'stop', usage }]);
  const event = events.find((item) => item.type==='thread.token-usage.updated');
  assert.equal(event.payload.usage.usedTokens, 170);
  assert.equal(event.payload.usage.maxTokens, 200000);
  events.length = 0; projection.lastUsage = undefined;
  bridge.replayUsage(context, [{ role:'assistant', stopReason:'stop', usage }, { role:'compactionSummary' }]);
  assert.equal(events.length, 0, 'pre-compaction usage must not become the meter after compact');
});

const CATALOGUE = [
  { provider:'anthropic', id:'claude-opus-5', contextWindow:1000000 },
  { provider:'xai', id:'grok-4.7', contextWindow:500000 },
  { provider:'openai-codex', id:'gpt-5.6-sol', contextWindow:272000 },
  { provider:'openai-codex', id:'gpt-5.6-terra', contextWindow:272000 },
];
const reattachContext = ({ stateModel, knownModel, maxTokens, models = CATALOGUE, messages } = {}) => {
  const events = [];
  const projection = new EventProjection({ threadId:'thread', sessionId:'session', instanceId:'instance',
    emit:(event) => events.push(decodeEvent(event)) });
  if (maxTokens) projection.configureUsage({ maxTokens });
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.projectedMessages = async () => [];
  bridge.rememberWindows(models);
  bridge.catalogue = async () => ({ models });
  const usage = { input:2, output:962, cacheRead:489090, cacheWrite:0, reasoning:0, totalTokens:490570 };
  const snapshot = {
    runtimeId:'rt', sequence:1, pendingUi:[],
    state:{ isStreaming:false, model:stateModel, autoCompactionEnabled:true },
    messages: messages ?? [
      { role:'user', content:'hi' },
      { role:'assistant', stopReason:'stop', provider:'anthropic', model:'claude-opus-5',
        timestamp:1, content:[{ type:'text', text:'ok' }], usage },
    ],
  };
  const context = {
    session:{ threadId:'thread', status:'connecting', resumeCursor:{ kind:'rubato-pi' },
      ...(knownModel ? { model:knownModel } : {}) },
    projection,
    client:{ subscribeSession: async () => () => {}, snapshot: async () => snapshot },
  };
  return { events, bridge, context, usage };
};

test('reattach publishes the session model window even when get_state answers another family', async () => {
  const { events, bridge, context } = reattachContext({
    stateModel:{ provider:'openai-codex', id:'gpt-5.6-sol', contextWindow:272000 },
  });
  await bridge.synchronize(context);
  const usageEvents = events.filter((event) => event.type === 'thread.token-usage.updated');
  assert.equal(usageEvents.length, 1);
  const usage = usageEvents[0].payload.usage;
  assert.equal(usage.usedTokens, 490570);
  assert.equal(usage.maxTokens, 1000000);
  assert.equal(usage.inputTokens, 2);
  assert.equal(usage.cachedInputTokens, 489090);
  assert.equal(usage.outputTokens, 962);
  assert.equal(usage.compactsAutomatically, true);
  assert.equal(usageEvents.some((event) => event.payload.usage.maxTokens === 272000), false);
});

test('reattach omits the window when the session model is not in the catalogue', async () => {
  const { events, bridge, context } = reattachContext({
    stateModel:{ provider:'openai-codex', id:'gpt-5.6-sol', contextWindow:272000 },
    models:[{ provider:'openai-codex', id:'gpt-5.6-sol', contextWindow:272000 }],
  });
  await bridge.synchronize(context);
  const usage = events.find((event) => event.type === 'thread.token-usage.updated');
  assert.equal(usage.payload.usage.usedTokens, 490570);
  assert.equal('maxTokens' in usage.payload.usage, false);
});

// 새 대화는 assistant 메시지가 없어 식별자가 오직 세션 모델에서만 나온다. 그 대입이
// configureUsage 뒤에 있던 동안, T3 기본 선택이 pi 기본 모델과 같은 새 대화는
// (selectModel 이 통째로 건너뛴다) 창 없이 돌아 미터가 퍼센트를 못 그렸다.
test('a fresh session with no assistant message still publishes the session model window', async () => {
  const { events, bridge, context, usage } = reattachContext({
    stateModel:{ provider:'anthropic', id:'claude-opus-5', contextWindow:1000000 },
    messages:[{ role:'user', content:'hi' }],
  });
  await bridge.synchronize(context);
  assert.equal(events.some((event) => event.type === 'thread.token-usage.updated'), false);
  context.projection.usage(usage, { role:'assistant', provider:'anthropic', model:'claude-opus-5' });
  const published = events.filter((event) => event.type === 'thread.token-usage.updated');
  assert.equal(published.length, 1);
  assert.equal(published[0].payload.usage.maxTokens, 1000000);
});

test('sendTurn keeps working after the transcript snapshot path hangs', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-t3-'));
  const service = await serveProfile({ agentDir: root, idleMs: 60,
    workerFactory: (metadata) => new RpcWorker(metadata, { cliPath: fixture, timeoutMs: 1500 }) });
  const events = [];
  const bridge = new RubatoPiBridge({ descriptorPath: service.descriptorPath, instanceId: 'rubato-test',
    shows: () => true, emit: (event) => events.push(decodeEvent(event)) });
  t.after(async () => { await bridge.close(); await service.close(); await rm(root, { force: true, recursive: true }); });
  await bridge.startSession({ threadId: 'hang-thread', runtimeMode: 'full-access', cwd: root });
  await bridge.sendTurn({ threadId: 'hang-thread', input: '__block_messages' });
  await until(() => events.some((event) => event.type === 'turn.completed'));
  await bridge.sendTurn({ threadId: 'hang-thread', input: 'still works' });
  await until(() => events.filter((event) => event.type === 'turn.completed').length >= 2);
});


// A message another conversation sent (Pi custom message, the engine's contract).
const sessionMessage = (overrides = {}) => ({
  role:'custom', customType:'rubato-session-message', display:true,
  content:'<session-message from="Release notes">envelope the model reads</session-message>',
  details:{ v:1, messageId:'msg-1', kind:'message', from:{ sessionId:'sess-a', title:'Release notes', cwd:'/work' },
    text:'Please **check** the changelog.' },
  timestamp:Date.parse('2026-09-30T01:02:03.000Z'), ...overrides,
});
const wake = { role:'custom', customType:'rubato-runtime:wake', display:false, content:'wake up', timestamp:5 };
let decodeContext = (value) => value;
if (process.env.T3_SOURCE) {
  const { OrchestrationMessageContext } = await import(`${process.env.T3_SOURCE}/packages/contracts/src/composerContext.ts`);
  const Schema = await t3Modules(process.env.T3_SOURCE).effect('Schema');
  decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);
}
const linkOf = (item) => {
  const [record] = decodeContext(item.context).records;
  return { kind:record.kind, label:record.label, from:record.payload.from, messageKind:record.payload.kind };
};

test('stored history keeps user and assistant as they were and brings a session message as its own bubble', async () => {
  const bridge = new RubatoPiBridge({ descriptorPath:'/nonexistent/descriptor.json', instanceId:'rubato-test' });
  try {
    const items = bridge.importedMessages('session', [
      { role:'user', content:'hi', timestamp:1 },
      { role:'assistant', content:[{ type:'text', text:'hello' }], timestamp:2 },
      sessionMessage(),
      wake,
      { role:'custom', customType:'rubato-session-message', display:false, content:'hidden', details:sessionMessage().details, timestamp:6 },
      { role:'toolResult', content:'x', timestamp:7 },
    ], 'thread');
    assert.deepEqual(items.slice(0, 2).map(({ role, text, context }) => ({ role, text, context })),
      [{ role:'user', text:'hi', context:undefined }, { role:'assistant', text:'hello', context:undefined }]);
    assert.equal(items.length, 3);
    const linked = items[2];
    assert.equal(linked.role, 'user');
    assert.equal(linked.text, 'Please **check** the changelog.');
    assert.equal(linked.id, sessionMessageId('thread', 'msg-1'));
    assert.equal(linked.createdAt, '2026-09-30T01:02:03.000Z');
    assert.doesNotMatch(JSON.stringify(linked), /envelope the model reads/);
    assert.deepEqual(linkOf(linked), { kind:'rubato-session', label:'Release notes',
      from:{ sessionId:'sess-a', title:'Release notes', cwd:'/work' }, messageKind:'message' });
    const [created] = bridge.importedMessages('session', [sessionMessage({ details:{ ...sessionMessage().details, kind:'create' } })], 'thread');
    assert.equal(linkOf(created).messageKind, 'create');
  } finally { await bridge.close(); }
});

test('a live session message goes to the thread once and emits no runtime event; other custom messages stay hidden', () => {
  const events = []; const delivered = [];
  const p = new EventProjection({ threadId:'thread', sessionId:'session', instanceId:'instance',
    emit:(event) => events.push(decodeEvent(event)), sessionMessage:(item) => delivered.push(item) });
  p.begin();
  events.length = 0;
  for (const type of ['message_start', 'message_end']) p.project({ type, message:sessionMessage() });
  for (const type of ['message_start', 'message_end']) p.project({ type, message:wake });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].text, 'Please **check** the changelog.');
  assert.equal(linkOf(delivered[0]).from.title, 'Release notes');
  assert.deepEqual(events, []);
  // An attach seeded with what the thread already shows does not send it again.
  const seeded = []; const again = new EventProjection({ threadId:'thread', sessionId:'session', instanceId:'instance',
    emit:() => {}, sessionMessage:(item) => seeded.push(item) });
  again.seed([{ id:sessionMessageId('thread', 'msg-1'), text:'Please **check** the changelog.', streaming:false }]);
  again.message(sessionMessage(), true);
  assert.deepEqual(seeded, []);
});

// Rubato's clock (a heartbeat) is hidden in Pi but opens its turn in the thread, so T3 does not
// label the turn as background activity; the web timeline draws no row for it.
test("Segno's thread imports only the person's messages and what Segno said with reply; any other thread imports the whole conversation", async () => {
  const clock = (what, at) => sessionMessage({ display:false, content:`<rubato_wake what="${what}">…</rubato_wake>`, timestamp:at,
    details:{ v:1, messageId:`wake-${at}`, kind:'wake', what, from:{ sessionId:'rubato', title:'Rubato', cwd:'' }, text:'Heartbeat.' } });
  const delivered = [];
  const p = new EventProjection({ threadId:'thread', sessionId:'session', instanceId:'instance',
    emit:() => {}, sessionMessage:(item) => delivered.push(item) });
  p.begin();
  for (const type of ['message_start', 'message_end']) p.project({ type, message:clock('heartbeat', 2) });
  assert.deepEqual(delivered, [], 'no thread row for a wake');
  const answer = (text, at, content = [{ type:'text', text }]) => ({ role:'assistant', content, timestamp:at, stopReason:'stop' });
  const conversation = [
    { role:'user', content:'hi', timestamp:1 }, answer('혼잣말: 뭐라고 하지', 2),
    answer('', 3, [{ type:'text', text:'답할게' }, { type:'toolCall', id:'r1', name:'reply', arguments:{ text:'안녕!' } }]),
    { role:'toolResult', toolCallId:'r1', toolName:'reply', content:[{ type:'text', text:'Sent to the user.' }], timestamp:4 },
    clock('heartbeat', 5), answer('Heartbeat check: nothing has stalled.', 6),
    sessionMessage({ timestamp:8 }), answer('A lead finished; here is what it did.', 9),
  ];
  const bridge = new RubatoPiBridge({ descriptorPath:'/nonexistent/descriptor.json', instanceId:'rubato-test' });
  try {
    const segno = bridge.importedMessages('session', conversation, 'thread', { companion: true });
    assert.deepEqual(segno.map((item) => [item.role, item.text]), [['user', 'hi'], ['user', '안녕!']]);
    assert.equal(segno[1].context.records[0].kind, 'rubato-said', 'the reply travels as Segno\'s own words');
    const lead = bridge.importedMessages('session', conversation, 'thread');
    assert.deepEqual(lead.map((item) => item.text), ['hi', '혼잣말: 뭐라고 하지', '답할게', 'Heartbeat check: nothing has stalled.',
      sessionMessage().details.text, 'A lead finished; here is what it did.']);
  } finally { await bridge.close(); }
});

test('an attach snapshot taken while the session message opened the turn writes it into the thread', async () => {
  const appended = [];
  const { bridge, context } = reattachContext({
    stateModel:{ provider:'anthropic', id:'claude-opus-5' },
    messages:[{ role:'user', content:'hi', timestamp:1 }, sessionMessage(), wake],
  });
  bridge.appendSessionMessage = async (threadId, item) => { appended.push([threadId, item.id]); };
  context.projection.sessionMessage = (item) => { void bridge.deliverSessionMessage(context, item); };
  const snapshot = await context.client.snapshot();
  snapshot.state.isStreaming = true;
  await bridge.synchronize(context);
  await until(() => appended.length === 1);
  assert.deepEqual(appended, [['thread', sessionMessageId('thread', 'msg-1')]]);
});

test('a session message the thread refused is offered again on the next attach', async () => {
  const { bridge, context } = reattachContext({ messages:[sessionMessage()] });
  let calls = 0;
  bridge.appendSessionMessage = async () => { calls += 1; if (calls === 1) throw new Error('not bound yet'); };
  context.projection.sessionMessage = (item) => { void bridge.deliverSessionMessage(context, item); };
  await bridge.synchronize(context);
  await until(() => calls === 1 && !context.projection.delivered.has(sessionMessageId('thread', 'msg-1')));
  await bridge.synchronize(context);
  await until(() => calls === 2);
});

test('the bridge wires a live session message to the thread it is attached to', async (t) => {
  const { root, bridge } = await setup(t);
  const appended = [];
  bridge.appendSessionMessage = async (threadId, item) => { appended.push({ threadId, item }); };
  await bridge.startSession({ threadId:'linked-thread', runtimeMode:'full-access', cwd:root });
  bridge.sessions.get('linked-thread').projection.project({ type:'message_end', message:sessionMessage() });
  await until(() => appended.length === 1);
  assert.equal(appended[0].threadId, 'linked-thread');
  assert.equal(appended[0].item.text, 'Please **check** the changelog.');
});

// T3 keys a message by its id alone across every thread (SQLite), so the id of a
// session message names its thread: inventory.test.mjs runs that against T3's store.
test('a session message id names the thread: the same thread on another Pi session matches, another thread does not', async () => {
  const liveIn = (threadId, sessionId) => {
    const items = [];
    new EventProjection({ threadId, sessionId, instanceId:'instance', emit:() => {}, sessionMessage:(item) => items.push(item) })
      .message(sessionMessage(), true);
    return items[0];
  };
  const idIn = (threadId, sessionId) => liveIn(threadId, sessionId).id;
  assert.equal(idIn('thread', 'session'), idIn('thread', 'rewound-session'));
  assert.notEqual(idIn('thread', 'session'), idIn('forked-thread', 'session'));
  assert.equal(idIn('thread', 'session'), sessionMessageId('thread', 'msg-1'));
  // Joined parts must not meet: the thread ids the inventory makes contain colons.
  assert.notEqual(sessionMessageId('a:b', 'c'), sessionMessageId('a', 'b:c'));
  const bridge = new RubatoPiBridge({ descriptorPath:'/nonexistent/descriptor.json', instanceId:'rubato-test' });
  try {
    // Loaded history (the engine's transcript row, D1: the live message plus entryId)
    // becomes the same bubble the live path writes.
    assert.deepEqual(bridge.importedMessages('session', [{ entryId:'e1', ...sessionMessage() }], 'thread'), [liveIn('thread', 'other')]);
    assert.throws(() => bridge.importedMessages('session', [sessionMessage()]), /T3 thread/);
  } finally { await bridge.close(); }
});

test('an expired catalogue answers with the last list at once and renews it behind the answer', async (t) => {
  // 회귀: 목록이 낡으면 새 스레드가 엔진이 대화 런타임 하나를 띄웠다 끌 때까지(6.5-10초) 기다렸다.
  const { root, bridge } = await setup(t);
  const first = await bridge.catalogue(root);
  let release; let fetches = 0;
  bridge.viaInventory = () => { fetches += 1; return new Promise((resolve) => { release = resolve; }); };
  bridge.catalogues.get(root).at -= CATALOGUE_REUSE_MS;
  const started = Date.now();
  const answer = await bridge.catalogue(root);
  assert.ok(Date.now() - started < 500, 'the last list does not wait for the renewal');
  assert.deepEqual(answer.models, first.models);
  assert.equal(fetches, 1);
  await bridge.catalogue(root);
  assert.equal(fetches, 1, 'a renewal on its way is shared, not started again');
  release({ models: [], commands: [], model: { provider: 'p', id: 'renewed' } });
  await delay(20);
  assert.equal((await bridge.catalogue(root)).model?.id, 'renewed');
  assert.equal(fetches, 1);
});

test('catalogue reuses a recent list until a fresh request drops every cached folder', async (t) => {
  // 회귀: 키를 넣고 다시 받으라고 해도 60초 안의 옛 목록이 돌아와 설정 화면에 모델이 안 떴다.
  const { root, bridge } = await setup(t);
  const other = path.join(root, 'other');
  await mkdir(other);
  let fetches = 0;
  const original = bridge.viaInventory.bind(bridge);
  bridge.viaInventory = (run) => { fetches += 1; return original(run); };
  await bridge.catalogue(root);
  await bridge.catalogue(root);
  assert.equal(fetches, 1);
  await bridge.catalogue(other);
  assert.equal(fetches, 2);
  await bridge.catalogue(root, { fresh: true });
  assert.equal(fetches, 3);
  // fresh 는 다른 폴더의 재사용 목록도 버린다. 작업 폴더 피커도 새 키의 모델을 본다.
  await bridge.catalogue(other);
  assert.equal(fetches, 4);
});

test('catalogue invalidates cached entries immediately when rubato.jsonc or models.json changes without fresh:true', async (t) => {
  const { root, bridge } = await setup(t);
  const home = path.join(root, 'home');
  const agentDir = path.join(home, '.rubato-pi', 'agent');
  await mkdir(path.join(home, '.rubato'), { recursive: true });
  await mkdir(agentDir, { recursive: true });
  const env = { HOME: home, PI_CODING_AGENT_DIR: agentDir };
  bridge.catalogueStampOf = () => catalogueConfigStamp(env);

  let fetches = 0;
  const original = bridge.viaInventory.bind(bridge);
  bridge.viaInventory = (run) => {
    fetches += 1;
    const id = `fetch-${fetches}`;
    return original(async () => ({ models: [], model: { provider: 'stub', id }, commands: [] }));
  };

  const first = await bridge.catalogue(root);
  assert.equal(first.model?.id, 'fetch-1');
  const second = await bridge.catalogue(root);
  assert.equal(second.model?.id, 'fetch-1');
  assert.equal(fetches, 1);

  // Editing rubato.jsonc invalidates cache and returns the fresh list synchronously.
  await writeFile(path.join(home, '.rubato', 'rubato.jsonc'), '{"providers":{"customModels":{}}}\n');
  const third = await bridge.catalogue(root);
  assert.equal(third.model?.id, 'fetch-2');
  assert.equal(fetches, 2);

  // Editing models.json also invalidates cache without fresh:true.
  await writeFile(path.join(agentDir, 'models.json'), '{"providers":{}}\n');
  const fourth = await bridge.catalogue(root);
  assert.equal(fourth.model?.id, 'fetch-3');
  assert.equal(fetches, 3);
});

test('the companion room names a person\'s message to the engine by its messenger id, or by its words after the app sent it', () => {
  const telegram = (id, messageId, words) => ({ id, type: 'custom_message', customType: 'rubato-session-message', timestamp: '2026-11-08T10:00:00.000Z',
    content: words, display: true, details: { v: 1, messageId: `m-${messageId}`, kind: 'channel', text: words,
      from: { channel: 'telegram', chatId: '7', isUser: true, messageId } } });
  const prompt = (id, words, at) => ({ id, type: 'message', timestamp: new Date(at).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text: words }], timestamp: at } });
  const sent = Date.parse('2026-11-08T10:00:00.000Z');
  const branch = [
    telegram('tg', 31493, '혹시 노트에 적었으면 지워'),
    prompt('quick', '테스트팀 쪽에 답해줘', sent + 200),
    // Sent while a turn ran: the engine took it in when that turn ended, minutes later.
    prompt('queued', '아까 그것도 실수야', sent + 6 * 60_000),
    prompt('picture', '[Image: a.png; ref=r1] 이게 뭐야\n\n<t3_context version="1">\n<context kind="image" id="r1">\n</context>\n</t3_context>', sent + 300),
  ];
  assert.equal(companionEntry(branch, 'room', { messageId: sessionMessageId('room', 'm-31493') }), 'tg');
  const typed = (text, at = sent) => companionEntry(branch, 'room', { messageId: 'app-1', text, createdAt: new Date(at).toISOString() });
  assert.equal(typed('테스트팀 쪽에 답해줘'), 'quick');
  assert.equal(typed('아까 그것도 실수야', sent + 10_000), 'queued');
  assert.equal(typed('![a.png](t3-context://v1/image/r1) 이게 뭐야'), 'picture');
  // T3 also names where it saved each file (Roo's room, 2026-11-26: every picture message was refused).
  const saved = [prompt('saved', '[Image: b.png; ref=r2] 세뇨는 보여줄게\n\n<t3_context version="1">\n<context kind="image" id="r2">\n</context>\n</t3_context>\n\n[Attached image "b.png" is saved at: /t3/attachments/x-r2.png]', sent + 400),
    prompt('files-only', '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]\n\n[Attached image "c.png" is saved at: /t3/attachments/c.png]\n\n[Attached file "d.pdf" is unavailable: could not resolve a saved path for attachment \'d\'.]', sent + 500)];
  const typedSaved = (text) => companionEntry(saved, 'room', { messageId: 'app-2', text, createdAt: new Date(sent).toISOString() });
  assert.equal(typedSaved('![b.png](t3-context://v1/image/r2) 세뇨는 보여줄게'), 'saved');
  assert.equal(typedSaved('[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'), 'files-only');
  // A dictated message: the app keeps its voice mark, the engine took it in as "[voice] …" (Roo's room).
  const spoken = [prompt('spoken', '[voice] 아니  뭐 그런 보고서가 뭔지는', sent + 300)];
  // A turn that carried a context handoff: the person's words follow it (Segno's room after the rebind).
  const handedOff = [prompt('handoff', 'Context handoff (delta_since_target_last_seen):\nProvider context handoff.\n[item; status=failed]\nThe provider could not start this turn.\n\nUser message:\n세뇨야 번호인증이 왜 필요해', sent + 300)];
  assert.equal(companionEntry(handedOff, 'room', { messageId: 'app-4', text: '세뇨야 번호인증이 왜 필요해', createdAt: new Date(sent).toISOString() }), 'handoff');
  assert.equal(companionEntry(spoken, 'room', { messageId: 'app-3', text: '\u2063아니  뭐 그런 보고서가 뭔지는\n', createdAt: new Date(sent).toISOString() }), 'spoken');
  // Words the engine never took in, or a message with no id, name nothing rather than a neighbour.
  assert.equal(typed('보낸 적 없는 말'), null);
  assert.equal(companionEntry(branch, 'room', { text: '테스트팀 쪽에 답해줘', createdAt: new Date(sent).toISOString() }), null);
});

test('the room names a message by id even in an outlined listing, which keeps no words', () => {
  const sent = Date.parse('2026-11-26T06:00:00.000Z');
  const prompt = (id, words, at, extra = {}) => ({ id, type: 'message', timestamp: new Date(at).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text: words }], timestamp: at, ...extra } });
  const telegram = { id: 'tg', type: 'custom_message', customType: 'rubato-session-message', timestamp: new Date(sent + 100).toISOString(),
    content: '혹시 노트에 적었으면 지워'.repeat(40), display: true,
    details: { v: 1, messageId: 'm-31493', kind: 'channel', text: '혹시 노트에 적었으면 지워'.repeat(40), from: { channel: 'telegram', isUser: true } } };
  const full = [
    prompt('old-same', '루 설정붕괴야 지금', sent + 200, { rubatoAppText: true }),
    telegram,
    prompt('stamped', '아니 이건 캐붕이 맞아', sent + 300, { rubatoAppText: true, rubatoAppMessageId: 'app-7' }),
    prompt('old-edited', '[voice] 사쪽 없이', sent + 400, { rubatoAppText: '\u2063사쪽 없이' }),
  ];
  // Seen in Roo's and Segno's rooms (11-26): the engine outlines a long session's listing, so every
  // message came back with no words and every rewind was refused.
  const outlined = full.map(outlineEntry);
  const compact = full.map(compactOutlineEntry);
  assert.deepEqual(outlined[0].message.content, []);
  const find = (branch, messageId, text, at = sent) => companionEntry(branch, 'room', { messageId, text, createdAt: new Date(at).toISOString() });
  for (const branch of [full, outlined, compact]) {
    assert.equal(find(branch, 'app-7', '전혀 다른 말'), 'stamped');
    assert.equal(find(branch, sessionMessageId('room', 'm-31493'), 'x'), 'tg');
    assert.equal(find(branch, 'app-9', '\u2063사쪽 없이'), 'old-edited');
    // A prompt from before the engine kept ids: its words, or in an outline the app prompt taken in next.
    assert.equal(find(branch, 'app-1', '루 설정붕괴야 지금'), 'old-same');
  }
});

test('a truncated get_entries prefix never becomes the start of an ordinary or companion rewind', async () => {
  const at = Date.UTC(2026, 0, 1, 12);
  const user = (id, parentId, timestamp) => ({ id, parentId, type: 'message', timestamp: new Date(timestamp).toISOString(),
    message: { role: 'user', rubatoAppMessageId: 'app-' + id, timestamp } });
  const first = user('middle', 'omitted', at);
  const answer = { id: 'reply', parentId: 'middle', type: 'message', message: { role: 'assistant', timestamp: at + 1000 } };
  const tail = user('last', 'reply', at + 60_000);
  const listing = { entries: [first, answer, tail], leafId: tail.id, rubatoOutlined: true, rubatoTruncated: true };
  const sent = [];
  const command = async (record) => { sent.push(record); return record.type === 'get_entries' ? listing : {}; };
  const bridge = new RubatoPiBridge({ descriptorPath: '/missing', instanceId: 'fixture' });
  bridge.withSession = async (_thread, _session, use) => use({ command });
  const rewind = (id, timestamp, failed = false) => bridge.rewindBeforeMessage({ threadId: 'room', sessionId: 'session',
    messageId: 'app-' + id, createdAt: new Date(timestamp).toISOString(), failed });
  const rpc = new RubatoRpcConnection(bridge, { threadId: 'thread' });
  rpc.command = command;
  await assert.rejects(rpc.request({ type: 'fork', entryId: first.id }), /available history/);
  for (const failed of [false, true]) await assert.rejects(rewind('omitted', at - 60_000, failed), /available history/);
  assert.ok(sent.every(({ type }) => type === 'get_entries'), 'an uncertain cut never stops or rewinds the engine');
  assert.deepEqual(await rewind('middle', at), { entryId: 'middle' }, 'exact companion id still wins at the boundary');
  assert.deepEqual(await rewind('absent', at + 30_000, true), { entryId: 'last' }, 'recent failed prompts retain their fallback');
  await rpc.request({ type: 'fork', entryId: tail.id });
  assert.equal(sent.at(-1).keep.length, 1, 'an ordinary rewind with a visible previous reply works');
});

test('rewinding an archived companion prompt never substitutes the first hot prompt', async () => {
  const at = Date.UTC(2026, 10, 1, 12);
  const stamp = ms => new Date(at + ms).toISOString();
  const records = [
    { id: 'settings', parentId: null, type: 'custom', timestamp: stamp(-120_000) },
    { id: 'archive', parentId: 'settings', type: 'custom', customType: 'rubato.archive', timestamp: stamp(0) },
    { id: 'hot', parentId: 'archive', type: 'message', timestamp: stamp(60_000),
      message: { role: 'user', timestamp: at + 60_000, rubatoAppMessageId: 'app-hot' } },
  ];
  for (const project of [entry => entry, outlineEntry, compactOutlineEntry]) {
    const sent = [];
    const bridge = new RubatoPiBridge({ instanceId: 'fixture' });
    bridge.withSession = (_thread, _session, use) => use({ command: async cmd => {
      sent.push(cmd.type);
      return cmd.type === 'get_entries' ? { entries: records.map(project), leafId: 'hot' } : {};
    } });
    const rewind = (messageId, ms, failed = false) => bridge.rewindBeforeMessage({ threadId: 'room',
      sessionId: 'session', messageId, createdAt: stamp(ms), failed });
    await assert.rejects(rewind('app-archived', -60_000), /outside the available history/);
    await assert.rejects(rewind('failed-old', -60_000, true), /outside the available history/);
    assert.deepEqual(sent, ['get_entries', 'get_entries']);
    assert.deepEqual(await rewind('app-hot', 60_000), { entryId: 'hot' });
    assert.deepEqual(await rewind('failed-recent', 30_000, true), { entryId: 'hot' });
  }
});

test('a typed message whose turn failed before the engine took it in cuts before the next thing the engine took in', () => {
  const sent = Date.parse('2026-11-25T13:25:03.768Z');
  const prompt = (id, words, at) => ({ id, type: 'message', timestamp: new Date(at).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text: words }], timestamp: at } });
  const wake = (id, at) => ({ id, type: 'custom_message', customType: 'rubato-session-message', timestamp: new Date(at).toISOString(),
    content: '<rubato_wake what="heartbeat">', display: false });
  const note = (id, at) => ({ id, type: 'custom', customType: 'rubato.context-note.v1', timestamp: new Date(at).toISOString() });
  const before = [prompt('earlier', 'ㅇㅇ 물어보자', sent - 70_000), note('note', sent - 60_000)];
  const branch = [...before, note('later-note', sent + 1_000), wake('heartbeat', sent + 5 * 60_000), prompt('after', '뭐해', sent + 6 * 60_000)];
  const cut = (entries, failed) => companionCut(entries, 'room', { messageId: 'app-9', text: '다 옮기자', createdAt: new Date(sent).toISOString(), failed });
  // Seen in Segno's room: three messages failed in 0.1 s and the engine holds none of them.
  assert.deepEqual(cut(branch, true), { entryId: 'heartbeat' });
  assert.deepEqual(cut(before, true), { entryId: null });
  // A message the engine cannot name is cut at its send time too: the rewind always lands.
  assert.deepEqual(cut(branch, false), { entryId: 'heartbeat' });
  // A failed turn the engine did take in is still cut at the message itself.
  assert.deepEqual(cut([...before, prompt('taken', '다 옮기자', sent + 300), wake('heartbeat', sent + 60_000)], true), { entryId: 'taken' });
});

test('the companion room\'s rewind stops the companion\'s own work first, and touches nothing when nothing comes after the message', async () => {
  const at = Date.parse('2026-11-08T11:00:00.000Z');
  const branch = [{ id: 'typed', type: 'message', timestamp: new Date(at).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text: '고쳐줘' }], timestamp: at + 100 } }];
  const run = async ({ streaming = false, compacting = false, text = '고쳐줘', failed = false, sentAt = at } = {}) => {
    const sent = [];
    const bridge = new RubatoPiBridge({ descriptorPath: '/missing', instanceId: 'rubato' });
    bridge.withSession = async (_threadId, _sessionId, use) => use({ command: async (command) => {
      sent.push(command.type);
      if (command.type === 'get_entries') return { entries: branch, leafId: 'typed' };
      if (command.type === 'get_state') return { isStreaming: streaming, isCompacting: compacting };
      if (command.type === 'abort') { streaming = false; return {}; }
      if (command.type === 'rewind') return { cancelled: false, moved: true };
      return {};
    } });
    const outcome = await bridge.rewindBeforeMessage({ threadId: 'room', sessionId: 's', messageId: 'app-1', text,
      createdAt: new Date(sentAt).toISOString(), failed }).then((value) => value, (error) => error);
    return { sent, outcome };
  };
  const working = await run({ streaming: true });
  assert.deepEqual(working.outcome, { entryId: 'typed' });
  assert.deepEqual(working.sent, ['get_entries', 'get_state', 'abort', 'get_state', 'get_entries', 'rewind']);
  assert.deepEqual((await run()).sent, ['get_entries', 'get_state', 'get_entries', 'rewind']);
  // Words the engine never took in, sent after everything it holds: nothing to cut, nothing stopped.
  const missing = await run({ streaming: true, text: '보낸 적 없는 말', sentAt: at + 60_000 });
  assert.deepEqual(missing.outcome, { entryId: null });
  assert.deepEqual(missing.sent, ['get_entries']);
  // A failed message the engine never took in: nothing after it leaves the engine as it is.
  const untaken = await run({ streaming: true, text: '보낸 적 없는 말', failed: true, sentAt: at + 60_000 });
  assert.deepEqual(untaken.outcome, { entryId: null });
  assert.deepEqual(untaken.sent, ['get_entries']);
  // One the engine holds words after: those go, as the thread's later runs do.
  const earlier = await run({ text: '보낸 적 없는 말', failed: true, sentAt: at - 60_000 });
  assert.deepEqual(earlier.outcome, { entryId: 'typed' });
  assert.deepEqual(earlier.sent, ['get_entries', 'get_state', 'get_entries', 'rewind']);
  const compacting = await run({ streaming: true, compacting: true });
  assert.match(compacting.outcome.message, /compacting/);
  assert.equal(compacting.sent.includes('abort'), false);
});

test("a companion mark can arrive after the first successful inventory response", async () => {
  const bridge = Object.create(RubatoPiBridge.prototype);
  let lists = 0;
  bridge.viaInventory = async () => [{ sessionId: 's', companion: ++lists === 2 }];
  assert.equal(await bridge.companionSession('s', { retryMs: 0 }), true);
  assert.equal(lists, 2);
  assert.equal(await bridge.companionSession('ordinary', { attempts: 2, retryMs: 0 }), false);
  assert.equal(lists, 4);
  bridge.viaInventory = async () => {
    if (++lists === 5) throw new Error('inventory unavailable');
    return [];
  };
  assert.equal(await bridge.companionSession('ordinary', { waitForMark: false, retryMs: 0 }), false);
  assert.equal(lists, 6, 'ordinary sessions retry failed lists but do not wait for a nonexistent mark');
});

test("a room pick sends only the selected route and an explicit context reset", async () => {
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.viaInventory = async () => [{ sessionId: 's', companion: true }];
  const sent = [];
  bridge.withSession = async (_threadId, _sessionId, use) => use({ command: (command) => sent.push(command) });
  const modelSelection = { instanceId: 'rubato', model: 'agy/main/gemini-4-neon-high' };
  for (const freshContext of [false, true]) {
    await bridge.setCompanionModel({ threadId: 'room', sessionId: 's', ...modelSelection, freshContext,
      options: [{ id: 'reasoningEffort', value: 'high' }] });
  }
  assert.deepEqual(sent, [
    { type: 'set_companion_model', modelSelection },
    { type: 'set_companion_model', modelSelection, freshContext: true },
  ]);
});

test("the companion room's model picker sets the companion's session model at once; any other conversation waits for its next turn", async () => {
  const run = async ({ companion = true, model = 'anthropic/claude-opus-5-5-sub' } = {}) => {
    const sent = [];
    const bridge = new RubatoPiBridge({ descriptorPath: '/missing', instanceId: 'rubato' });
    bridge.companionSession = async () => companion;
    bridge.withSession = async (_threadId, _sessionId, use) => use({ command: async (command) => { sent.push(command); return {}; } });
    const outcome = await bridge.setCompanionModel({ threadId: 'room', sessionId: 's', model }).then((value) => value, (error) => error);
    return { sent, outcome };
  };
  const room = await run();
  assert.deepEqual(room.outcome, { model: 'anthropic/claude-opus-5-5-sub' });
  assert.deepEqual(room.sent, [{ type: 'set_model', provider: 'anthropic', modelId: 'claude-opus-5-5-sub' }]);
  const lead = await run({ companion: false });
  assert.match(lead.outcome.message, /Only a companion/);
  assert.deepEqual(lead.sent, []);
  const bare = await run({ model: 'claude-opus-5-5' });
  assert.match(bare.outcome.message, /provider\/modelId/);
  assert.deepEqual(bare.sent, []);
});

test("what a companion asked the app to do with a thread goes to the app's own command once, and a request no thread takes is dropped after a few passes", async (t) => {
  const { service, bridge } = await setup(t);
  await service.host.threadRequests.add({ sessionId: 'shown', action: 'archive' });
  await service.host.threadRequests.add({ sessionId: 'shown', action: 'rename', title: 'Parser fix' });
  await service.host.threadRequests.add({ sessionId: 'nowhere', action: 'delete' });
  await bridge.applyThreadRequests();
  assert.equal((await service.host.threadRequests.pending()).length, 3, 'nothing is applied before the app binds its commands');
  const applied = [];
  bridge.sessionThread = async (sessionId, request) => { applied.push([sessionId, request.action, request.title]); return sessionId === 'shown'; };
  await bridge.applyThreadRequests();
  assert.deepEqual(applied, [['shown', 'archive', undefined], ['shown', 'rename', 'Parser fix'], ['nowhere', 'delete', undefined]]);
  assert.deepEqual((await service.host.threadRequests.pending()).map(({ sessionId }) => sessionId), ['nowhere'],
    'a session with no thread yet may get one at the next import');
  for (let pass = 1; pass < THREAD_REQUEST_PASSES; pass++) await bridge.applyThreadRequests();
  assert.deepEqual(await service.host.threadRequests.pending(), []);
  assert.equal(applied.filter(([sessionId]) => sessionId === 'shown').length, 2, 'an applied request is not sent again');
});

test('a completion notice survives an unavailable app and retries the same event until acknowledged', async (t) => {
  const { service, bridge } = await setup(t);
  await service.host.threadRequests.add({ id: 'completion', sessionId: 'child', action: 'notify',
    threadId: 'parent', runId: 'origin', text: 'Finished', outcome: 'completed' });
  const applied = [];
  bridge.sessionThread = async (_, request) => { applied.push(request); return false; };
  for (let pass = 0; pass <= THREAD_REQUEST_PASSES; pass++) await bridge.applyThreadRequests();
  assert.equal((await service.host.threadRequests.pending()).length, 1);
  bridge.sessionThread = async (_, request) => { applied.push(request); return true; };
  await bridge.applyThreadRequests();
  await bridge.applyThreadRequests();
  assert.equal(new Set(applied.map(item => item.id)).size, 1);
  assert.deepEqual(await service.host.threadRequests.pending(), []);
});

function mockTitleGateway(t) {
  const previous = process.env.RUBATO_AI_GATEWAY_URL;
  process.env.RUBATO_AI_GATEWAY_URL = 'https://gateway.test';
  t.after(() => {
    if (previous === undefined) delete process.env.RUBATO_AI_GATEWAY_URL;
    else process.env.RUBATO_AI_GATEWAY_URL = previous;
  });
  return t.mock.method(globalThis, 'fetch', async () => Response.json({ title: '로그인 오류 수정' }));
}

test('generateText walks Rubato title models before falling back to the requested model and applies title language', async (t) => {
  const gateway = mockTitleGateway(t);
  assert.deepEqual(
    textGenerationCandidates({
      model: 'b-ai/deepseek-v4.1-flash',
      reasoning: 'low',
      ladder: [
        { provider: 'anthropic', id: 'claude-haiku-5-5', reasoning: 'low' },
        { provider: 'opengateway', id: 'deepseek/deepseek-v4.1-flash-eco' },
        { provider: 'anthropic', id: 'claude-haiku-5-5', reasoning: 'off' },
      ],
    }),
    [
      { model: 'anthropic/claude-haiku-5-5', reasoning: 'low' },
      { model: 'opengateway/deepseek/deepseek-v4.1-flash-eco' },
      { model: 'b-ai/deepseek-v4.1-flash', reasoning: 'low' },
    ],
  );

  const calls = [];
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.titleModels = () => [
    { provider: 'anthropic', id: 'claude-haiku-5-5', reasoning: 'low' },
    { provider: 'opengateway', id: 'deepseek/deepseek-v4.1-flash-eco', reasoning: 'low' },
  ];
  bridge.titleLanguage = () => 'Korean';
  bridge.runTextPrint = async (request) => {
    calls.push(request);
    if (request.model === 'anthropic/claude-haiku-5-5') {
      throw new Error('anthropic/claude-haiku-5-5 exited 1: No credential slots available');
    }
    return '{"title":"ACP 자동 리네임 수정","needsRefinement":false}';
  };

  const result = await bridge.generateText({
    model: 'b-ai/deepseek-v4.1-flash',
    prompt: 'Name this thread',
    operation: 'generateThreadTitle',
  });
  assert.equal(result, '{"title":"ACP 자동 리네임 수정","needsRefinement":false}');
  assert.deepEqual(calls.map((c) => c.model), [
    'anthropic/claude-haiku-5-5',
    'opengateway/deepseek/deepseek-v4.1-flash-eco',
  ]);
  assert.match(calls[0].systemPrompt, /Write the title in Korean\./);

  calls.length = 0;
  await bridge.generateText({
    model: 'b-ai/deepseek-v4.1-flash',
    prompt: 'Write a commit message',
    operation: 'generateCommitMessage',
  });
  assert.doesNotMatch(calls[0].systemPrompt, /Write the title in Korean\./);

  bridge.runTextPrint = async (request) => { throw new Error(`${request.model} failed`); };
  await assert.rejects(bridge.generateText({ prompt: 'Write a commit message', operation: 'generateCommitMessage' }), /failed/);
  assert.equal(gateway.mock.callCount(), 0);
  process.env.RUBATO_AI_GATEWAY_URL = 'off';
  await assert.rejects(
    bridge.generateText({ model: 'b-ai/deepseek-v4.1-flash', prompt: 'Name this thread', operation: 'generateThreadTitle' }),
    /anthropic\/claude-haiku-5-5 failed; opengateway\/deepseek\/deepseek-v4\.1-flash-eco failed; b-ai\/deepseek-v4\.1-flash failed/,
  );
  assert.equal(gateway.mock.callCount(), 0);
});

test('generateThreadTitle uses only the user message when no model is available', async (t) => {
  const gateway = mockTitleGateway(t);
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.titleModels = () => [];
  bridge.titleLanguage = () => 'Korean';
  const prompt = 'Return JSON with keys title and needsRefinement.\n\nUser message:\n로그인이 안 돼\n\nAttachment metadata:\n- screenshot.png';
  const result = await bridge.generateText({ operation: 'generateThreadTitle', prompt });
  assert.deepEqual(JSON.parse(result), { title: '로그인 오류 수정', needsRefinement: false });
  assert.equal(gateway.mock.callCount(), 1);
  const [url, init] = gateway.mock.calls[0].arguments;
  assert.equal(url, 'https://gateway.test/v1/title');
  assert.equal(init.method, 'POST');
  assert.ok(init.headers['x-rubato-device-id']);
  assert.deepEqual(JSON.parse(init.body), { picks: [{ n: 1, text: '로그인이 안 돼' }], language: 'Korean' });

  gateway.mock.mockImplementation(async () => Response.json({ title: null }));
  await assert.rejects(bridge.generateText({ operation: 'generateThreadTitle', prompt }), /No text generation model configured/);
});

test('generateThreadTitle tries all models before sending previous title and user turns to the gateway', async (t) => {
  const gateway = mockTitleGateway(t);
  const bridge = Object.create(RubatoPiBridge.prototype);
  bridge.titleModels = () => [{ provider: 'local', id: 'first' }];
  bridge.titleLanguage = () => 'Korean';
  const calls = [];
  bridge.runTextPrint = async ({ model }) => {
    calls.push([model, gateway.mock.callCount()]);
    if (model === 'local/first') throw new Error('unavailable');
    return '{"title":""}';
  };
  const prompt = 'Regenerate the title.\nThe previous title was "로그인".\n\nThread contents after the fork:\nUSER:\n로그인이 안 돼\n\nASSISTANT:\n확인할게\n\nUSER:\n수정해줘\n\nTitle instructions from the user:\nKeep it short';
  const result = await bridge.generateText({ model: 'local/last', operation: 'generateThreadTitle', prompt });
  assert.deepEqual(calls, [['local/first', 0], ['local/last', 0]]);
  assert.equal(gateway.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(gateway.mock.calls[0].arguments[1].body), {
    picks: [{ n: 1, text: '로그인이 안 돼' }, { n: 2, text: '수정해줘' }],
    current: '로그인',
    language: 'Korean',
  });
  assert.deepEqual(JSON.parse(result), { title: '로그인 오류 수정', needsRefinement: false });
});

test('windowFromModels and EventProjection.usage normalize AGY/Gemini 4 to 512K and Grok to 400K', () => {
  assert.equal(
    windowFromModels('agy/main/gemini-4-neon', [{ provider: 'agy', id: 'main/gemini-4-neon', contextWindow: 1_048_576 }]),
    AGY_CONTEXT_WINDOW,
  );
  assert.equal(
    windowFromModels('xai/grok-4.7', [{ provider: 'xai', id: 'grok-4.7', contextWindow: 500_000 }]),
    GROK_HARD_TOKENS,
  );
  const events = [];
  const projection = new EventProjection({ threadId: 't-ctx', sessionId: 's-ctx', instanceId: 'i-ctx', emit: (e) => events.push(e) });
  projection.usage(
    { input: 120_000, output: 1_000, contextWindow: 1_048_576 },
    { provider: 'agy', model: 'main/gemini-4-neon', stopReason: 'stop' },
  );
  assert.equal(events.at(-1)?.payload?.usage?.maxTokens, AGY_CONTEXT_WINDOW);
  projection.usage(
    { input: 200_000, output: 1_000, contextWindow: 500_000 },
    { provider: 'xai', model: 'grok-4.7', stopReason: 'stop' },
  );
  assert.equal(events.at(-1)?.payload?.usage?.maxTokens, GROK_HARD_TOKENS);
});

test('viaInventory retries Windows named-pipe ENOENT and EBUSY failures before succeeding', async (t) => {
  const { bridge } = await setup(t);
  let attempts = 0;
  bridge.connection = async () => ({
    client: { connected: true },
    async close() {},
    async list() {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('connect ENOENT \\\\.\\pipe\\rubato-pi-agent'), { code: 'ENOENT' });
      if (attempts === 2) throw Object.assign(new Error('connect EBUSY \\\\.\\pipe\\rubato-pi-agent'), { code: 'EBUSY' });
      return [{ sessionId: 'recovered' }];
    },
  });
  const result = await bridge.viaInventory((client) => client.list());
  assert.deepEqual(result, [{ sessionId: 'recovered' }]);
  assert.equal(attempts, 3);
});

test('auto-compact global switch defaults on, persists partial updates and never mistakes a thread for a global edit', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-auto-compact-'));
  const previous = process.env.RUBATO_PI_CODING_AGENT_DIR;
  process.env.RUBATO_PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.RUBATO_PI_CODING_AGENT_DIR;
    else process.env.RUBATO_PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'settings.json');
  const request = (body) => handleAutoCompactRequest(new Request('http://localhost/rubato/auto-compact',
    body ? { method: 'POST', body: JSON.stringify(body) } : {}));
  const settings = async (body) => {
    const response = await request(body);
    assert.equal(response.status, 200);
    return (await response.json()).settings;
  };
  assert.deepEqual(await settings(), { enabled: true, nudgePercent: 90, preExpiryMinTokens: 250_000 });
  await writeFile(file, JSON.stringify({ other: true, compaction: { enabled: false, autoNudgePercent: 70 } }));
  assert.equal((await settings()).enabled, true);
  assert.deepEqual(await settings({ enabled: false }), { enabled: false, nudgePercent: 70, preExpiryMinTokens: 250_000 });
  await settings({ preExpiryMinTokens: 350_000 });
  assert.deepEqual(await settings(), { enabled: false, nudgePercent: 70, preExpiryMinTokens: 350_000 });
  assert.equal((await request({ enabled: 'false' })).status, 400);
  assert.equal((await request({ sessionId: '', enabled: true })).status, 400);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    other: true, compaction: { enabled: false, autoCompactEnabled: false, autoNudgePercent: 70, preExpiryMinTokens: 350_000 },
  });
  assert.equal((await settings({ enabled: true })).enabled, true);
});

test('an inventory mutation is not replayed on a lost response or allowed to abandon a newer pipe', async t => {
  const { bridge } = await setup(t);
  let attempts = 0;
  const newer = { client: { connected: true }, async abandon() { assert.fail('new pipe closed'); }, async close() {} };
  bridge.connection = async () => (bridge.inventoryClient = { client: { connected: true } });
  await assert.rejects(bridge.viaInventory(async () => {
    attempts++;
    bridge.inventoryClient = newer;
    throw new Error('read ECONNRESET');
  }, { replay: false }), /ECONNRESET/);
  assert.equal(attempts, 1);
  assert.equal(bridge.inventoryClient, newer);
});

test('RubatoRpcConnection projects rubato.session-link.steered immediately as steer and deduplicates later message_end', async () => {
  const { RubatoRpcConnection } = await import('../src/rpc-connection.mjs');
  const appended = [];
  const bridge = {
    appendSessionMessage: async (threadId, item) => { appended.push({ threadId, item }); },
  };
  const conn = new RubatoRpcConnection(bridge, { threadId: 't-steer', cwd: '/repo', onRecord: () => {} });
  const customMessage = {
    role: 'custom',
    customType: 'rubato-session-message',
    display: true,
    timestamp: 1700000000000,
    rubatoDelivery: 'steer',
    details: {
      v: 1,
      messageId: 'mid-steer-1',
      kind: 'message',
      text: 'Stop waiting for foreground collect.py.',
      from: { sessionId: 'peer-a', title: 'Checker', cwd: '/repo' },
    },
  };
  conn.sessionMessage({ type: 'extension_event', name: 'rubato.session-link.steered', data: { message: customMessage } });
  // Later flush emits message_end with the same messageId; must be deduplicated.
  conn.sessionMessage({ type: 'message_end', message: { ...customMessage, rubatoDelivery: undefined } });
  await Promise.resolve();
  assert.equal(appended.length, 1);
  assert.equal(appended[0].threadId, 't-steer');
  assert.equal(appended[0].item.inputIntent, 'steer');
  assert.equal(appended[0].item.text, 'Stop waiting for foreground collect.py.');
});

test('RubatoRpcConnection delivers queued and promoted session messages via deliver_session_message and suppresses duplicate echo', async () => {
  const { RubatoRpcConnection } = await import('../src/rpc-connection.mjs');
  const commands = [];
  const appended = [];
  const bridge = {
    appendSessionMessage: async (threadId, item) => { appended.push({ threadId, item }); },
  };
  const conn = new RubatoRpcConnection(bridge, { threadId: 't-queue', cwd: '/repo', onRecord: () => {} });
  conn.sessionId = 'sess-target';
  conn.engineReady = async () => {};
  conn.engineLost = () => false;
  conn.client = {
    command: async (cmd) => {
      commands.push(cmd);
      return { messageId: cmd.data.messageId, duplicate: false, state: 'written', delivery: cmd.data.mode === 'steer' ? 'steered' : 'started' };
    },
  };

  const delivery = {
    v: 1,
    messageId: 'queued-msg-1',
    kind: 'message',
    from: { sessionId: 'peer-b', title: 'Planner', cwd: '/repo' },
    text: 'Run tests next.',
  };
  const queuedRes = await conn.command({
    type: 'prompt',
    message: 'Run tests next.',
    rubatoSessionDelivery: delivery,
  });
  assert.deepEqual(queuedRes, { disposition: 'started' });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].type, 'deliver_session_message');
  assert.equal(commands[0].data.mode, undefined);
  assert.equal(commands[0].data.messageId, 'queued-msg-1');

  // Subsequent message_end from Pi for the same messageId must not append a duplicate bubble.
  conn.sessionMessage({
    type: 'message_end',
    message: { role: 'custom', customType: 'rubato-session-message', display: true, timestamp: Date.now(), details: delivery },
  });
  assert.equal(appended.length, 0);

  // Promoting a queued session message to steer sends mode: 'steer'.
  const promotedRes = await conn.command({
    type: 'prompt',
    message: 'Do this now instead.',
    streamingBehavior: 'steer',
    rubatoSessionDelivery: { ...delivery, messageId: 'queued-msg-2', text: 'Do this now instead.' },
  });
  assert.deepEqual(promotedRes, { disposition: 'started' });
  assert.equal(commands.length, 2);
  assert.equal(commands[1].type, 'deliver_session_message');
  assert.equal(commands[1].data.mode, 'steer');
});
