import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TerminalProcess } from '../../../pi-server/src/terminal-process.mjs';
const root = process.argv[2];
const load = file => import(pathToFileURL(path.join(root, file)).href);
const base = 'node_modules/@earendil-works/pi-coding-agent/dist/';
const sdk = await load(base + 'index.js');
const { AgentSessionRuntime } = await load(base + 'core/agent-session-runtime.js');
const { InteractiveMode } = await load(base + 'modes/interactive/interactive-mode.js');
const { initTheme, stopThemeWatcher } = await load(base + 'modes/interactive/theme/theme.js');
const { createUiScope } = await load('rubato-features/session-ui/context.mjs');
globalThis.fetch = () => { throw new Error('No model/network calls allowed'); };
const stdout = process.stdout.write;
const signals = ['SIGTERM', 'SIGINT', 'SIGHUP', 'uncaughtException'].map(name => process.listenerCount(name));
const entries = [];
try {
  for (let i = 0; i < 2; i++) {
    const cwd = path.join(process.cwd(), `project-${i}`), agentDir = process.env.PI_CODING_AGENT_DIR;
    await mkdir(cwd, { recursive: true }); await mkdir(agentDir, { recursive: true });
    const settingsManager = sdk.SettingsManager.inMemory({ quietStartup: true, theme: i ? 'light' : 'dark' });
    const modelRuntime = await sdk.ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
      noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true });
    await resourceLoader.reload();
    const created = await sdk.createAgentSession({ cwd, agentDir, settingsManager, modelRuntime, resourceLoader, sessionManager: sdk.SessionManager.create(cwd, path.join(cwd, "sessions")) });
    const runtime = new AgentSessionRuntime(created.session, { cwd, agentDir, settingsManager, modelRuntime, resourceLoader }, async () => { throw new Error('No switch in this fixture'); });
    const frames = []; let exits = 0, mode;
    const terminal = new TerminalProcess({ rows: 24 + i, columns: 80 + i * 20, pid: process.pid, cwd: () => cwd,
      send: frame => { frames.push(frame); }, onExit: () => { exits++; mode.onInputCallback?.(''); } });
    const scope = createUiScope({ process: terminal, env: { ...process.env, TERM: 'xterm-256color', PI_PROGRAM_STATUS: '1' } }); terminal.scope = scope;
    scope.run(() => { initTheme(i ? 'light' : 'dark'); mode = new InteractiveMode(runtime, { tuiMode: i ? 'fullscreen' : 'regular', programResumeToken: 'fixture-' + i, programResumeFlags: ['--no-extensions'] }); });
    entries.push({ mode, runtime, terminal, scope, frames, exits: () => exits });
    await scope.run(() => mode.init());
  }
  entries[0].terminal.input('first-only'); entries[1].terminal.input('second-only');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(entries[0].mode.editor.getText(), 'first-only');
  assert.equal(entries[1].mode.editor.getText(), 'second-only');
  for (let i = 0; i < 2; i++) {
    const text = entries[i].frames.filter(frame => frame.type === 'output').map(frame => frame.data).join('');
    assert.ok(text.includes(i ? 'second-only' : 'first-only'), 'native renderer paints the input');
    assert.equal(text.includes(i ? 'first-only' : 'second-only'), false);
  }
  // Exercise the actual terminal writer, not just the OSC formatters. A new session
  // cannot register a resume command until the first message creates its file.
  const output = entry => entry.frames.filter(frame => frame.type === 'output').map(frame => frame.data).join('');
  for (const entry of entries) {
    const { mode, scope, runtime } = entry;
    const manager = runtime.session.sessionManager;
    assert.match(output(entry), /\x1b\]7501;state=idle/);
    assert.doesNotMatch(output(entry), /\x1b\]7577;/);
    await scope.run(async () => {
      await mode.handleEvent({ type: 'agent_start' });
      manager.appendMessage({ role: 'user', content: 'resume fixture', timestamp: Date.now() });
      await mode.handleEvent({ type: 'agent_settled', aborted: false });
    });
    await new Promise(resolve => setImmediate(resolve));
    const text = output(entry);
    assert.match(text, /\x1b\]7501;state=working.*?\x1b\]7501;state=done/s);
    const reports = [...text.matchAll(/\x1b\]7577;pid=\d+:time=\d+:argv=([^:]+):cwd=([^:]+):mac=/g)];
    assert.equal(reports.length, 1);
    const decode = part => Buffer.from(part, 'base64').toString();
    const args = reports[0][1].split(',').map(decode);
    assert.deepEqual(args.slice(-5), ['--session-dir', manager.getCustomSessionDir(), '--session', manager.getSessionId(), '--no-extensions']);
    const reopened = sdk.SessionManager.open(manager.getSessionFile());
    assert.equal(reopened.getCwd(), manager.getCwd());
    assert.equal(decode(reports[0][2]), reopened.getCwd());
  }
  // A reset must settle native dialogs even with NO remote-control extension.
  for (const [method, args, expected] of [
    ['select', ['Pick', ['yes', 'no']], undefined], ['confirm', ['Confirm', 'Continue?'], false],
    ['input', ['Input', 'placeholder'], undefined], ['editor', ['Editor', 'prefill'], undefined],
  ]) {
    const pending = entries[0].scope.run(() => entries[0].mode.createExtensionUIContext()[method](...args));
    entries[0].scope.run(() => entries[0].mode.resetExtensionUI());
    assert.equal(await pending, expected);
  }
  const stacked = entries[0].scope.run(() => {
    const ui = entries[0].mode.createExtensionUIContext();
    return [ui.input('First'), ui.confirm('Second', 'Continue?')];
  });
  entries[0].scope.run(() => entries[0].mode.resetExtensionUI());
  assert.deepEqual(await Promise.all(stacked), [undefined, false]);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(output(entries[0]), /\x1b\]7501;state=blocked:.*?kind=permission.*?\x1b\]7501;state=done/s);
  assert.doesNotMatch(output(entries[1]), /\x1b\]7501;state=blocked/);
  let resolveFactory, disposed = 0;
  const component = { render: () => ['custom'], invalidate() {}, dispose() { disposed++; } };
  const pendingCustom = entries[0].scope.run(() => entries[0].mode.showExtensionCustom(
    () => new Promise(resolve => { resolveFactory = resolve; }), { overlay: true }));
  await new Promise(resolve => setImmediate(resolve));
  entries[0].scope.run(() => entries[0].mode.resetExtensionUI());
  assert.equal(await pendingCustom, undefined);
  resolveFactory(component); await new Promise(resolve => setImmediate(resolve));
  assert.equal(disposed, 1, 'late custom component must be disposed instead of reopening a stale view');
  await assert.rejects(entries[0].scope.run(() => entries[0].mode.showExtensionCustom(() => { throw new Error('custom failure'); })), /custom failure/);
  assert.equal(entries[0].mode.rubatoCustomClosers.size, 0);
  assert.equal(entries[1].mode.editor.getText(), 'second-only');
  await entries[0].scope.run(() => entries[0].mode.shutdown());
  assert.equal(entries[0].exits(), 1); assert.equal(entries[1].exits(), 0);
  entries[1].terminal.input('-alive');
  assert.equal(entries[1].mode.editor.getText(), 'second-only-alive');
  assert.match(output(entries[0]), /\x1b\]7577;[^\x1b]+:clear=1:/, 'interactive quit forgets resume');
  await entries[1].scope.run(() => entries[1].mode.shutdown({ fromSignal: true }));
  assert.doesNotMatch(output(entries[1]), /\x1b\]7577;[^\x1b]+:clear=1:/, 'terminal loss retains resume');
  assert.equal(process.stdout.write, stdout);
  assert.deepEqual(['SIGTERM', 'SIGINT', 'SIGHUP', 'uncaughtException'].map(name => process.listenerCount(name)), signals);
  process.stdout.write('NATIVE_UI_ISOLATION_OK\n');
} finally {
  for (const entry of entries) {
    await entry.scope.run(async () => { if (!entry.exits()) await entry.mode.shutdown(); stopThemeWatcher(); });
    entry.terminal.closeStreams();
  }
}
