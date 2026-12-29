import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { encodeBootstrap, initialWindow } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { BYTE_NUDGE_TEXT, NUDGE_TEXT, REMINDER_TEXT, reminderMessage } from '../../rubato-pi/src/context-notes/reminder.mjs';
import { CONTEXT_NOTES_TOOL_NAMES } from '../../rubato-pi/src/context-notes/tools.mjs';
import {
  COMPANION_AGY_SESSION_ENTRY,
  COMPANION_ALWAYS_LOAD,
  EmptyAgyModelCatalogError,
  HYDROGEN,
  IN_FLIGHT_CONTEXT_USAGE,
  SESSION_ALWAYS_LOAD,
  acpModelSelection,
  createCompanionAgyProvider,
  getDefaultSpeedStore,
  isContextNotesReminderMessage,
  isAbsoluteReadPath,
  listConfiguredAgyAccounts,
  listConfiguredAgyModels,
  openCompanionAgy,
  prepareAgyAppDataSlot,
  resolveAgyAlwaysLoad,
  resolveCompanionAgy,
  sameReadPath,
  sameReadTarget,
  transcriptPrompt,
} from '../src/companion-agy.mjs';
import {
  AGY_RESTORE_ERROR,
  acceptNativeModelResponse,
  createOrdinaryAgyDispatcher,
  mergeAvailableAgyModels,
  normalizeCompanionAgySelection,
  parseOrdinaryAgyModel,
} from '../src/hosted-runtime.mjs';
import { scheduledAgy } from '../src/scheduled-agy.mjs';
import { installModelGuideRuntime, MODEL_GUIDE_REFRESH_BLOCK } from '../../pi-runtime/features/session-link/model-guide-runtime.mjs';

test('scheduled, ordinary and companion AGY accept the same supported Gemini and Claude 5.5 slugs as discovery', () => {
  for (const model of ['gemini-3.8-flash', 'gemini-2.5-pro', 'gemini-helium', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5-high', 'claude-sonnet-5-5-medium']) {
    const selection = scheduledAgy(`agy/work/${model}`);
    assert.equal(selection.model, model);
    assert.equal(scheduledAgy(`rubato-agy-cli/work/${model}`).model, model);
    assert.deepEqual(parseOrdinaryAgyModel('agy', `work/${model}`).selection, selection);
    assert.deepEqual(normalizeCompanionAgySelection({ instanceId: 'rubato', model: `agy/work/${model}` }), selection);
  }
  for (const base of ['claude-opus-5-5', 'claude-sonnet-5-5']) {
    const session = { configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }, { value: base }] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: ['low', 'medium', 'high'].map(value => ({ value })) },
    ] };
    assert.deepEqual(acpModelSelection(session, `${base}-medium`, { thinking: null }), {
      model: base, current: 'gemini-4-neon', config: session.configOptions[0], effort: 'medium',
    });
    assert.deepEqual(acpModelSelection(session, base, undefined, 'low'), {
      model: base, current: 'gemini-4-neon', config: session.configOptions[0], effort: 'low',
    });
  }
  assert.throws(() => scheduledAgy('agy/work/gemini-foo'), /Invalid/);
  assert.throws(() => scheduledAgy('agy/work/claude-opus-4-6'), /Invalid/);
  assert.throws(() => scheduledAgy('agy/work/claude-opus-5-6'), /Invalid/);
  for (const route of [
    'agy/claude-opus-5-5',
    'agy/main/claude-opus-5-5',
    'agy/sub/claude-sonnet-5-5',
    'rubato-agy-profile/work/claude-opus-5-5',
  ]) {
    for (const effort of ['low', 'medium', 'high', null, undefined]) {
      assert.equal(scheduledAgy(route, effort).thinking, effort ?? null);
    }
    for (const bad of ['xhigh', 'max', 'minimal', 'off']) {
      assert.throws(() => scheduledAgy(route, bad), /Invalid scheduled Antigravity effort/);
    }
  }
  for (const suffixed of ['agy/main/claude-opus-5-5-xhigh', 'agy/sub/claude-sonnet-5-5-max', 'agy/claude-opus-5-5-minimal']) {
    assert.throws(() => scheduledAgy(suffixed), /Invalid scheduled Antigravity selection/);
  }
});

function makeSessionManager(id = 'ordinary-session') {
  let sessionId = id;
  const entries = [];
  let branch = [];
  let seq = 0;
  const append = (entry) => {
    const record = { ...entry, id: `entry-${++seq}` };
    entries.push(record);
    branch.push(record);
    return record.id;
  };
  return {
    getSessionId: () => sessionId,
    getEntries: () => entries,
    getBranch: () => branch,
    appendCustomEntry: (customType, data) => append({ type: 'custom', customType, data }),
    addUser: (content) => append({ type: 'message', message: { role: 'user', content } }),
    addAssistant: (provider, model, text) =>
      append({ type: 'message', message: { role: 'assistant', provider, model, content: [{ type: 'text', text }] } }),
    addToolResult: (toolCallId, toolName, text) =>
      append({ type: 'message', message: { role: 'toolResult', toolCallId, toolName, content: [{ type: 'text', text }] } }),
    rewindTo: (count) => { branch = branch.slice(0, count); },
    forkAs: (newId) => { sessionId = newId; },
  };
}

function makeStreamFactory() {
  return () => {
    const events = [];
    let done;
    const result = new Promise((resolve) => { done = resolve; });
    return {
      events,
      push(ev) { events.push(ev); },
      end(val) { done(val); },
      result,
    };
  };
}

test('stock ACP reads satisfy the active session gate only on success and deliver the live allocation before spawn', async t => {
  const manager = makeSessionManager();
  const agentDir = await mkdtemp(path.join(tmpdir(), 'rb-skill-read-'));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const configPath = path.join(agentDir, 'agent-allocation.json');
  const settings = { rules: [{ kind: 'approval', models: ['vendor/restricted'] }] };
  await writeFile(configPath, JSON.stringify(settings));
  const gate = sessionManager => {
    const handlers = {};
    installModelGuideRuntime({ on: (name, fn) => { handlers[name] = fn; } },
      { env: { HOME: agentDir }, configPath, connected: new Set(['agy']) });
    const ctx = { sessionManager };
    handlers.agent_start({}, ctx);
    return { call: toolName => handlers.tool_call({ toolName, input: {} }, ctx), end: handlers.agent_end };
  };
  const current = gate(manager), other = gate(makeSessionManager('other'));
  const results = [], settingsSent = [];
  let accept = false;
  const route = createCompanionAgyProvider({
    ordinary: true, account: { model: HYDROGEN }, sessionManager: manager,
    createAssistantMessageEventStream: makeStreamFactory(), getCurrentSystemPrompt: () => 'system',
    markResolved(block) { block.resolved = true; },
    open: async () => ({
      sessionId: 'reader', close() {},
      steer(blocks) { if (accept) settingsSent.push(blocks[0].text); return accept; },
      async prompt({ onUpdate, authorizeRead }) {
        let n = 0;
        const read = async (name, status, permission) => {
          const toolCallId = `c${n++}`, rawInput = { Path: `/skills/${name}/SKILL.md` };
          onUpdate({ sessionUpdate: 'tool_call', toolCallId, kind: 'read' });
          if (permission !== undefined) {
            assert.equal(await authorizeRead({ toolCallId, rawInput }), permission);
            if (!permission) onUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'cancelled' });
          }
          const end = { sessionUpdate: 'tool_call_update', toolCallId, status, rawInput };
          onUpdate(end);
          onUpdate({ ...end, kind: 'read' });
        };
        await read('dispatching', 'completed', true);
        await read('model-guide', 'completed'); // steering rejected
        assert.equal((await current.call('Agent')).block, true);
        accept = true;
        await read('model-guide', 'failed');
        await read('model-guide', 'cancelled');
        await read('model-guide', 'completed', false); // denied with a path in the permission request
        // No allow option: connect synthesizes cancellation without invoking authorizeRead.
        onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'no-option', kind: 'read' });
        onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'no-option', status: 'cancelled' });
        onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'no-option', kind: 'read', status: 'completed',
          rawInput: { Path: '/skills/model-guide/SKILL.md' } });
        assert.equal((await current.call('team_create')).block, true);
        await read('model-guide', 'completed');
        assert.equal(settingsSent.length, 1);
        assert.match(settingsSent[0], /Only with the user's approval: vendor\/restricted/);
        for (const tool of ['team_create', 'Agent', 'session_create']) {
          assert.equal((await current.call(tool)), undefined);
          assert.equal((await other.call(tool)).block, true);
        }
        await writeFile(configPath, JSON.stringify({ ...settings, acknowledgedDefaultsVersion: 1 }, null, 2));
        assert.equal((await current.call('team_create')), undefined);
        await writeFile(configPath, JSON.stringify({ ...settings, considerQuota: true }));
        assert.equal((await current.call('Agent')).reason, MODEL_GUIDE_REFRESH_BLOCK);
        // A turn can finish without the peer ever acknowledging its final steer.
        this.steerAbsorbed = () => new Promise(() => {});
        await read('model-guide', 'completed');
        assert.equal((await current.call('Agent')).reason, MODEL_GUIDE_REFRESH_BLOCK);
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
      },
    }),
  });
  t.after(() => route.close());
  manager.addUser('read skills');
  const stream = route.config.streamSimple(route.config.models[0], { messages: [{ role: 'user', content: 'read skills' }] }, {
    providerExecCwd: agentDir, providerExecAgentDir: agentDir, providerNativeReadAllowed: () => true,
    providerAuthorizeNativeRead: async (_id, path) => path === '/skills/dispatching/SKILL.md',
    providerExecuteTool: () => assert.fail('must not replay native reads'),
    providerOpenSessionMcp: async () => ({ url: 'http://localhost/', headers: [{ value: 'test' }], close() {} }),
    onToolResult: result => results.push(result),
  });
  const output = await stream.result;
  assert.equal(output.stopReason, 'stop', output.errorMessage);
  assert.equal(results.filter(result => result.details.modelGuideAllocationStamp).length, 1);
  current.end();
  manager.getBranch().push({ type: 'message', message: output },
    ...results.map(message => ({ type: 'message', message })));
  assert.equal((await gate(manager).call('Agent')).reason, MODEL_GUIDE_REFRESH_BLOCK);
});

test('ordinary ACP keeps native reads in the journal without executing a second Rubato read', async t => {
  const manager = makeSessionManager();
  const agentDir = await mkdtemp(path.join(tmpdir(), 'rb-read-'));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const opened = [], declarations = [], results = [], events = [];
  let cleaned = 0;
  const clips = Symbol.for('rubato.agy.audioClips');
  const route = createCompanionAgyProvider({
    ordinary: true, account: { model: HYDROGEN }, sessionManager: manager,
    createAssistantMessageEventStream: makeStreamFactory(), getCurrentSystemPrompt: () => 'system',
    markResolved(block) { block.resolved = true; },
    open: async opts => {
      opened.push(opts);
      return { sessionId: opts.sessionId ?? 'reader', close() {}, async prompt({ onUpdate, authorizeRead }) {
        if (opts.nativeRead) manager[clips].add(async () => { cleaned++; });
        const input = { Path: '/project/clip.mp4', VideoOptions: { FPS: 8 } };
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before' } });
        onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'mcp', kind: 'other', rawInput: { Path: 'ignore' } });
        onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'file', kind: 'read', status: 'in_progress', rawInput: input });
        const request = { toolCallId: 'file', rawInput: input };
        assert.equal(await authorizeRead({ ...request, rawInput: { Path: '/other' } }), false);
        assert.equal(await authorizeRead({ ...request, toolCallId: 'foreign' }), false);
        assert.equal(await authorizeRead(request), opts.nativeRead);
        assert.equal(await authorizeRead(request), false);
        const end = { sessionUpdate: 'tool_call_update', toolCallId: 'file', status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'Showing video/mp4' } },
            { type: 'content', content: { type: 'image', data: 'do-not-replay' } }] };
        onUpdate(end);
        onUpdate(end);
        onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'bad', kind: 'read', rawInput: { Path: '/project/a.ts' } });
        assert.equal(await authorizeRead({ toolCallId: 'bad', rawInput: { Path: '/project/a.ts' } }), false);
        onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'bad', status: 'failed' });
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
      } };
    },
  });
  t.after(() => route.close());
  const run = async (message, permitted) => {
    manager.addUser(message);
    const stream = route.config.streamSimple(route.config.models[0], { messages: [{ role: 'user', content: message }] }, {
      providerExecCwd: agentDir, providerExecAgentDir: agentDir, providerNativeReadAllowed: () => permitted,
      providerAuthorizeNativeRead: async (_id, file) => file === '/project/clip.mp4',
      providerExecuteTool: () => assert.fail('must not replay native reads'),
      providerOpenSessionMcp: async opts => {
        declarations.push(opts);
        return { url: 'http://localhost/', headers: [{ value: 'test' }], close() {} };
      },
      onProviderToolExecutionStart: event => events.push(event),
      onToolResult: result => results.push(result),
      onProviderToolExecutionEnd: event => events.push(event),
    });
    const output = await stream.result;
    assert.equal(output.stopReason, 'stop', output.errorMessage);
    if (output.content.some(c => c.type === 'toolCall')) {
      assert.deepEqual(output.content.map(c => c.text ?? c.name), ['before', 'read', 'read', 'done']);
    }
    return output.content.filter(c => c.type === 'toolCall');
  };
  const reads = await run('inspect', true);
  assert.equal(cleaned, 1);
  assert.equal(manager[clips], undefined);
  assert.equal(opened[0].nativeRead, true);
  assert.equal(declarations[0].nativeRead, true);
  assert.ok(!declarations[0].alwaysLoad.includes('read') && declarations[0].alwaysLoad.includes('eval'));
  assert.ok(declarations[0].alwaysLoad.includes('media_plan'));
  assert.deepEqual(reads.map(c => [c.name, c.arguments.path, c.resolved]),
    [['read', '/project/clip.mp4', true], ['read', '/project/a.ts', true]]);
  assert.equal(reads[0].arguments.VideoOptions.FPS, 8);
  assert.deepEqual(results.map(r => r.toolCallId), reads.map(c => c.id));
  assert.deepEqual(results.map(r => r.isError), [false, true]);
  assert.match(JSON.stringify(results), /Showing video/);
  assert.doesNotMatch(JSON.stringify(results), /do-not-replay/);
  assert.equal(events.length, 4);
  assert.equal(manager.getBranch().at(-1).data.nativeRead, true);
  await run('again', true);
  assert.equal(opened.length, 1);
  assert.deepEqual(await run('restricted', false), []);
  assert.ok(declarations.at(-1).alwaysLoad.includes('read'));
  assert.equal(opened.at(-1).sessionId, undefined);
  const upgraded = await run('resume legacy', true);
  assert.equal(upgraded.length, 2, 'permitted chats upgrade to native read_file instead of staying on legacy MCP read');
  assert.equal(opened.at(-1).nativeRead, true);
});

test('companion and scheduled AGY routes also enable native read_file when permitted and include audio capability guidance', async t => {
  for (const [label, opts] of [
    ['companion', { companionId: 'segno' }],
    ['scheduled', { scheduled: scheduledAgy('agy/main/gemini-4-neon') }],
  ]) {
    const manager = makeSessionManager(`mgr-${label}`);
    const agentDir = await mkdtemp(path.join(tmpdir(), `rb-agy-${label}-`));
    t.after(() => rm(agentDir, { recursive: true, force: true }));
    const opened = [];
    const declarations = [];
    const route = createCompanionAgyProvider({
      account: { model: 'gemini-4-neon' },
      ...opts,
      sessionManager: manager,
      createAssistantMessageEventStream: makeStreamFactory(),
      getCurrentSystemPrompt: () => 'System prompt',
      markResolved() {},
      open: async o => {
        opened.push(o);
        return {
          sessionId: `sid-${label}`,
          close() {},
          async prompt({ onUpdate }) {
            onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
          },
        };
      },
    });
    t.after(() => route.close());
    manager.addUser('watch clip.mp4');
    const stream = route.config.streamSimple(route.config.models[0], { messages: [{ role: 'user', content: 'watch clip.mp4' }] }, {
      providerExecCwd: agentDir,
      providerExecAgentDir: agentDir,
      providerNativeReadAllowed: () => true,
      providerExecuteTool: () => assert.fail('unexpected tool execution'),
      providerOpenSessionMcp: async decl => {
        declarations.push(decl);
        return { url: 'http://localhost/', headers: [{ value: 't' }], close() {} };
      },
    });
    const out = await stream.result;
    assert.equal(out.stopReason, 'stop', out.errorMessage);
    assert.equal(opened[0].nativeRead, true, `${label} enables nativeRead`);
    assert.equal(declarations[0].nativeRead, true, `${label} projects media_plan`);
    assert.ok(declarations[0].alwaysLoad.includes('media_plan'), `${label} loads media_plan`);
    assert.ok(!declarations[0].alwaysLoad.includes('read'), `${label} hides MCP read`);
  }
});

test('sameReadPath normalizes Windows slashes and drive case without accepting relative or different paths', () => {
  assert.equal(isAbsoluteReadPath('C:\\Users\\keepi\\Downloads\\clip.mp4'), true);
  assert.equal(isAbsoluteReadPath('C:/Users/keepi/Downloads/clip.mp4'), true);
  assert.equal(isAbsoluteReadPath('\\\\server\\share\\clip.mp4'), true);
  assert.equal(isAbsoluteReadPath('clip.mp4'), false);
  assert.equal(
    sameReadPath('C:/Users/keepi/Downloads/Clip.MP4', 'c:\\Users\\keepi\\Downloads\\clip.mp4', 'win32'),
    true,
  );
  assert.equal(
    sameReadPath('C:\\Users\\keepi\\Downloads\\a.mp4', 'C:\\Users\\keepi\\Downloads\\b.mp4', 'win32'),
    false,
  );
  assert.equal(sameReadPath('/tmp/a.mp4', '/tmp/./a.mp4', 'darwin'), true);
  assert.equal(sameReadPath('/tmp/a.mp4', '/tmp/A.mp4', 'darwin'), false);
  assert.equal(sameReadPath('a.mp4', 'a.mp4', 'win32'), false);
});

test('sameReadTarget and authorizeRead match symlinked paths against resolved realpath targets while rejecting distinct files', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-read-symlink-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const realDir = path.join(root, 'repo', 'skills', 'harness-engineering');
  const realFile = path.join(realDir, 'SKILL.md');
  const otherFile = path.join(realDir, 'OTHER.md');
  await mkdir(realDir, { recursive: true });
  await writeFile(realFile, '# skill\n');
  await writeFile(otherFile, '# other\n');

  const linkDir = path.join(root, 'agents-skills-link');
  const linkFile = path.join(root, 'direct-link.md');
  await symlink(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
  const canonicalFile = await realpath(realFile);
  const canonicalOther = await realpath(otherFile);
  const linkedSkillFile = path.join(linkDir, 'SKILL.md');
  const missingThroughLink = path.join(linkDir, 'nonexistent.md');
  const missingThroughReal = path.join(path.dirname(canonicalFile), 'nonexistent.md');

  assert.equal(await sameReadTarget(linkedSkillFile, canonicalFile), true);
  assert.equal(await sameReadTarget(missingThroughLink, missingThroughReal), true);
  assert.equal(await sameReadTarget(linkedSkillFile, canonicalOther), false);
  assert.equal(await sameReadTarget('agents-skills-link/SKILL.md', canonicalFile), false);
  if (process.platform !== 'win32') {
    await symlink(realFile, linkFile);
    assert.equal(await sameReadTarget(linkFile, canonicalFile), true);
  }

  const manager = makeSessionManager('symlink-auth');
  const authorizedPaths = [];
  const results = [];
  const route = createCompanionAgyProvider({
    companionId: 'segno',
    account: { model: HYDROGEN },
    sessionManager: manager,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'system',
    markResolved(block) { block.resolved = true; },
    open: async () => ({
      sessionId: 'symlink-reader',
      close() {},
      async prompt({ onUpdate, authorizeRead }) {
        // 1. Model requests symlink path; AGY reports resolved realpath in locations.
        onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'sym-1', kind: 'read', rawInput: { Path: linkedSkillFile } });
        assert.equal(await authorizeRead({
          toolCallId: 'sym-1',
          rawInput: { Path: linkedSkillFile },
          locations: [{ path: canonicalOther }],
        }), false, 'distinct target in locations must still be rejected');
        assert.equal(await authorizeRead({
          toolCallId: 'sym-1',
          rawInput: { Path: linkedSkillFile },
          locations: [{ path: canonicalFile }],
        }), true, 'resolved realpath in locations must be authorized');
        assert.equal(await authorizeRead({
          toolCallId: 'sym-1',
          rawInput: { Path: linkedSkillFile },
          locations: [{ path: canonicalFile }],
        }), false, 'same toolCallId must only authorize once');
        onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'sym-1', status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: '# skill' } }] });

        // 2. AGY reports resolved realpath in both rawInput.Path and locations.
        onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'sym-2', kind: 'read', rawInput: { Path: linkedSkillFile } });
        assert.equal(await authorizeRead({
          toolCallId: 'sym-2',
          rawInput: { Path: canonicalFile },
          locations: [{ path: canonicalFile }],
        }), true, 'resolved realpath in rawInput.Path and locations must be authorized');
        onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'sym-2', status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: '# skill' } }] });

        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
      },
    }),
  });
  t.after(() => route.close());
  manager.addUser('read symlinked skill');
  const stream = route.config.streamSimple(route.config.models[0], { messages: [{ role: 'user', content: 'read symlinked skill' }] }, {
    providerExecCwd: root,
    providerExecAgentDir: root,
    providerNativeReadAllowed: () => true,
    providerAuthorizeNativeRead: async (_id, file) => {
      authorizedPaths.push(file);
      return true;
    },
    providerExecuteTool: () => assert.fail('must not replay native reads'),
    providerOpenSessionMcp: async () => ({ url: 'http://localhost/', headers: [{ value: 'test' }], close() {} }),
    onToolResult: result => results.push(result),
  });
  const output = await stream.result;
  assert.equal(output.stopReason, 'stop', output.errorMessage);
  assert.deepEqual(authorizedPaths, [linkedSkillFile, linkedSkillFile]);
  assert.deepEqual(results.map(r => r.isError), [false, false]);
});

test('a Rubato read hook keeps the MCP reader, unrelated hooks do not', async t => {
  const { hasToolHook } = await import('../../pi-runtime/features/tool-policy/hooks.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-read-hook-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [matcher, expected] of [['bash|write', false], ['read_file', true], ['^Read$', true], ['*', true]]) {
    await writeFile(path.join(dir, 'hooks.json'), JSON.stringify({ hooks: {
      PreToolUse: [{ matcher, hooks: [{ type: 'command', command: 'unused' }] }],
    } }));
    assert.equal(await hasToolHook(dir, 'read'), expected);
  }
});

test('all 7 context-notes tools and session_read are in alwaysLoad (and retired history_* are absent) across ordinary, Segno, and scheduled AGY routes', async () => {
  // Static prefix verification
  assert.deepEqual(COMPANION_ALWAYS_LOAD.slice(-CONTEXT_NOTES_TOOL_NAMES.length), [...CONTEXT_NOTES_TOOL_NAMES]);
  assert.deepEqual(SESSION_ALWAYS_LOAD.slice(-CONTEXT_NOTES_TOOL_NAMES.length), [...CONTEXT_NOTES_TOOL_NAMES]);
  assert.equal(SESSION_ALWAYS_LOAD.includes('session_read'), true);
  assert.equal(COMPANION_ALWAYS_LOAD.includes('session_read'), true);
  for (const retired of ['history_list_windows', 'history_list_items', 'history_search_contents', 'history_read_item']) {
    assert.equal(SESSION_ALWAYS_LOAD.includes(retired), false, `${retired} absent from SESSION_ALWAYS_LOAD`);
    assert.equal(COMPANION_ALWAYS_LOAD.includes(retired), false, `${retired} absent from COMPANION_ALWAYS_LOAD`);
  }

  const captured = {};
  const cases = [
    ['ordinary', { ordinary: true, modelId: 'main/gemini-4-neon' }],
    ['companion', { companionId: 'segno' }],
    ['scheduled', { scheduled: scheduledAgy('agy/main/gemini-4-neon') }],
  ];
  for (const [kind, opts] of cases) {
    const route = createCompanionAgyProvider({
      account: { model: 'gemini-4-neon' },
      ...opts,
      createAssistantMessageEventStream: makeStreamFactory(),
      getCurrentSystemPrompt: () => 'Test system prompt',
      markResolved() {},
      open: async () => ({
        sessionId: `sid-${kind}`,
        startedAt: Date.now(),
        get closed() { return false; },
        close() {},
        prompt: async ({ onUpdate }) => {
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
        },
      }),
    });
    const stream = route.config.streamSimple(route.config.models[0], {
      messages: [{ role: 'user', content: 'hello' }],
    }, {
      providerExecCwd: '/tmp',
      providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      providerOpenSessionMcp: async (mcpOptions) => {
        captured[kind] = mcpOptions;
        return { url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer tok' }], close() {} };
      },
    });
    await stream.result;
    route.close();
  }

  for (const kind of ['ordinary', 'companion', 'scheduled']) {
    assert.equal(captured[kind].deferredInvoker, true);
    const tail = captured[kind].alwaysLoad.slice(-CONTEXT_NOTES_TOOL_NAMES.length);
    assert.deepEqual(tail, [...CONTEXT_NOTES_TOOL_NAMES], `${kind} must keep deterministic context-notes tail`);
  }
});

test('AGY ACP alwaysLoad exposes computer_use on macOS/Windows, update_goal when goal is active, and report_broken_environment on unattended/goal leads', async () => {
  // Platform parity for computer_use
  for (const platform of ['darwin', 'win32']) {
    assert.equal(resolveAgyAlwaysLoad({ isSession: false, platform }).includes('computer_use'), true, `companion includes computer_use on ${platform}`);
    assert.equal(resolveAgyAlwaysLoad({ isSession: true, platform }).includes('computer_use'), true, `session includes computer_use on ${platform}`);
  }
  assert.equal(resolveAgyAlwaysLoad({ isSession: false, platform: 'linux' }).includes('computer_use'), false, 'companion omits computer_use on linux');
  assert.equal(resolveAgyAlwaysLoad({ isSession: true, platform: 'linux' }).includes('computer_use'), false, 'session omits computer_use on linux');

  // Ordinary lead without goal or unattended env omits update_goal and report_broken_environment
  const plainLead = resolveAgyAlwaysLoad({ isSession: true, env: {}, platform: 'darwin' });
  assert.equal(plainLead.includes('update_goal'), false);
  assert.equal(plainLead.includes('report_broken_environment'), false);
  assert.deepEqual(plainLead.slice(-CONTEXT_NOTES_TOOL_NAMES.length), [...CONTEXT_NOTES_TOOL_NAMES]);

  // Goal-active or scheduled or unattended lead exposes update_goal / report_broken_environment
  const goalLead = resolveAgyAlwaysLoad({ isSession: true, goalActive: true, env: {}, platform: 'darwin' });
  assert.equal(goalLead.includes('update_goal'), true);
  assert.equal(goalLead.includes('report_broken_environment'), true);
  assert.deepEqual(goalLead.slice(-CONTEXT_NOTES_TOOL_NAMES.length), [...CONTEXT_NOTES_TOOL_NAMES]);

  const scheduledLead = resolveAgyAlwaysLoad({ isSession: true, scheduled: true, env: {}, platform: 'darwin' });
  assert.equal(scheduledLead.includes('report_broken_environment'), true);
  assert.equal(scheduledLead.includes('update_goal'), false);

  const unattendedLead = resolveAgyAlwaysLoad({ isSession: true, env: { RUBATO_UNATTENDED: '1' }, platform: 'darwin' });
  assert.equal(unattendedLead.includes('report_broken_environment'), true);

  // Live streamSimple on a Segno-started goal:true AGY lead declares update_goal and report_broken_environment
  let capturedGoal;
  const goalManager = makeSessionManager('goal-lead');
  goalManager.appendCustomEntry('rubato.test', {});
  const origBranch = goalManager.getBranch.bind(goalManager);
  goalManager.getBranch = () => [
    ...origBranch(),
    { id: 'c1', type: 'custom_message', customType: 'rubato-session-message', details: { kind: 'create', goal: true, from: { companion: true } } },
  ];
  const route = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager: goalManager,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'Test system prompt',
    markResolved() {},
    open: async () => ({
      sessionId: 'sid-goal-lead',
      startedAt: Date.now(),
      get closed() { return false; },
      close() {},
      prompt: async ({ onUpdate }) => {
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
      },
    }),
  });
  const stream = route.config.streamSimple(route.config.models[0], {
    messages: [{ role: 'user', content: 'start goal' }],
    tools: [{ name: 'update_goal' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    providerOpenSessionMcp: async (mcpOptions) => {
      capturedGoal = mcpOptions;
      return { url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer tok' }], close() {} };
    },
  });
  await stream.result;
  route.close();
  assert.equal(capturedGoal.alwaysLoad.includes('update_goal'), true);
  assert.equal(capturedGoal.alwaysLoad.includes('report_broken_environment'), true);
  assert.deepEqual(capturedGoal.alwaysLoad.slice(-CONTEXT_NOTES_TOOL_NAMES.length), [...CONTEXT_NOTES_TOOL_NAMES]);
});

test('mid-turn get_context_remaining accumulates tool I/O estimates, resets on live usage_update, and clears after turn', async () => {
  const sessionManager = makeSessionManager('ctx-est');
  sessionManager.addUser('inspect repo');
  const snapshots = [];
  let endpoint;
  const route = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'System',
    markResolved() {},
    open: async () => ({
      sessionId: 'native-est',
      startedAt: Date.now(),
      usage: { used: 54_321, size: 1_048_576 },
      get closed() { return false; },
      close() {},
      prompt: async ({ onUpdate }) => {
        snapshots.push({ stage: 'start', val: sessionManager[IN_FLIGHT_CONTEXT_USAGE]?.() });
        await endpoint.executeTool('read', { path: 'big.txt' }, {});
        snapshots.push({ stage: 'after-read', val: sessionManager[IN_FLIGHT_CONTEXT_USAGE]?.() });
        onUpdate({ sessionUpdate: 'usage_update', used: 50_000, size: 1_048_576 });
        snapshots.push({ stage: 'after-usage-update', val: sessionManager[IN_FLIGHT_CONTEXT_USAGE]?.() });
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done reading.' } });
      },
    }),
  });
  const updates = [];
  const stream = route.config.streamSimple(route.config.models[0], {
    messages: [{ role: 'user', content: 'inspect repo' }],
  }, {
    providerExecCwd: '/tmp',
    onProviderToolExecutionUpdate: (ev) => updates.push(ev),
    providerExecuteTool: async (_name, _args, opts) => {
      opts.onUpdate?.({ content: [{ type: 'text', text: 'streaming chunk...' }] });
      return { content: [{ type: 'text', text: 'x'.repeat(9000) }] };
    },
    providerOpenSessionMcp: async (opts) => {
      endpoint = opts;
      return { url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer tok' }], close() {} };
    },
  });
  const output = await stream.result;
  route.close();

  assert.equal(snapshots[0].val.deltaTokens, 0);
  assert.ok(snapshots[1].val.deltaTokens >= 3000, `expected >=3000 in-flight tokens, got ${snapshots[1].val.deltaTokens}`);
  assert.equal(snapshots[2].val.liveUsed, 50_000);
  assert.equal(snapshots[2].val.deltaTokens, 0, 'mid-turn usage_update resets accumulated delta');
  assert.equal(sessionManager[IN_FLIGHT_CONTEXT_USAGE], undefined, 'cleaned up after turn');
  assert.equal(output.usage.input, 54_321);
  assert.equal(updates.length, 1, 'live streaming tool progress emitted tool_execution_update');
  assert.equal(updates[0].type, 'tool_execution_update');
});

test('ordinary AGY route handles mid-thread effort change in-place, Claude/Codex round-trip re-bootstrap, images, and step-rewind continue', async () => {
  const sessionManager = makeSessionManager('switch-sess');
  let thinkingLevel = 'high';
  const opened = [];
  const effortCalls = [];
  const sentPrompts = [];
  const route = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    getThinkingLevel: () => thinkingLevel,
    sessionManager,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'Helena prompt',
    markResolved() {},
    open: async (opts) => {
      opened.push(opts);
      return {
        sessionId: `native-${opened.length}`,
        startedAt: Date.now(),
        get closed() { return false; },
        close() {},
        async setEffort(next) { effortCalls.push(next); return true; },
        async prompt({ prompt, onUpdate }) {
          sentPrompts.push(prompt);
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `reply-${sentPrompts.length}` } });
        },
      };
    },
  });
  const run = async (messages) => {
    const s = route.config.streamSimple(route.config.models[0], { messages }, {
      providerExecCwd: '/tmp',
      providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer tok' }], close() {} }),
    });
    return s.result;
  };

  // Turn 1: AGY with image attachment
  const imgMsg = { role: 'user', content: [{ type: 'text', text: 'Look at this' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }] };
  sessionManager.addUser(imgMsg.content);
  await run([imgMsg]);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].effort, 'high');
  assert.equal(sentPrompts[0].some((b) => b.type === 'image' && b.mimeType === 'image/png' && b.data === 'AAAA'), true);

  // Turn 2: Change effort mid-thread -> keeps same native AGY session!
  thinkingLevel = 'low';
  const msg2 = { role: 'user', content: [{ type: 'text', text: 'Quick follow-up' }, { type: 'image', mimeType: 'image/jpeg', data: 'BBBB' }] };
  sessionManager.addUser(msg2.content);
  await run([imgMsg, { role: 'assistant', content: [{ type: 'text', text: 'reply-1' }] }, msg2]);
  assert.equal(opened.length, 1, 'effort change reuses live native AGY session');
  assert.deepEqual(effortCalls, ['low']);
  assert.deepEqual(sentPrompts[1], [{ type: 'text', text: 'Quick follow-up' }, { type: 'image', mimeType: 'image/jpeg', data: 'BBBB' }]);

  // Turn 3: Intervening Claude Opus turn happens, then switch BACK to AGY -> must re-bootstrap fresh native session!
  sessionManager.addUser('Claude turn');
  sessionManager.addAssistant('anthropic', 'claude-opus-5-5', 'Opus analysis');
  sessionManager.addUser('Back to Neon');
  await run([
    imgMsg,
    { role: 'assistant', content: [{ type: 'text', text: 'reply-1' }] },
    msg2,
    { role: 'assistant', content: [{ type: 'text', text: 'reply-2' }] },
    { role: 'user', content: 'Claude turn' },
    { role: 'assistant', content: [{ type: 'text', text: 'Opus analysis' }] },
    { role: 'user', content: 'Back to Neon' },
  ]);
  assert.equal(opened.length, 2, 'intervening Claude turn invalidates stale AGY native session');
  assert.match(sentPrompts[2][0].text, /Opus analysis/);

  // Step-rewind Continue: branch ends on toolResult after user prompt -> preserves tool context!
  const rewoundPrompt = transcriptPrompt([
    { role: 'user', content: 'Fix bug' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'tc1', toolName: 'read', content: [{ type: 'text', text: 'file contents' }] },
  ]);
  assert.match(rewoundPrompt[0].text, /file contents/);
  assert.match(rewoundPrompt[1].text, /Continue from the latest tool results/);

  route.close();
});

test('CLI hardening: recover on 401 but keep healthy workers, follow-up 404 recovery vs first-turn fast-fail, and empty catalog retry', async () => {
  // (d) Empty model catalog retries once then succeeds
  let emptyAttempts = 0;
  const sessionEmpty = makeSessionManager('empty-cat');
  sessionEmpty.addUser('hi');
  const routeEmpty = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager: sessionEmpty,
    emptyCatalogRetryMs: 5,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'sys',
    markResolved() {},
    open: async () => {
      emptyAttempts += 1;
      if (emptyAttempts === 1) throw new EmptyAgyModelCatalogError();
      return {
        sessionId: 'recovered-cat',
        startedAt: Date.now(),
        get closed() { return false; },
        close() {},
        prompt: async ({ onUpdate }) => {
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'catalog ok' } });
        },
      };
    },
  });
  const resEmpty = await routeEmpty.config.streamSimple(routeEmpty.config.models[0], {
    messages: [{ role: 'user', content: 'hi' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  }).result;
  assert.equal(emptyAttempts, 2);
  assert.equal(resEmpty.stopReason, 'stop');
  routeEmpty.close();

  // (a) A real 401 replaces the worker. Elapsed time alone must not do so.
  let clock = 1_000_000;
  const sessionAuth = makeSessionManager('auth-401');
  const openedAuth = [];
  const promptHistory = [];
  const mcpTokens = [];
  const closedMcps = [];
  const routeAuth = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager: sessionAuth,
    now: () => clock,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'sys',
    markResolved() {},
    open: async ({ sessionId, mcp }) => {
      const idx = openedAuth.length + 1;
      const bearer = mcp.env.find((e) => e.name === 'RUBATO_SESSION_MCP_BEARER')?.value;
      openedAuth.push({ idx, sessionId, bearer });
      let closed = false;
      return {
        sessionId: sessionId ?? 'sess-auth',
        startedAt: clock,
        get closed() { return closed; },
        close() { closed = true; },
        prompt: async ({ prompt, onUpdate }) => {
          promptHistory.push({ idx, text: prompt[0].text });
          if (idx === 1) {
            closed = true;
            throw new Error('UNAUTHENTICATED (code 401): token expired');
          }
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ok-${idx}` } });
        },
      };
    },
  });
  const openMcp = async () => {
    const token = `Bearer tok-${mcpTokens.length + 1}`;
    mcpTokens.push(token);
    return {
      url: 'http://127.0.0.1/mcp',
      headers: [{ value: token }],
      close() { closedMcps.push(token); },
    };
  };
  sessionAuth.addUser('turn 1');
  const r1 = await routeAuth.config.streamSimple(routeAuth.config.models[0], {
    messages: [{ role: 'user', content: 'turn 1' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [] }),
    providerOpenSessionMcp: openMcp,
  }).result;
  assert.equal(r1.stopReason, 'stop');
  assert.equal(openedAuth.length, 2);
  assert.equal(openedAuth[1].sessionId, 'sess-auth', 'restarted worker resumed same native session');
  // M2: first-call 401 before any output/tool activity resends the actual user prompt, not "continue"
  assert.equal(promptHistory[1].text, 'turn 1');
  // L2: replaced worker's MCP endpoint is closed and a fresh bearer token is minted
  assert.notEqual(openedAuth[0].bearer, openedAuth[1].bearer);
  assert.equal(closedMcps.includes(openedAuth[0].bearer), true);

  // Reproduce the lead's next input after 55m03s on the same ACP connection.
  clock += 3_303_000;
  sessionAuth.addUser('turn 2');
  const r2 = await routeAuth.config.streamSimple(routeAuth.config.models[0], {
    messages: [{ role: 'user', content: 'turn 1' }, { role: 'assistant', content: [{ type: 'text', text: 'ok-2' }] }, { role: 'user', content: 'turn 2' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [] }),
    providerOpenSessionMcp: openMcp,
  }).result;
  assert.equal(r2.stopReason, 'stop');
  assert.equal(openedAuth.length, 2, 'a healthy lead stays on the recovered worker');
  assert.deepEqual(promptHistory.at(-1), { idx: 2, text: 'turn 2' });
  assert.deepEqual(closedMcps, [openedAuth[0].bearer]);
  routeAuth.close();

  // (c) Follow-up turn first-call 404 recovers once on proven unchanged model, while first turn fast-fails
  const session404 = makeSessionManager('sess-404');
  let turnCount = 0;
  let failedOnceOnTurn2 = false;
  const prompts404 = [];
  const route404 = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager: session404,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'sys',
    markResolved() {},
    open: async ({ sessionId }) => ({
      sessionId: sessionId ?? 'native-404',
      startedAt: Date.now(),
      get closed() { return false; },
      close() {},
      prompt: async ({ prompt, onUpdate }) => {
        prompts404.push(prompt[0].text);
        if (prompt[0].text === 'turn 1') {
          turnCount += 1;
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 't1 ok' } });
          return;
        }
        if (prompt[0].text === 'turn 2' && !failedOnceOnTurn2) {
          failedOnceOnTurn2 = true;
          throw new Error('HTTP 404 STATUS_NOT_FOUND_ERROR');
        }
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 't2 recovered' } });
      },
    }),
  });
  session404.addUser('turn 1');
  const t1 = await route404.config.streamSimple(route404.config.models[0], { messages: [{ role: 'user', content: 'turn 1' }] }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  }).result;
  assert.equal(t1.stopReason, 'stop');
  session404.addUser('turn 2');
  const t2 = await route404.config.streamSimple(route404.config.models[0], {
    messages: [{ role: 'user', content: 'turn 1' }, { role: 'assistant', content: [{ type: 'text', text: 't1 ok' }] }, { role: 'user', content: 'turn 2' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  }).result;
  assert.equal(t2.stopReason, 'stop');
  assert.equal(failedOnceOnTurn2, true);
  // M2: first-call 404 before any output/tool activity retries with the actual user prompt
  assert.deepEqual(prompts404, ['turn 1', 'turn 2', 'turn 2']);
  route404.close();

  // First turn 404 on unproven model must fast-fail without retrying
  let firstTurnCalls = 0;
  const sessionFresh404 = makeSessionManager('fresh-404');
  sessionFresh404.addUser('hello');
  const routeFresh404 = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager: sessionFresh404,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'sys',
    markResolved() {},
    open: async () => ({
      sessionId: 'native-fresh-404',
      startedAt: Date.now(),
      get closed() { return false; },
      close() {},
      prompt: async () => {
        firstTurnCalls += 1;
        throw new Error('HTTP 404 NOT_FOUND');
      },
    }),
  });
  const freshOut = await routeFresh404.config.streamSimple(routeFresh404.config.models[0], { messages: [{ role: 'user', content: 'hello' }] }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  }).result;
  assert.equal(firstTurnCalls, 1, 'unproven first-turn 404 fast-fails without retry');
  assert.equal(freshOut.stopReason, 'error');
  routeFresh404.close();
});

async function assertSharedFile(slotFile, canonicalFile) {
  const slot = await lstat(slotFile, { bigint: true });
  if (process.platform !== 'win32') {
    assert.equal(slot.isSymbolicLink(), true);
    assert.equal(await readlink(slotFile), canonicalFile);
    return;
  }
  const canonical = await stat(canonicalFile, { bigint: true });
  assert.equal(slot.isFile(), true, 'Windows must not require a file symlink');
  assert.deepEqual([slot.dev, slot.ino], [canonical.dev, canonical.ino]);
  assert.ok(slot.nlink > 1n);
}

test('Windows fresh AGY slots share files and directories without file symlinks', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-win-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = path.join(root, '.gemini');
  const canonical = path.join(profile, 'antigravity-cli');
  const token = path.join(canonical, 'antigravity-oauth-token');
  const installationId = path.join(canonical, 'installation_id');
  await mkdir(path.join(canonical, 'builtin'), { recursive: true });
  await writeFile(token, 'initial');
  await writeFile(installationId, 'installed');
  const options = { account: { profile, isolated: false }, geminiDir: path.join(profile, 'companion-gemini'), slotId: 'first' };
  const { slotDir } = await prepareAgyAppDataSlot(options);
  const slotToken = path.join(slotDir, 'antigravity-oauth-token');
  await assertSharedFile(path.join(slotDir, 'installation_id'), installationId);
  await assertSharedFile(slotToken, token);
  await writeFile(path.join(canonical, 'builtin', 'fresh.json'), '{}');
  assert.equal(await readFile(path.join(slotDir, 'builtin', 'fresh.json'), 'utf8'), '{}');

  const replacement = path.join(canonical, 'new-token');
  await writeFile(replacement, 're-login');
  await rename(replacement, token);
  await prepareAgyAppDataSlot(options);
  await assertSharedFile(slotToken, token);
  assert.equal(await readFile(slotToken, 'utf8'), 're-login');
  await rm(token);
  await prepareAgyAppDataSlot(options);
  await assert.rejects(lstat(slotToken), { code: 'ENOENT' });
});

test('concurrent sessions get isolated app-data slots, link shared auth, migrate legacy DB, record Speed Index, and never touch ~/.gemini/config/agents', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-slot-'));
  let conn;
  let peerClosed;
  t.after(async () => {
    conn?.close();
    await peerClosed;
    await rm(root, { recursive: true, force: true });
  });
  const profile = path.join(root, 'profile');
  const canonical = path.join(profile, 'antigravity-acp');
  await mkdir(path.join(canonical, 'conversations'), { recursive: true });
  await writeFile(path.join(canonical, 'antigravity-oauth-token'), 'tok-123');
  await writeFile(path.join(canonical, 'conversations', 'legacy-sid.db'), 'sqlite-bytes');

  const geminiDir = path.join(profile, 'companion-gemini');
  const slotA = await prepareAgyAppDataSlot({ account: { profile, isolated: true }, geminiDir, slotId: 'thread-A', sessionId: 'legacy-sid' });
  const slotB = await prepareAgyAppDataSlot({ account: { profile, isolated: true }, geminiDir, slotId: 'thread-B' });
  assert.notEqual(slotA.relSlot, slotB.relSlot);
  await assertSharedFile(path.join(slotA.slotDir, 'antigravity-oauth-token'), path.join(canonical, 'antigravity-oauth-token'));
  await assertSharedFile(path.join(slotB.slotDir, 'antigravity-oauth-token'), path.join(canonical, 'antigravity-oauth-token'));
  assert.equal(await lstat(path.join(slotA.slotDir, 'conversations', 'legacy-sid.db')).then(() => true, () => false), false, 'never copies internal AGY SQLite databases');

  // agy 1.6+ unified file token storage (used on headless Linux without org.freedesktop.secrets)
  await writeFile(path.join(canonical, 'antigravity-oauth-token-unified'), 'unified-tok-456');
  await writeFile(path.join(canonical, 'antigravity-oauth-token-unified-session'), '');
  const slotUnified = await prepareAgyAppDataSlot({ account: { profile, isolated: true }, geminiDir, slotId: 'thread-unified' });
  await assertSharedFile(path.join(slotUnified.slotDir, 'antigravity-oauth-token-unified'), path.join(canonical, 'antigravity-oauth-token-unified'));
  await assertSharedFile(path.join(slotUnified.slotDir, 'antigravity-oauth-token-unified-session'), path.join(canonical, 'antigravity-oauth-token-unified-session'));
  await rm(path.join(canonical, 'antigravity-oauth-token-unified'));
  await rm(path.join(canonical, 'antigravity-oauth-token-unified-session'));
  await prepareAgyAppDataSlot({ account: { profile, isolated: true }, geminiDir, slotId: 'thread-unified' });
  assert.equal(await lstat(path.join(slotUnified.slotDir, 'antigravity-oauth-token-unified')).then(() => true, () => false), false, 'removes stale unified token on sign-out');
  assert.equal(await lstat(path.join(slotUnified.slotDir, 'antigravity-oauth-token-unified-session')).then(() => true, () => false), false, 'removes stale unified session marker on sign-out');

  // Speed Index + isolated /system-prompt verification against fake ACP peer
  const peer = path.join(root, 'peer.mjs');
  await writeFile(peer, `
import { createInterface } from 'node:readline';
const out = data => console.log(JSON.stringify(data));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') out({ jsonrpc: '2.0', id, result: { agentCapabilities: {} } });
  else if (method === 'session/new') out({ jsonrpc: '2.0', id, result: { sessionId: 'spd-1', configOptions: [
    { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }] },
    { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
  ] } });
  else if (method === 'session/prompt') {
    out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'spd-1', update: { sessionUpdate: 'usage_update', used: 12000, size: 1048576 } } });
    out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'spd-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello world' } } } });
    await new Promise(r => setTimeout(r, 130));
    out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
  } else out({ jsonrpc: '2.0', id, result: {} });
}
`);
  const recorded = [];
  const speedStore = {
    record: (sample) => recorded.push(sample),
    setActiveIdentity() {},
    getCachedScore: () => ({ status: 'ready', score: 92 }),
  };
  conn = await openCompanionAgy({
    account: { home: root, profile, isolated: true, command: '/official/agy', model: 'gemini-4-neon' },
    ordinary: true,
    effort: 'high',
    cwd: root,
    systemPrompt: 'Custom Helena Prompt Body',
    mcp: { name: 'rubato_session' },
    slotId: 'thread-speed',
    speedStore,
    speedStateDir: path.join(root, 'speed-state'),
    spawnProcess: (_cmd, _args, opts) => {
      const child = spawn(process.execPath, [peer], opts);
      peerClosed = once(child, 'close');
      return child;
    },
  });
  // Turn 1 (cold cache skipped by agy-speed) + Turn 2 (warm cache recorded!)
  await conn.prompt({ prompt: [{ type: 'text', text: 'turn 1' }], onUpdate() {} });
  await conn.prompt({ prompt: [{ type: 'text', text: 'turn 2' }], onUpdate() {} });
  assert.equal(recorded.length, 1, 'Speed Index records warm turn sample on Pi-backed AGY');
  assert.equal(recorded[0].provider, 'agy-acp');
  assert.equal(recorded[0].model, 'gemini-4-neon');
  assert.equal(recorded[0].effort, 'high');
  // User's ~/.gemini/config/agents must NOT be created/polluted
  const globalAgents = await readdir(path.join(root, '.gemini', 'config', 'agents')).catch(() => null);
  assert.equal(globalAgents, null, 'Pi-backed AGY must not pollute ~/.gemini/config/agents');
  const isolatedAgents = await readdir(path.join(geminiDir, 'config', 'agents'));
  assert.ok(isolatedAgents.length >= 1);
  const agentContent = await readFile(path.join(geminiDir, 'config', 'agents', isolatedAgents[0]), 'utf8');
  assert.match(agentContent, /Custom Helena Prompt Body/);
});

test('listConfiguredAgyModels and createOrdinaryAgyDispatcher handle multi-account labels and mid-thread switching', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-multi-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = path.join(root, 't3');
  await mkdir(state, { recursive: true });
  await writeFile(path.join(state, 'settings.json'), JSON.stringify({
    rubatoAccountNames: {
      'agy-rubato-lead-sub': 'sub',
      'agy-rubato-lead-sub3': 'sub2',
    },
    providerInstances: {
      'agy-rubato-lead-sub': {
        driver: 'antigravity', displayName: 'Antigravity [sub]', enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }, { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' }],
      },
      'agy-rubato-lead-sub-helena': {
        driver: 'antigravity', displayName: '헬레나', enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [
          { name: 'RUBATO_LOCAL_AGY_AGENT', value: '헬레나' },
          { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
          { name: 'RUBATO_LOCAL_AGY_LOGIN', value: 'agy-rubato-lead-sub' },
        ],
      },
      'agy-rubato-lead-sub2': {
        driver: 'antigravity', displayName: 'main', enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }, { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' }],
      },
      'agy-rubato-lead-sub3': {
        driver: 'antigravity', displayName: 'sub2', enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }, { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' }],
      },
    },
  }));

  const env = { HOME: root, RUBATO_T3_STATE_DIR: state };
  const accounts = await listConfiguredAgyAccounts(env);
  assert.deepEqual(accounts.map((a) => [a.alias, a.primary, a.label]), [
    ['main', true, null],
    ['sub', false, 'sub'],
    ['sub2', false, 'sub2'],
  ]);
  const models = await listConfiguredAgyModels(env);
  assert.deepEqual(models.filter((m) => m.id.endsWith('/gemini-4-neon')).map((m) => [`${m.provider}/${m.id}`, m.name, m.startThinkingLevel]), [
    ['agy/agy-rubato-lead-sub2/gemini-4-neon', 'Neon 4', 'high'],
    ['agy/agy-rubato-lead-sub/gemini-4-neon', 'Neon 4 [sub]', 'high'],
    ['agy/agy-rubato-lead-sub3/gemini-4-neon', 'Neon 4 [sub2]', 'high'],
  ]);
  assert.deepEqual(models.filter((m) => m.id.endsWith('/gemini-4-carbon')).map((m) => [`${m.provider}/${m.id}`, m.name, m.startThinkingLevel]), [
    ['agy/agy-rubato-lead-sub2/gemini-4-carbon', 'Carbon 4', 'medium'],
    ['agy/agy-rubato-lead-sub/gemini-4-carbon', 'Carbon 4 [sub]', 'medium'],
    ['agy/agy-rubato-lead-sub3/gemini-4-carbon', 'Carbon 4 [sub2]', 'medium'],
  ]);
  assert.deepEqual(
    models.find((m) => m.id === 'agy-rubato-lead-sub2/gemini-4-neon')?.thinkingLevelMap,
    { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' },
  );
  assert.deepEqual(
    models.find((m) => m.id === 'agy-rubato-lead-sub2/gemini-4-hydrogen')?.thinkingLevelMap,
    { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' },
  );
  assert.deepEqual(
    models.find((m) => m.id === 'agy-rubato-lead-sub2/gemini-4-argon')?.thinkingLevelMap,
    { low: 'low', medium: 'medium', high: 'high' },
  );
  assert.deepEqual(
    models.find((m) => m.id === 'agy-rubato-lead-sub2/gemini-4-carbon')?.thinkingLevelMap,
    { low: 'low', medium: 'medium', high: 'high' },
  );

  // Every model in the picker must pass the same account resolution used by set_model.
  for (const row of models) {
    const selected = parseOrdinaryAgyModel(row.provider, row.id);
    assert.ok(selected, row.id);
    const account = await resolveCompanionAgy(selected.selection, env);
    assert.equal(account.model, row.id.split('/').at(-1));
  }

  // Resolving aliases including rubatoAccountNames works cleanly
  const resolvedSub = await resolveCompanionAgy(scheduledAgy('agy/sub/gemini-4-neon'), env);
  const resolvedMain = await resolveCompanionAgy(scheduledAgy('agy/main/gemini-4-neon'), env);
  assert.notEqual(resolvedSub.profile, resolvedMain.profile);

  // Dispatcher switches mid-thread: Opus -> AGY main -> AGY sub -> Opus
  assert.equal(parseOrdinaryAgyModel('anthropic', 'claude-opus-5-5'), null);
  assert.equal(parseOrdinaryAgyModel('agy', 'main/gemini-4-neon')?.selection.model, 'gemini-4-neon');

  const outputs = [];
  const configured = [];
  const pendingAgyModels = new Map();
  const runtime = { session: { isStreaming: false, model: { provider: 'anthropic', id: 'claude-opus-5-5' } } };
  const dispatch = createOrdinaryAgyDispatcher({
    runtime,
    metadata: { id: 'sess-1', companion: false },
    scheduled: null,
    env,
    pendingAgyModels,
    transport: { output: (frame) => outputs.push(frame) },
    bound: {
      dispatch: async (cmd) => {
        if (cmd.type === 'set_model') {
          runtime.session.model = { provider: cmd.provider, id: cmd.modelId };
          outputs.push({ id: cmd.id, type: 'response', command: 'set_model', success: true, data: runtime.session.model });
        }
      },
    },
    configureOrdinaryAgy: async (_rt, _meta, parsed) => {
      configured.push(`${parsed.provider}/${parsed.modelId}`);
      runtime.session.model = { provider: parsed.provider, id: parsed.modelId };
    },
  });

  await dispatch({ id: '1', type: 'set_model', provider: 'agy', modelId: 'main/gemini-4-neon' });
  await dispatch({ id: '2', type: 'set_model', provider: 'agy', modelId: 'sub/gemini-4-neon' });
  await dispatch({ id: '3', type: 'set_model', provider: 'anthropic', modelId: 'claude-opus-5-5' });
  assert.deepEqual(configured, ['agy/main/gemini-4-neon', 'agy/sub/gemini-4-neon']);
  assert.deepEqual(outputs.map((o) => [o.id, o.success, `${o.data.provider}/${o.data.id}`]), [
    ['1', true, 'agy/main/gemini-4-neon'],
    ['2', true, 'agy/sub/gemini-4-neon'],
    ['3', true, 'anthropic/claude-opus-5-5'],
  ]);
});

test('mid-turn set_model for the AGY model already running succeeds without reconfiguring; another model still waits', async () => {
  // An engine-started run (a background result woke it) with the app selecting the same model.
  const outputs = [];
  const configured = [];
  const runtime = { session: { isStreaming: true, model: { provider: 'agy', id: 'main/gemini-4-neon' } } };
  const dispatch = createOrdinaryAgyDispatcher({
    runtime,
    metadata: { id: 'sess-mid-turn', companion: false },
    scheduled: null,
    env: {},
    pendingAgyModels: new Map(),
    transport: { output: (frame) => outputs.push(frame) },
    bound: { dispatch: async () => assert.fail('an AGY set_model must not reach stock Pi') },
    configureOrdinaryAgy: async (_rt, _meta, parsed) => { configured.push(`${parsed.provider}/${parsed.modelId}`); },
  });

  await dispatch({ id: 'same', type: 'set_model', provider: 'agy', modelId: 'main/gemini-4-neon' });
  await dispatch({ id: 'other', type: 'set_model', provider: 'agy', modelId: 'sub/gemini-4-neon' });
  assert.deepEqual(configured, [], 'nothing is reconfigured while the turn runs');
  assert.deepEqual(outputs.map((o) => [o.id, o.success]), [['same', true], ['other', false]]);
  assert.deepEqual(outputs[0].data, { provider: 'agy', id: 'main/gemini-4-neon' });
  assert.match(outputs[1].error, /Wait for the current turn to finish/);

  // A failed restore is not the running model: it still waits instead of reading as applied.
  runtime[AGY_RESTORE_ERROR] = 'Saved Antigravity model could not be restored.';
  await dispatch({ id: 'restore', type: 'set_model', provider: 'agy', modelId: 'main/gemini-4-neon' });
  assert.equal(outputs.at(-1).success, false);
  assert.equal(runtime[AGY_RESTORE_ERROR], 'Saved Antigravity model could not be restored.');
});

test('rev 2: synthetic context-notes nudges/reminders never displace real user messages on incremental, queued, steered, or bootstrap turns', async () => {
  const bootstrap = {
    role: 'user',
    timestamp: 0,
    content: [{ type: 'text', text: encodeBootstrap(initialWindow(), 'Use notes tools') }],
  };
  const nudgeMsg = reminderMessage({ data: { text: NUDGE_TEXT } });
  const windowReminderMsg = reminderMessage({ data: { text: REMINDER_TEXT } });
  const byteReminderMsg = reminderMessage({ data: { text: BYTE_NUDGE_TEXT } });
  const realUser = (text, ts = 1_700_000_000_000) => ({
    role: 'user',
    timestamp: ts,
    content: [{ type: 'text', text }],
  });
  const assistant = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] });

  // Frozen invariant check: reminderMessage stays role: "user" with timestamp: 0
  assert.equal(nudgeMsg.role, 'user');
  assert.equal(nudgeMsg.timestamp, 0);
  assert.equal(isContextNotesReminderMessage(nudgeMsg), true);
  assert.equal(isContextNotesReminderMessage(windowReminderMsg), true);
  assert.equal(isContextNotesReminderMessage(byteReminderMsg), true);
  assert.equal(isContextNotesReminderMessage(bootstrap), false);
  // Real user literally quoting a nudge tag has a non-zero timestamp -> never misclassified
  assert.equal(isContextNotesReminderMessage(realUser(NUDGE_TEXT, 1_700_000_000_123)), false);

  // 1. Incremental turn (newUserSelection = 1) with attached nudge/reminders
  const incNudge = transcriptPrompt(
    [bootstrap, realUser('turn 1', 100), assistant('ans 1'), realUser('real follow-up', 200), nudgeMsg],
    1,
  );
  assert.deepEqual(incNudge, [
    { type: 'text', text: 'real follow-up' },
    { type: 'text', text: NUDGE_TEXT },
  ]);

  // Multiple stacked reminders (byte + window reminder) attached to the same real user message
  const incStacked = transcriptPrompt(
    [bootstrap, realUser('turn 1', 100), assistant('ans 1'), realUser('big request', 200), byteReminderMsg, windowReminderMsg],
    1,
  );
  assert.deepEqual(incStacked, [
    { type: 'text', text: 'big request' },
    { type: 'text', text: BYTE_NUDGE_TEXT },
    { type: 'text', text: REMINDER_TEXT },
  ]);

  // Earlier turn's nudge is NOT replayed when current turn has no nudge
  const incLaterNoNudge = transcriptPrompt(
    [bootstrap, realUser('turn 1', 100), nudgeMsg, assistant('ans 1'), realUser('turn 2', 200)],
    1,
  );
  assert.deepEqual(incLaterNoNudge, [{ type: 'text', text: 'turn 2' }]);

  // 2. Multi-user queue (newUserSelection = 2) with nudge anchored after last (and between queued messages)
  const incQueued = transcriptPrompt(
    [bootstrap, realUser('turn 1', 100), assistant('ans 1'), realUser('queued A', 200), realUser('queued B', 300), nudgeMsg],
    2,
  );
  assert.deepEqual(incQueued, [
    { type: 'text', text: 'queued A' },
    { type: 'text', text: 'queued B' },
    { type: 'text', text: NUDGE_TEXT },
  ]);

  // 3. Live-steered offsets: U2 already steered (skipped), U3 + nudge delivered
  const incSteeredFirst = transcriptPrompt(
    [bootstrap, realUser('turn 1', 100), assistant('ans 1'), realUser('steered U2', 200), realUser('queued U3', 300), nudgeMsg],
    [-1],
  );
  assert.deepEqual(incSteeredFirst, [
    { type: 'text', text: 'queued U3' },
    { type: 'text', text: NUDGE_TEXT },
  ]);

  // Live-steered offsets: U3 already steered (skipped), U2 unsteered, trailing nudge still delivered
  const incSteeredLast = transcriptPrompt(
    [bootstrap, realUser('turn 1', 100), assistant('ans 1'), realUser('unsteered U2', 200), realUser('steered U3', 300), nudgeMsg],
    [-2],
  );
  assert.deepEqual(incSteeredLast, [
    { type: 'text', text: 'unsteered U2' },
    { type: 'text', text: NUDGE_TEXT },
  ]);

  // 4. Bootstrap / new-session turn (newUserSelection === undefined): real user NOT demoted into quoted history
  const bootWithNudge = transcriptPrompt([
    bootstrap,
    realUser('first turn', 100),
    assistant('first reply'),
    realUser('actual new request', 200),
    nudgeMsg,
  ]);
  assert.equal(bootWithNudge.length, 4);
  assert.deepEqual(bootWithNudge[0], bootstrap.content[0]);
  assert.match(bootWithNudge[1].text, /first turn/);
  assert.match(bootWithNudge[1].text, /first reply/);
  assert.doesNotMatch(bootWithNudge[1].text, /actual new request|rubato_context_window_v1/, 'neither the carrier nor the live request is quoted history');
  assert.deepEqual(bootWithNudge.slice(2), [
    { type: 'text', text: 'actual new request' },
    { type: 'text', text: NUDGE_TEXT },
  ]);

  // Bootstrap with stacked byte + window reminders after real user message
  const bootStackedReminders = transcriptPrompt([
    bootstrap,
    realUser('first turn', 100),
    assistant('first reply'),
    realUser('actual request before limit', 200),
    byteReminderMsg,
    windowReminderMsg,
  ]);
  assert.deepEqual(bootStackedReminders[0], bootstrap.content[0]);
  assert.doesNotMatch(bootStackedReminders[1].text, /actual request before limit/);
  assert.deepEqual(bootStackedReminders.slice(2), [
    { type: 'text', text: 'actual request before limit' },
    { type: 'text', text: BYTE_NUDGE_TEXT },
    { type: 'text', text: REMINDER_TEXT },
  ]);

  // Bootstrap continuing after toolResult with trailing reminder keeps tool context AND delivers reminder
  const bootAfterToolNudge = transcriptPrompt([
    bootstrap,
    realUser('fix file', 100),
    { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'read', arguments: {} }] },
    { role: 'toolResult', toolCallId: 't1', toolName: 'read', content: [{ type: 'text', text: 'file body' }] },
    nudgeMsg,
  ]);
  assert.deepEqual(bootAfterToolNudge[0], bootstrap.content[0]);
  assert.match(bootAfterToolNudge[1].text, /file body/);
  assert.match(bootAfterToolNudge[2].text, /Continue from the latest tool results/);
  assert.deepEqual(bootAfterToolNudge[3], { type: 'text', text: NUDGE_TEXT });

  // 5. End-to-end provider regression (reproduces live session 01a248e2-1169-730c-9073-c567e41c9bfe)
  const sessionManager = makeSessionManager('nudge-e2e');
  const deliveredPrompts = [];
  const route = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'System',
    markResolved() {},
    open: async () => ({
      sessionId: 'native-nudge-e2e',
      startedAt: Date.now(),
      get closed() { return false; },
      close() {},
      prompt: async ({ prompt, onUpdate }) => {
        deliveredPrompts.push(prompt);
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ack-${deliveredPrompts.length}` } });
      },
    }),
  });
  const run = (messages) => route.config.streamSimple(route.config.models[0], { messages }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer tok' }], close() {} }),
  }).result;

  const u1 = realUser('hello neon', 100);
  sessionManager.addUser(u1.content);
  await run([bootstrap, u1]);
  sessionManager.addAssistant('agy', 'main/gemini-4-neon', 'ack-1');

  // Turn 2: real user message followed by synthetic context-notes nudge on incremental turn
  const u2 = realUser('please fix the bug now', 200);
  sessionManager.addUser(u2.content);
  await run([bootstrap, u1, assistant('ack-1'), u2, nudgeMsg]);
  assert.deepEqual(deliveredPrompts[1], [
    { type: 'text', text: 'please fix the bug now' },
    { type: 'text', text: NUDGE_TEXT },
  ]);
  sessionManager.addAssistant('agy', 'main/gemini-4-neon', 'ack-2');

  // Turn 3: live-steered U3 + queued U4 + window reminder
  const u3 = realUser('steered mid-turn', 300);
  const u3Id = sessionManager.addUser(u3.content);
  route.markSteered(u3Id);
  const u4 = realUser('queued after steer', 400);
  sessionManager.addUser(u4.content);
  await run([bootstrap, u1, assistant('ack-1'), u2, nudgeMsg, assistant('ack-2'), u3, u4, windowReminderMsg]);
  assert.deepEqual(deliveredPrompts[2], [
    { type: 'text', text: 'queued after steer' },
    { type: 'text', text: REMINDER_TEXT },
  ]);
  route.close();
});

test('ordinary AGY clamps unoffered Opus/Codex efforts (xhigh/max/minimal) while scheduled routes keep strict refusal, and unlabeled isolated account is not auto-promoted to main', async (t) => {
  const suffixedSession = {
    configOptions: [{
      id: 'model',
      category: 'model',
      currentValue: 'gemini-4-neon-high',
      options: [
        { value: 'gemini-4-neon-low' },
        { value: 'gemini-4-neon-medium' },
        { value: 'gemini-4-neon-high' },
      ],
    }],
  };
  assert.equal(
    acpModelSelection(suffixedSession, 'gemini-4-neon', null, 'xhigh', { clampEffort: true }).model,
    'gemini-4-neon-high',
  );
  assert.equal(
    acpModelSelection(suffixedSession, 'gemini-4-neon', null, 'minimal', { clampEffort: true }).model,
    'gemini-4-neon-low',
  );
  assert.throws(
    () => acpModelSelection(suffixedSession, 'gemini-4-neon', scheduledAgy('agy/main/gemini-4-neon', 'xhigh')),
    /does not offer/,
  );

  // Single isolated account without explicit "main"/"default" label stays non-primary and does not capture "main"
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-primary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = path.join(root, 't3');
  await mkdir(state, { recursive: true });
  await writeFile(path.join(state, 'settings.json'), JSON.stringify({
    providerInstances: {
      'agy-rubato-lead-only': {
        driver: 'antigravity',
        displayName: 'Antigravity',
        enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [
          { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
          { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
        ],
      },
    },
  }));
  const env = { HOME: root, RUBATO_T3_STATE_DIR: state };
  const accounts = await listConfiguredAgyAccounts(env);
  assert.deepEqual(accounts.map((a) => [a.alias, a.primary, a.label]), [['agy-rubato-lead-only', false, 'agy-rubato-lead-only']]);
  await assert.rejects(
    () => resolveCompanionAgy(scheduledAgy('agy/main/gemini-4-neon'), env),
    /Could not resolve default Antigravity account/,
  );
  const resolved = await resolveCompanionAgy(scheduledAgy('agy/agy-rubato-lead-only/gemini-4-neon'), env);
  assert.equal(resolved.profile, accounts[0].profile);
});

test('H1/M3/L5: companion agy/* normalization, failed AGY restore refuses silent fallback, and catalog merge preserves enriched AGY metadata', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-h1-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = path.join(root, 't3');
  await mkdir(state, { recursive: true });
  await writeFile(path.join(state, 'settings.json'), JSON.stringify({
    rubatoAccountNames: { 'agy-rubato-lead-sub': 'sub' },
    providerInstances: {
      'agy-rubato-lead-main': {
        driver: 'antigravity',
        displayName: 'main',
        enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [
          { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
          { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
        ],
      },
      'agy-rubato-lead-sub': {
        driver: 'antigravity',
        displayName: 'Antigravity [sub]',
        enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [
          { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
          { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
        ],
      },
    },
  }));
  const env = { HOME: root, RUBATO_T3_STATE_DIR: state };

  // H1: unified picker selections from companion rooms normalize cleanly to companion AGY accounts
  const normMain = normalizeCompanionAgySelection({ instanceId: 'rubato', model: 'agy/main/gemini-4-neon-medium' });
  assert.equal(normMain.alias, 'main');
  assert.equal(normMain.model, 'gemini-4-neon-medium');
  const resolvedMain = await resolveCompanionAgy(normMain, env);
  assert.equal(resolvedMain.model, 'gemini-4-neon-medium');

  const normSub = normalizeCompanionAgySelection({ instanceId: 'rubato', model: 'agy/sub/gemini-4-neon' });
  const resolvedSub = await resolveCompanionAgy(normSub, env);
  assert.equal(resolvedSub.model, 'gemini-4-neon');
  assert.notEqual(resolvedSub.profile, resolvedMain.profile);

  // Non-AGY Pi model stays untouched for Pi modelRuntime lookup
  const claudeSel = { instanceId: 'rubato', model: 'anthropic/claude-opus-5-5' };
  assert.deepEqual(normalizeCompanionAgySelection(claudeSel), claudeSel);

  // L5: mergeAvailableAgyModels prefers enriched AGY metadata over Pi's bare active registered model
  const merged = mergeAvailableAgyModels(
    [
      { provider: 'anthropic', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { provider: 'agy', id: 'sub/gemini-4-neon', name: 'gemini-4-neon', contextWindow: 1_048_576 },
    ],
    [
      {
        provider: 'agy',
        id: 'main/gemini-4-neon',
        name: 'Neon 4',
        startThinkingLevel: 'high',
        agyAccount: { alias: 'main', label: null, primary: true },
      },
      {
        provider: 'agy',
        id: 'sub/gemini-4-neon',
        name: 'Neon 4 [sub]',
        startThinkingLevel: 'high',
        agyAccount: { alias: 'sub', label: 'sub', primary: false },
      },
    ],
  );
  const subRow = merged.find((m) => m.provider === 'agy' && m.id === 'sub/gemini-4-neon');
  assert.equal(subRow?.name, 'Neon 4 [sub]');
  assert.equal(subRow?.agyAccount?.label, 'sub');
  assert.equal(subRow?.startThinkingLevel, 'high');
  assert.equal(merged.filter((m) => m.provider === 'agy' && m.id === 'sub/gemini-4-neon').length, 1);

  // M3: failed AGY restore refuses prompts until user explicitly picks an available model
  const outputs = [];
  const dispatched = [];
  const runtime = {
    session: { isStreaming: false, model: { provider: 'anthropic', id: 'claude-opus-5-5' } },
    [AGY_RESTORE_ERROR]: 'Saved Antigravity model agy/deleted/gemini-4-neon could not be restored.',
  };
  const dispatch = createOrdinaryAgyDispatcher({
    runtime,
    metadata: { id: 'sess-m3', companion: false },
    scheduled: null,
    env,
    pendingAgyModels: new Map(),
    transport: { output: (frame) => outputs.push(frame) },
    bound: {
      dispatch: async (cmd) => {
        dispatched.push(cmd.type);
        if (cmd.type === 'set_model') {
          runtime.session.model = { provider: cmd.provider, id: cmd.modelId };
          const frame = { id: cmd.id, type: 'response', command: 'set_model', success: cmd.id !== 'rejected', data: runtime.session.model };
          acceptNativeModelResponse(runtime, frame);
          outputs.push(frame);
        } else if (cmd.type === 'prompt') {
          outputs.push({ id: cmd.id, type: 'response', command: 'prompt', success: true });
        }
      },
    },
    configureOrdinaryAgy: async () => {},
  });

  await dispatch({ id: 'p1', type: 'prompt', message: 'hello' });
  assert.deepEqual(dispatched, [], 'prompt must not silently fall through to Claude/Codex');
  assert.equal(outputs[0].success, false);
  assert.match(outputs[0].error, /agy\/deleted\/gemini-4-neon/);

  // A failed selection of the same model as Pi's fallback cannot unlock it.
  await dispatch({ id: 'rejected', type: 'set_model', provider: 'anthropic', modelId: 'claude-opus-5-5' });
  await dispatch({ id: 'blocked', type: 'prompt', message: 'still blocked' });
  assert.deepEqual(dispatched, ['set_model']);
  assert.equal(outputs.at(-1).success, false);
  dispatched.length = 0;
  // Switching to an available model clears the restore error and unblocks prompts
  await dispatch({ id: 'm1', type: 'set_model', provider: 'anthropic', modelId: 'claude-opus-5-5' });
  assert.equal(runtime[AGY_RESTORE_ERROR], undefined);
  await dispatch({ id: 'p2', type: 'prompt', message: 'hello again' });
  assert.deepEqual(dispatched, ['set_model', 'prompt']);
  assert.equal(outputs.at(-1).success, true);
});

test('M1/L4/L3/M2-mid-turn: pre-isolation non-isolated DB + brain/annotations/summaries migration, stale slot pruning, token symlink repair, speed store guards, and mid-turn 401 continue', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-m1l4-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // L3: getDefaultSpeedStore honors RUBATO_SPEED_INDEX=0 and NODE_TEST_CONTEXT
  assert.equal(getDefaultSpeedStore({ RUBATO_SPEED_INDEX: '0' }), null);
  assert.equal(getDefaultSpeedStore({ NODE_TEST_CONTEXT: 'child-v8' }), null);

  // M1 + L4: non-isolated pre-isolation companion DB lived under companion-gemini/antigravity-cli
  const profile = path.join(root, '.gemini');
  const geminiDir = path.join(profile, 'companion-gemini');
  const canonicalCli = path.join(profile, 'antigravity-cli');
  const preIsolationCli = path.join(geminiDir, 'antigravity-cli');
  await mkdir(canonicalCli, { recursive: true });
  await writeFile(path.join(canonicalCli, 'antigravity-oauth-token'), 'canonical-token-v1');

  await mkdir(path.join(preIsolationCli, 'conversations'), { recursive: true });
  await writeFile(path.join(preIsolationCli, 'conversations', 'legacy-noniso.db'), 'sqlite-noniso-db');
  await mkdir(path.join(preIsolationCli, 'brain', 'legacy-noniso'), { recursive: true });
  await writeFile(path.join(preIsolationCli, 'brain', 'legacy-noniso', 'notes.md'), 'brain-state');
  await mkdir(path.join(preIsolationCli, 'annotations'), { recursive: true });
  await writeFile(path.join(preIsolationCli, 'annotations', 'legacy-noniso.json'), '{"ok":true}');
  await writeFile(path.join(preIsolationCli, 'conversation_summaries.db'), 'summaries-db');

  // Create two 15-day-old slots: one empty/orphan (must be pruned) and one holding a thread's
  // native conversation DB (must NEVER be pruned when another session opens).
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  const staleEmptySlot = path.join(geminiDir, 'sessions', 'stale-empty-slot');
  await mkdir(staleEmptySlot, { recursive: true });
  await utimes(staleEmptySlot, fifteenDaysAgo, fifteenDaysAgo);

  const staleDbSlot = path.join(geminiDir, 'sessions', 'stale-thread-with-db');
  await mkdir(path.join(staleDbSlot, 'conversations'), { recursive: true });
  await writeFile(path.join(staleDbSlot, 'conversations', 'other-thread.db'), 'other-thread-sqlite');
  await utimes(staleDbSlot, fifteenDaysAgo, fifteenDaysAgo);

  const slot = await prepareAgyAppDataSlot({
    account: { profile, isolated: false },
    geminiDir,
    slotId: 'segno-noniso',
    sessionId: 'legacy-noniso',
  });
  assert.equal(await lstat(path.join(slot.slotDir, 'conversations', 'legacy-noniso.db')).then(() => true, () => false), false, 'never copies internal SQLite DB');
  assert.equal(await lstat(path.join(slot.slotDir, 'brain')).then(() => true, () => false), false, 'never copies internal brain state');
  assert.equal(await lstat(path.join(slot.slotDir, 'annotations')).then(() => true, () => false), false, 'never copies internal annotations');
  assert.equal(await lstat(path.join(slot.slotDir, 'conversation_summaries.db')).then(() => true, () => false), false, 'never copies internal summaries DB');
  assert.equal(await lstat(staleEmptySlot).then(() => true, () => false), false, 'stale empty/orphan slot pruned');
  assert.equal(
    await readFile(path.join(staleDbSlot, 'conversations', 'other-thread.db'), 'utf8'),
    'other-thread-sqlite',
    '15-day-old slot holding a thread conversation DB must be preserved',
  );

  // L4: if agy replaces the auth token symlink with a regular file, prepareAgyAppDataSlot never
  // overwrites the canonical shared token (which may belong to a re-login) and restores the link.
  const slotTokenPath = path.join(slot.slotDir, 'antigravity-oauth-token');
  await rm(slotTokenPath);
  await writeFile(slotTokenPath, 'stale-slot-account-A-token');
  const newerTime = new Date(Date.now() + 5_000);
  await utimes(slotTokenPath, newerTime, newerTime);
  await prepareAgyAppDataSlot({
    account: { profile, isolated: false },
    geminiDir,
    slotId: 'segno-noniso',
    sessionId: 'legacy-noniso',
  });
  await assertSharedFile(slotTokenPath, path.join(canonicalCli, 'antigravity-oauth-token'));
  assert.equal(
    await readFile(path.join(canonicalCli, 'antigravity-oauth-token'), 'utf8'),
    'canonical-token-v1',
    'canonical shared token must never be overwritten by a slot regular file',
  );

  // Sign-out: when canonical token is removed, stale slot token/symlink is also removed
  await rm(path.join(canonicalCli, 'antigravity-oauth-token'));
  await rm(slotTokenPath);
  await writeFile(slotTokenPath, 'leftover-after-signout');
  await prepareAgyAppDataSlot({
    account: { profile, isolated: false },
    geminiDir,
    slotId: 'segno-noniso',
    sessionId: 'legacy-noniso',
  });
  assert.equal(
    await lstat(slotTokenPath).then(() => true, () => false),
    false,
    'stale slot token file removed when canonical token is absent (sign-out)',
  );

  // M2 mid-turn: 401 AFTER tool execution uses "continue" (never replays completed tool side effects)
  const midSession = makeSessionManager('mid-401');
  midSession.addUser('run dangerous write');
  const midPrompts = [];
  let midAttempt = 0;
  let activeEndpoint;
  const midRoute = createCompanionAgyProvider({
    ordinary: true,
    modelId: 'main/gemini-4-neon',
    account: { model: 'gemini-4-neon' },
    sessionManager: midSession,
    createAssistantMessageEventStream: makeStreamFactory(),
    getCurrentSystemPrompt: () => 'sys',
    markResolved() {},
    open: async ({ sessionId }) => {
      const n = ++midAttempt;
      let closed = false;
      return {
        sessionId: sessionId ?? 'mid-native',
        startedAt: Date.now(),
        get closed() { return closed; },
        close() { closed = true; },
        prompt: async ({ prompt, onUpdate }) => {
          midPrompts.push(prompt[0].text);
          if (n === 1) {
            await activeEndpoint.executeTool('write', { path: 'a.txt' }, {});
            closed = true;
            throw new Error('401 UNAUTHENTICATED');
          }
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'finished after retry' } });
        },
      };
    },
  });
  const midRes = await midRoute.config.streamSimple(midRoute.config.models[0], {
    messages: [{ role: 'user', content: 'run dangerous write' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'wrote' }] }),
    providerOpenSessionMcp: async (opts) => {
      activeEndpoint = opts;
      return { url: 'http://127.0.0.1/mcp', headers: [{ value: `Bearer mid-${midAttempt}` }], close() {} };
    },
  }).result;
  assert.equal(midRes.stopReason, 'stop');
  assert.deepEqual(midPrompts, ['run dangerous write', 'continue']);
  midRoute.close();
});

test('picker model ids use immutable instanceId so renaming labels or colliding names never switches or breaks saved threads (#58)', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-issue58-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = path.join(root, 't3');
  await mkdir(state, { recursive: true });
  const settingsPath = path.join(state, 'settings.json');
  const writeCfg = async (accountNames) => {
    await writeFile(settingsPath, JSON.stringify({
      rubatoAccountNames: accountNames,
      providerInstances: {
        'agy-cli-lead': {
          driver: 'antigravity', displayName: 'Antigravity', enabled: true,
          config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
          environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }],
        },
        'agy-iso-1': {
          driver: 'antigravity', displayName: 'Antigravity [iso]', enabled: true,
          config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
          environment: [
            { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
            { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
          ],
        },
      },
    }));
  };
  const env = { HOME: root, RUBATO_T3_STATE_DIR: state };

  // Case 1: isolated labeled "default", CLI labeled "work".
  await writeCfg({ 'agy-iso-1': 'default', 'agy-cli': 'work' });
  const beforeModels = await listConfiguredAgyModels(env);
  const isoPickerRow = beforeModels.find((m) => m.name === 'Neon 4');
  const cliPickerRow = beforeModels.find((m) => m.name === 'Neon 4 [work]');
  assert.equal(isoPickerRow?.id, 'agy-iso-1/gemini-4-neon');
  assert.equal(cliPickerRow?.id, 'agy-cli-lead/gemini-4-neon');

  const isoResolved = await resolveCompanionAgy(scheduledAgy(`agy/${isoPickerRow.id}`), env);
  const cliResolved = await resolveCompanionAgy(scheduledAgy(`agy/${cliPickerRow.id}`), env);
  assert.equal(isoResolved.isolated, true, 'picker primary row resolves to the isolated account it displayed');
  assert.equal(cliResolved.isolated, false, 'picker CLI row resolves to the CLI account it displayed');
  assert.notEqual(isoResolved.profile, cliResolved.profile);

  // Legacy agy/main/... still resolves to the primary account (isolated "default").
  const legacyMain = await resolveCompanionAgy(scheduledAgy('agy/main/gemini-4-neon'), env);
  assert.equal(legacyMain.profile, isoResolved.profile);

  // Case 2: rename CLI label from "work" to "office", and even name isolated account "agy-cli-lead".
  await writeCfg({ 'agy-iso-1': 'agy-cli-lead', 'agy-cli': 'office' });
  const afterModels = await listConfiguredAgyModels(env);
  const cliRenamedRow = afterModels.find((m) => m.id === cliPickerRow.id);
  assert.equal(cliRenamedRow?.name, 'Neon 4', 'CLI becomes primary when isolated drops "default" label');

  // Saved picker ID still resolves to the exact CLI instance (never hijacked by isolated label collision).
  const cliAfterRename = await resolveCompanionAgy(scheduledAgy(`agy/${cliPickerRow.id}`), env);
  assert.equal(cliAfterRename.isolated, false);
  assert.equal(cliAfterRename.profile, cliResolved.profile);

  // Saved isolated ID still resolves to the exact isolated instance.
  const isoAfterRename = await resolveCompanionAgy(scheduledAgy(`agy/${isoPickerRow.id}`), env);
  assert.equal(isoAfterRename.isolated, true);
  assert.equal(isoAfterRename.profile, isoResolved.profile);

  // Removed legacy alias fails explicitly rather than silently binding to another account.
  await assert.rejects(
    () => resolveCompanionAgy(scheduledAgy('agy/work/gemini-4-neon'), env),
    /Unknown Antigravity account alias "work"/,
  );
});

test('sole isolated sub2 account keeps its [sub2] picker label and refuses legacy main/default routes', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agy-sole-sub2-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = path.join(root, 't3');
  await mkdir(state, { recursive: true });
  await writeFile(path.join(state, 'settings.json'), JSON.stringify({
    providerInstances: {
      'agy-rubato-lead-sub2': {
        driver: 'antigravity',
        displayName: 'Antigravity [sub2]',
        enabled: true,
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [
          { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
          { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
        ],
      },
    },
  }));

  const env = { HOME: root, RUBATO_T3_STATE_DIR: state };
  const accounts = await listConfiguredAgyAccounts(env);
  assert.deepEqual(
    accounts.map((a) => ({ id: a.instanceId, primary: a.primary, alias: a.alias, label: a.label })),
    [{ id: 'agy-rubato-lead-sub2', primary: false, alias: 'sub2', label: 'sub2' }],
  );

  const models = await listConfiguredAgyModels(env);
  assert.deepEqual(
    models.map((m) => [m.id, m.name, m.agyAccount.primary, m.agyAccount.label]),
    [
      ['agy-rubato-lead-sub2/gemini-4-neon', 'Neon 4 [sub2]', false, 'sub2'],
      ['agy-rubato-lead-sub2/gemini-4-carbon', 'Carbon 4 [sub2]', false, 'sub2'],
      ['agy-rubato-lead-sub2/gemini-4-argon', 'Argon 4 [sub2]', false, 'sub2'],
      ['agy-rubato-lead-sub2/gemini-helium', 'Helium 4 [sub2]', false, 'sub2'],
      ['agy-rubato-lead-sub2/gemini-4-hydrogen', 'Hydrogen 4 [sub2]', false, 'sub2'],
      ['agy-rubato-lead-sub2/claude-opus-5-5', 'Opus 5.5 (Antigravity) [sub2]', false, 'sub2'],
      ['agy-rubato-lead-sub2/claude-sonnet-5-5', 'Sonnet 5.5 (Antigravity) [sub2]', false, 'sub2'],
    ],
  );
  for (const slug of ['claude-opus-5-5', 'claude-sonnet-5-5']) {
    const row = models.find((m) => m.id === `agy-rubato-lead-sub2/${slug}`);
    assert.equal(row?.startThinkingLevel, 'high');
    assert.deepEqual(row?.thinkingLevelMap, { low: 'low', medium: 'medium', high: 'high' });
  }

  for (const mainModel of ['agy/main/gemini-4-neon', 'agy/default/gemini-4-neon']) {
    await assert.rejects(
      () => resolveCompanionAgy(scheduledAgy(mainModel), env),
      /Could not resolve default Antigravity account/,
    );
  }

  const byAlias = await resolveCompanionAgy(scheduledAgy('agy/sub2/gemini-4-neon'), env);
  const byInstanceId = await resolveCompanionAgy(scheduledAgy('agy/agy-rubato-lead-sub2/gemini-4-neon'), env);
  assert.equal(byAlias.isolated, true);
  assert.equal(byAlias.profile, byInstanceId.profile);
});

for (const terminal of ['end_turn', 'cancelled', 'rejected', 'permission race']) {
  test(`native guide needs an absorbed ACP steer and tracks its final ${terminal} outcome`, { timeout: 10000 }, async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'rb-guide-ack-'));
    const peer = path.join(root, 'peer.mjs');
    await writeFile(peer, `
      import { createInterface } from 'node:readline';
      const out = data => console.log(JSON.stringify(data));
      const sessionId = 'guide';
      const update = update => out({ method: 'session/update', params: { sessionId, update } });
      let first, steer;
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, result } = JSON.parse(line);
        if (method === 'session/new') out({ id, result: { sessionId, configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }] } });
        else if (method === 'session/prompt' && !first) {
          first = id;
          update({ sessionUpdate: 'tool_call', toolCallId: 'guide', kind: 'read' });
          out({ id: 'permission', method: 'session/request_permission', params: { sessionId,
            toolCall: { toolCallId: 'guide', kind: 'read', name: 'read_file', rawInput: { Path: '/skills/model-guide/SKILL.md' } },
            options: [{ kind: 'allow_once', optionId: 'yes' }] } });
        } else if (id === 'permission') {
          if (result.outcome.optionId !== 'yes') process.exit(1);
          if (${terminal === 'permission race'}) {
            update({ sessionUpdate: 'tool_call', toolCallId: 'other', kind: 'read' });
            out({ id: 'other', method: 'session/request_permission', params: { sessionId,
              toolCall: { toolCallId: 'other', kind: 'read', name: 'read_file', rawInput: { Path: '/screenshot.png' } },
              options: [{ kind: 'allow_once', optionId: 'yes' }] } });
          }
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'guide', status: 'completed' });
        } else if (id === 'other') {
          if (result.outcome.optionId !== 'yes') process.exit(1);
        } else if (method === 'session/prompt' && ${terminal === 'permission race'} && !steer) {
          steer = id;
          out({ id, error: { code: -1, message: "Can't add this prompt to session guide: the running prompt is waiting for a permission or question answer" } });
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'other', status: 'completed' });
          out({ id: first, result: { stopReason: 'end_turn' } });
        } else if (method === 'session/prompt' && ${terminal === 'permission race'}) {
          out({ id, result: { stopReason: 'end_turn' } });
        } else if (method === 'session/prompt') steer = id;
        else if (method === 'mock/absorb') out({ id: first, result: { stopReason: 'end_turn' } });
        else if (method === 'mock/finish') out(${JSON.stringify(terminal)} === 'rejected'
          ? { id: steer, error: { code: -1, message: 'steer rejected' } }
          : { id: steer, result: { stopReason: ${JSON.stringify(terminal)} } });
        else out({ id, result: {} });
      }
    `);
    const manager = makeSessionManager();
    const handlers = {};
    // A forwarded worker uses the peer's allocation. Exercise the local guide gate even on a VM.
    await writeFile(path.join(root, 'cua-driver'), '', { mode: 0o700 });
    installModelGuideRuntime({ on: (name, fn) => { handlers[name] = fn; } }, {
      env: { HOME: root, PATH: root }, platform: 'darwin', connected: new Set(['agy']),
    });
    const ctx = { sessionManager: manager };
    const gate = () => handlers.tool_call({ toolName: 'computer_use' }, ctx);
    handlers.agent_start({}, ctx);
    const sent = Promise.withResolvers(), journal = Promise.withResolvers();
    const permission = Promise.withResolvers(), writes = [];
    let child, closed;
    const route = createCompanionAgyProvider({
      ordinary: true, account: { model: HYDROGEN }, sessionManager: manager,
      createAssistantMessageEventStream: makeStreamFactory(), getCurrentSystemPrompt: () => 'system',
      markResolved(block) { block.resolved = true; },
      open: async opts => {
        const conn = await openCompanionAgy({ ...opts, availableCommandsWaitMs: 0,
          account: { home: root, profile: path.join(root, 'profile'), command: '/official/agy', model: 'gemini-4-neon' },
          spawnProcess(_cmd, _args, options) {
            child = spawn(process.execPath, [peer], options);
            const write = child.stdin.write.bind(child.stdin);
            child.stdin.write = (line, ...args) => {
              writes.push(JSON.parse(line));
              return write(line, ...args);
            };
            closed = once(child, 'close');
            return child;
          },
        });
        const steer = conn.steer;
        conn.steer = (...args) => { const ok = steer(...args); sent.resolve(ok); return ok; };
        return conn;
      },
    });
    t.after(async () => { route.close(); await closed; await rm(root, { recursive: true, force: true }); });
    manager.addUser('read guide');
    const stream = route.config.streamSimple(route.config.models[0], { messages: [{ role: 'user', content: 'read guide' }] }, {
      providerExecCwd: root, providerExecAgentDir: root, providerNativeReadAllowed: () => true,
      providerAuthorizeNativeRead: async (_, file) => file === '/screenshot.png' ? permission.promise : true,
      providerExecuteTool: () => assert.fail('no tool replay'),
      providerOpenSessionMcp: async () => ({ url: 'http://localhost/', headers: [{ value: 'test' }], close() {} }),
      onToolResult: result => journal.resolve(result),
    });
    assert.equal(await Promise.race([sent.promise, stream.result]), true);
    assert.equal((await gate()).block, true);
    if (terminal === 'permission race') {
      assert.equal(writes.filter(w => w.method === 'session/prompt').length, 1);
      assert.equal(route.steer({ text: 'keep working' }), true);
      assert.equal(writes.filter(w => w.method === 'session/prompt').length, 1);
      permission.resolve(true);
      const message = await stream.result;
      assert.notEqual(message.stopReason, 'error');
      assert.equal(child.killed, false);
      assert.equal((await gate()).block, true);
      assert.equal((await journal.promise).details.modelGuideAllocationStamp, undefined);
      assert.deepEqual(writes.filter(w => w.id === 'other' || w.method === 'session/prompt').map(w => w.method ?? w.id),
        ['session/prompt', 'other', 'session/prompt', 'session/prompt']);
      return;
    }
    child.stdin.write('{"method":"mock/absorb"}\n');
    const result = await journal.promise;
    assert.ok(result.details.modelGuideAllocationStamp);
    assert.equal(await gate(), undefined);
    child.stdin.write('{"method":"mock/finish"}\n');
    await stream.result;
    assert.equal(Boolean(result.details.modelGuideAllocationStamp), terminal === 'end_turn');
    assert.equal(Boolean((await gate())?.block), terminal !== 'end_turn');
  });
}
