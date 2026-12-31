import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireDesktopLease, nativeDriver, withDesktop } from './src/research/desktop-runtime.mjs';
import { cancelInlineDesktop, saveWorkerResult, workerFiles, workerProgress, watchWorkerStop } from './src/research/worker-control.mjs';
import { processesAlive, reconcileDesktopOrphan } from './src/research/desktop-process.mjs';
import { runWorkerWithFailover } from './src/research/worker-models.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mayMutateDesktop, buildWorkerEnv, runPiCuaAttempt, workerError } from './src/research/cua-worker-run.mjs';
import { registerResearchTools } from './src/research/index.mjs';
import { BROWSER_AGENT, COMPUTER_USE, WORKER_STOP, prepareResearch, researchArtifacts, researchJobs } from './src/research/jobs.mjs';

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'desktop-worker-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

test('Pi isolation and bounded stderr retain the startup cause, not the task or credentials', async t => {
	const dir = fixture(t);
	const piCli = join(dir, 'fake.mjs');
	writeFileSync(piCli, 'console.error(process.env.RUBATO_CONTEXT_MODE, "startup failed: missing overlay", "Bearer tok123", "my draft");process.exitCode=1;');
	const result = await runPiCuaAttempt({ piCli, workerEnv: buildWorkerEnv({ ...process.env, HOME: dir, RUBATO_CONTEXT_MODE: 'notes' }),
		dir, session: 'test', thinking: 'low', model: 'test/model', prompt: 'my draft', timeoutMs: 5000, progress() {} });
	assert.equal(result.ok, false);
	assert.match(result.error, /summary startup failed: missing overlay/);
	assert.doesNotMatch(result.error, /tok123|my draft/);
	assert.doesNotMatch(workerError(new Error('token=xyz /Users/secret/abc joe@example.org')), /xyz|secret|joe/);
});

test('desktop continuation cannot follow an escaped job directory', { skip: !['darwin','win32'].includes(process.platform) }, async t => {
	const root = fixture(t), outside = fixture(t), run = join(root, 'next');
	mkdirSync(run);
	writeFileSync(join(outside, 'worker-result.json'), JSON.stringify({ backend: 'cua', ok: true }));
	symlinkSync(outside, join(root, 'previous123'), 'junction');
	await assert.rejects(prepareResearch(COMPUTER_USE, { prompt: 'test', continue_id: 'previous123' }, root, run), /Cannot continue/);
});

test('desktop lease excludes other jobs and aborts a queued worker without disturbing the owner', async t => {
	const lockPath = join(fixture(t), 'desktop.sqlite');
	const stop = new AbortController();
	const owner = await acquireDesktopLease({ lockPath, signal: stop.signal });
	t.after(() => owner.release());
	await assert.rejects(acquireDesktopLease({ lockPath, signal: stop.signal, onWaiting: () => stop.abort() }), /aborted/);
	assert.ok(owner.held);
});

test('native health uses explicit JSON and orphan cleanup ends only the previous owned label', async t => {
	const root = fixture(t), dir = fixture(t), calls = [];
	const orphan = 'rubato-' + 'f'.repeat(32);
	const ledger = join(root, 'desktop-owner.json');
	writeFileSync(ledger, JSON.stringify({ session: orphan }));
	const call = nativeDriver({}, async (_, args) => { calls.push(args); return { stdout: '{}' }; });
	const res = await withDesktop({ root, dir, timeoutMs: 3000, call }, async session => {
		assert.equal(JSON.parse(readFileSync(ledger)).session, session);
		return { ok: true };
	});
	assert.ok(res.ok);
	assert.deepEqual(calls[0], ['call', 'health_report', '{}']);
	assert.deepEqual(calls.map(args => args[1]), ['health_report', 'end_session', 'start_session', 'end_session']);
	assert.equal(JSON.parse(calls[1][2]).session, orphan);
	assert.equal(JSON.parse(calls[2][2]).session, JSON.parse(calls[3][2]).session);
	assert.equal(existsSync(ledger), false);
});

test('interrupted input leaves a durable uncertainty fence and cannot fail over or replay', async t => {
	const root = fixture(t), dir = fixture(t);
	const opts = { root, dir, timeoutMs: 3000, call: async () => ({}) };
	const result = await withDesktop(opts, async () => ({ ok: false, stopped: true, toolCalls: 1 }));
	assert.equal(result.delivery_uncertain, true);
	assert.equal((await withDesktop(opts, () => assert.fail('replayed'))).delivery_uncertain, true);
	let attempts = 0;
	await runWorkerWithFailover({ candidates: ['a/one', 'b/two'], runCandidate: async () => {
		attempts++;
		return { ok: false, turns: 0, delivery_uncertain: true, error: 'quota exceeded' };
	} });
	assert.equal(attempts, 1);
});

test('a replayed tool call attaches to its existing desktop receipt instead of spawning again', { skip: !['darwin','win32'].includes(process.platform) }, async t => {
	const root = fixture(t), path = join(root, 'saved.jsonl');
	let starts = 0;
	const jobs = researchJobs({ start: () => { starts++; return process.pid; } });
	t.after(() => jobs.close());
	jobs.open(path, () => {});
	const submit = () => jobs.submit(path, COMPUTER_USE, { model: 'test/model', prompt: 'fixture' }, root, 'same-call');
	const first = await submit();
	const second = await submit();
	assert.equal(first.id, second.id);
	assert.equal(second.existing, true);
	assert.equal(starts, 1);
});

test('main-process mailbox stops the real worker watch without renderer or bridge', async t => {
	const root = fixture(t), dir = fixture(t);
	const result = await withDesktop({ root, dir, timeoutMs: 3000, call: async () => ({}) }, session =>
		new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('stop not forwarded')), 1500);
			const off = watchWorkerStop(dir, () => {
				off();
				clearTimeout(timer);
				resolve({ ok: false, stopped: true });
			});
			const mailbox = join(root, 'desktop-workers', session);
			assert.equal(JSON.parse(readFileSync(mailbox + '.json')).pid, process.pid);
			writeFileSync(mailbox + '.stop', '');
		}));
	assert.equal(result.stopped, true);
	assert.equal(result.delivery_uncertain, undefined);
});

test('a surviving orphan child fences new launches without killing processes by stored PID', async t => {
	const root = fixture(t), dir = fixture(t), calls = [];
	const ledger = join(root, 'desktop-owner.json');
	writeFileSync(ledger, JSON.stringify({ session: 'rubato-' + 'a'.repeat(32), child: process.pid }));
	await assert.rejects(withDesktop({ root, dir, timeoutMs: 3000, call: async name => calls.push(name) },
		() => assert.fail('must not start')), /still running/);
	assert.deepEqual(calls, ['health_report', 'end_session']);
	assert.ok(existsSync(ledger));
});

test('macOS starts with cursor_badge only by default, sends cursor_motion only on valid override, and retries on 0.88+ invalid_arguments', async t => {
	for (const [platform, override, rejectFirst] of [['darwin', undefined, false], ['darwin', '0', true], ['darwin', '65', false], ['win32', undefined, false]]) {
		const starts = [];
		const call = async (tool, args) => {
			if (tool === 'start_session') {
				starts.push(args);
				if (rejectFirst && starts.length === 1) throw new Error('unsupported cursor_badge');
			}
			return {};
		};
		const result = await withDesktop({ root: fixture(t), dir: fixture(t), timeoutMs: 3000, call,
			platform, env: { RUBATO_CUA_GLIDE_MS: override } }, async session => ({ ok: true, session }));
		const { session } = result;
		assert.ok(result.ok);
		const withBadge = { session, cursor_badge: { show_session_label: false } };
		const expectedStarts = platform !== 'darwin'
			? [{ session }]
			: override === '65'
				? [{ ...withBadge, cursor_motion: { timing: 'fixed', glide_duration_ms: 65, dwell_after_click_ms: 0, arc_size: 0, idle_hide_ms: 3000 } }]
				: rejectFirst
					? [withBadge, { session }]
					: [withBadge];
		assert.deepEqual(starts, expectedStarts);
	}

	// Real cua-driver 0.88.0+ shape: exit 1, empty stderr, { code, detail, tool } on stdout.
	const starts = [];
	const call = nativeDriver({}, async (_, [, tool, rawArgs]) => {
		if (tool !== 'start_session') return { stdout: '{}' };
		const parsed = JSON.parse(rawArgs);
		starts.push(parsed);
		if (parsed.cursor_motion) {
			const stdout = JSON.stringify({
				code: 'invalid_arguments',
				detail: 'unknown field `cursor_motion`, expected `session` or `cursor_badge`',
				tool: 'start_session',
			});
			throw Object.assign(new Error(`Command failed: cua-driver call start_session ${rawArgs}`), { stdout, stderr: '' });
		}
		return { stdout: JSON.stringify({ active: true, session: parsed.session, cursor_badge: parsed.cursor_badge }) };
	});
	const fallback = await withDesktop({ root: fixture(t), dir: fixture(t), timeoutMs: 3000, call,
		platform: 'darwin', env: { RUBATO_CUA_GLIDE_MS: '65' } }, async session => ({ ok: true, session }));
	assert.ok(fallback.ok);
	assert.equal(starts.length, 2);
	assert.ok(starts[0].cursor_motion);
	assert.deepEqual(starts[1], { session: fallback.session, cursor_badge: { show_session_label: false } });
});

test('a verified result is durable before end_session, even when cleanup fails', async t => {
	const root = fixture(t), dir = fixture(t);
	let persisted;
	const call = async tool => {
		if (tool === 'end_session') {
			persisted = JSON.parse(readFileSync(workerFiles(dir).result));
			throw new Error('connection lost token=hidden');
		}
		return {};
	};
	const result = await withDesktop({ root, dir, timeoutMs: 10000, call }, async () => ({ ok: true, answer: 'verified' }));
	assert.equal(persisted.answer, 'verified');
	assert.equal(persisted.shutdownConfirmed, false);
	assert.equal(result.shutdownConfirmed, true);
	assert.equal(persisted.session, result.session);
	assert.ok(result.ok);
	assert.match(result.cleanupError, /connection lost/);
	assert.doesNotMatch(result.cleanupError, /hidden/);
	assert.ok(existsSync(join(root, 'desktop-owner.json')));
	assert.ok(!existsSync(join(dir, 'desktop-pending')));
});

test('provider failure only fences a possible write, not inspection or pre-dispatch cancellation', async t => {
	const root = fixture(t);
	const reads = ['list_apps', 'list_windows', 'get_window_state', 'health_report', 'verify_state'].map(tool => 'call ' + tool + " '{}'");
	for (const command of [...reads, '--help', 'describe click', 'list-tools', 'status', 'permissions status --json']) {
		assert.equal(mayMutateDesktop('bash', { command: 'cua-driver ' + command }), false, command);
	}
	for (const command of ['cua-driver status && other', 'cua-driver call list_apps {} > out', 'unknown', 'cua-driver call click {}']) {
		assert.equal(mayMutateDesktop('bash', { command }), true);
	}
	for (const [toolName, command, ok, uncertain] of [[null, '', false, false], ['read', '', false, false],
		['bash', 'cua-driver status', false, false], ['bash', 'unknown', false, true], ['bash', 'unknown', true, false]]) {
		const dir = fixture(t);
		let dispatched = false;
		const progress = workerProgress(dir, { onTool: (tool, args) => { dispatched ||= mayMutateDesktop(tool, args); } });
		const result = await withDesktop({ root, dir, timeoutMs: 10000, call: async () => ({}), wasDispatched: () => dispatched }, async () => {
			if (toolName) progress(JSON.stringify({ type: 'tool_execution_start', toolName, args: { command } }) + '\n');
			return { ok, stopped: !toolName, toolCalls: toolName ? 1 : 0, error: 'lost provider' };
		});
		assert.equal(Boolean(result.delivery_uncertain), uncertain);
		assert.equal(existsSync(join(dir, 'desktop-pending')), uncertain);
	}
});

test('structured driver refusals preserve causes and never retry unrelated errors', async t => {
	for (const nonzero of [true, false]) {
		let starts = 0;
		const call = nativeDriver({}, async (_, [, tool]) => {
			if (tool !== 'start_session') return { stdout: '{}' };
			starts++;
			const stdout = JSON.stringify({ error: { code: 'NOT_ALLOWED', message: 'Accessibility denied API key: confidential' } });
			if (nonzero) throw Object.assign(new Error('driver exited'), { stdout });
			return { stdout };
		});
		await assert.rejects(withDesktop({ root: fixture(t), dir: fixture(t), timeoutMs: 10000, platform: 'darwin', call }, assert.fail), error => {
			assert.match(error.message, /NOT_ALLOWED: Accessibility denied/);
			assert.doesNotMatch(error.message, /confidential/);
			return true;
		});
		assert.equal(starts, 1);
	}
	let v88Starts = 0;
	const v88Call = nativeDriver({}, async (_, [, tool]) => {
		if (tool !== 'start_session') return { stdout: '{}' };
		v88Starts++;
		const stdout = JSON.stringify({ code: 'invalid_arguments', detail: 'bad session API key: confidential', tool: 'start_session' });
		throw Object.assign(new Error('Command failed: cua-driver call start_session {}'), { stdout, stderr: '' });
	});
	await assert.rejects(withDesktop({ root: fixture(t), dir: fixture(t), timeoutMs: 10000, platform: 'darwin', call: v88Call }, assert.fail), error => {
		assert.match(error.message, /invalid_arguments: bad session/);
		assert.doesNotMatch(error.message, /confidential/);
		return true;
	});
	assert.equal(v88Starts, 1);
	const message = workerError('Authorization: Basic dXNlcjpzZWNyZXQ= API key: sk-private password="a long pass phrase" token expired');
	assert.doesNotMatch(message, /dXNl|private|long|phrase/);
	assert.match(message, /token expired/);
});

test('lease waiting and candidate failures consume one deadline', async t => {
	const root = fixture(t), dir = fixture(t);
	const lease = await acquireDesktopLease({ lockPath: join(root, 'desktop.sqlite'), signal: new AbortController().signal });
	t.after(() => lease.release());
	const deadline = Date.now() + 15000;
	setTimeout(() => lease.release(), 180);
	const budgets = [];
	await withDesktop({ root, dir, deadline, call: async () => ({}) }, (_, _child, remaining) => runWorkerWithFailover({
		candidates: ['one/a', 'two/b'], runCandidate: async () => {
			budgets.push(remaining());
			await sleep(40);
			return { ok: false, error: 'quota exceeded', turns: 0 };
		},
	}));
	assert.equal(budgets.length, 2);
	assert.ok(budgets[0] <= 14850 && budgets[1] < budgets[0]);
	await assert.rejects(withDesktop({ root, dir, deadline: Date.now() - 1, call: assert.fail }, assert.fail), /deadline/);
});

test('Windows inline cancellation requests a mailbox receipt before escalating', async t => {
	const dir = fixture(t), files = workerFiles(dir);
	const waiting = cancelInlineDesktop(dir, {}, { terminate: assert.fail });
	assert.ok(existsSync(files.stop));
	saveWorkerResult(dir, { stopped: true });
	assert.equal((await waiting).stopped, true);
	const other = fixture(t);
	let confirmed = false;
	await assert.rejects(cancelInlineDesktop(other, { pid: 123 }, { timeoutMs: 1, terminate: async identities => {
		assert.ok(existsSync(workerFiles(other).stop));
		assert.equal(identities[0].pid, 123);
		await sleep(25);
		confirmed = true;
	} }), /without a receipt/);
  assert.ok(confirmed);
});

test('a worker that already exited without a receipt does not wait for the stop timeout', async t => {
	const dir = fixture(t);
	await assert.rejects(cancelInlineDesktop(dir, null, { exited: () => true, timeoutMs: 90_000 }),
		/exited without confirming shutdown/);
});

test('a crashed outer worker leaves a stoppable provider; reused PIDs never fence a new job', async t => {
	const root = fixture(t), dir = fixture(t);
	const script = 		'import { withDesktop } from ' + JSON.stringify(new URL('./src/research/desktop-runtime.mjs', import.meta.url).href) + ';' +
		'import { spawn } from "node:child_process";' +
		'await withDesktop({ root: process.argv[1], dir: process.argv[2], timeoutMs: 30000, call: async () => ({}) }, async (session, onChild) => {' +
		'const provider = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });' +
		'provider.unref(); onChild(provider.pid); process.exit(17); });';
	const outer = spawn(process.execPath, ['--input-type=module', '-e', script, root, dir], { stdio: ['ignore', 'ignore', 'inherit'] });
	assert.equal(await new Promise(resolve => outer.once('exit', resolve)), 17);
	const ledger = join(root, 'desktop-owner.json');
	const owner = JSON.parse(readFileSync(ledger));
	t.after(async () => { if (await processesAlive(owner.providers)) process.kill(owner.providers[0].pid, 'SIGKILL'); });
	const mailbox = join(root, 'desktop-workers', owner.session + '.json');
	assert.ok(existsSync(mailbox));
	assert.equal(await reconcileDesktopOrphan(root, owner.session, false, owner.worker), true);
	const options = { root, dir: fixture(t), timeoutMs: 15000, call: async () => ({}) };
	await assert.rejects(withDesktop(options, assert.fail), /still running/);
	assert.equal(await reconcileDesktopOrphan(root, owner.session, true, owner.worker), false);
	assert.equal(await processesAlive(owner.providers), false);
	writeFileSync(ledger, JSON.stringify({ ...owner, providers: [{ pid: process.pid, born: 'an earlier incarnation' }] }));
	assert.ok((await withDesktop(options, async () => ({ ok: true }))).ok);
});

test('an unconfirmed provider exit retains ownership and refuses takeover through the real Stop tool', async t => {
	const root = fixture(t), transcript = join(root, 'session.jsonl'), id = 'desktop-job';
	const dir = join(researchArtifacts(transcript), id);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'job.json'), JSON.stringify({ id, name: COMPUTER_USE, backend: 'cua', dir }));
	const options = { root, dir, timeoutMs: 10000, call: async () => ({}) };
	const stopped = await withDesktop(options, async (_, onChild) => {
		onChild(process.pid);
		return { ok: false, stopped: true };
	});
	assert.match(stopped.error, /exit not confirmed/);
	assert.equal(stopped.shutdownConfirmed, false);
	saveWorkerResult(dir, stopped);
	const jobs = researchJobs();
	t.after(() => jobs.close());
	jobs.open(transcript, () => {});
	const tools = new Map();
	registerResearchTools({ on() {}, registerTool(tool) { tools.set(tool.name, tool); } }, jobs);
	const receipt = await tools.get(WORKER_STOP).execute('stop', { id });
	assert.equal(receipt.details.shutdownConfirmed, false);
	assert.equal(receipt.isError, true);
	assert.match(receipt.content[0].text, /do not take over/i);
	assert.doesNotMatch(receipt.content[0].text, /no longer controlling/);
	await assert.rejects(cancelInlineDesktop(dir, null), /do not take over/i);
	assert.ok(existsSync(join(root, 'desktop-owner.json')));
	await assert.rejects(withDesktop({ ...options, dir: fixture(t) }, assert.fail), /still running/);
});

const desktopSupported = ['darwin', 'win32'].includes(process.platform);
test('continuation requires successful, usable history and cannot silently switch providers', { skip: !desktopSupported }, async t => {
	const root = fixture(t), id = 'previous123', prev = join(root, id), run = join(root, 'next');
	mkdirSync(prev); mkdirSync(run);
	const files = workerFiles(prev);
	const prepare = model => prepareResearch(COMPUTER_USE, { prompt: 'resume', continue_id: id, model }, root, run, { readPools: () => [] });
	for (const record of [{ ok: false, model: 'agy/test', agySessionId: 'existing' }, { ok: true, model: 'agy/test' },
		{ ok: true, model: 'other/test', agySessionId: 'wrong' }, { ok: true, model: 'other/test' }]) {
		writeFileSync(files.result, JSON.stringify({ backend: 'cua', ...record }));
		await assert.rejects(prepare(), /Cannot continue/);
	}
	for (const text of ['', 'malformed', '{}', '{"type":"session","id":"blank"}']) {
		writeFileSync(files.session, text);
		await assert.rejects(prepare(), /Cannot continue/);
	}
	writeFileSync(files.result, JSON.stringify({ backend: 'cua', ok: true, model: 'agy/test', agySessionId: 'existing' }));
	await assert.rejects(prepare('other/test'), /Cannot continue/);
	writeFileSync(files.result, JSON.stringify({ backend: 'cua', ok: true, model: 'other/test' }));
	const history = [{ type: 'session', id: 'one' }, { type: 'message', message: { role: 'assistant', content: ['verified'] } }].map(row => JSON.stringify(row)).join('\n');
	writeFileSync(files.session, history);
	const prepared = await prepare();
	assert.equal(readFileSync(workerFiles(run).session, 'utf8'), history);
	assert.ok(!prepared.args.some(arg => arg.startsWith('--fallback-models')));
});

test('job recovery trusts verified receipts over lost stdout and preserves uncertain failure causes', { skip: !desktopSupported }, async t => {
	for (const ok of [true, false]) {
		const dir = fixture(t);
		const jobs = researchJobs({ inlineRoot: () => dir, interval: 10, start: (_, args, _cwd, _stdout, _stderr, done) => {
			const file = args[args.indexOf('--prompt-file') + 1];
			const job = join(file, '..');
			writeFileSync(join(job, 'desktop-pending'), 'pending');
			saveWorkerResult(job, { backend: 'cua', ok, answer: 'verified', cleanupError: 'cleanup failed', delivery_uncertain: !ok, error: 'lost provider password=hidden' });
			done({ code: 1 });
			return process.pid;
		} });
		t.after(() => jobs.close());
		const { result } = await jobs.run(COMPUTER_USE, { prompt: 'fixture', model: 'test/model' }, dir);
		assert.equal(result.ok, ok);
		if (ok) assert.equal(result.cleanupError, 'cleanup failed');
		else {
			assert.match(result.error, /lost provider/);
			assert.doesNotMatch(result.error, /hidden/);
		}
	}
});

test('inline abort waits for the worker receipt instead of killing the outer PID', { skip: !desktopSupported }, async t => {
	const root = fixture(t), controller = new AbortController();
	let ready;
	const started = new Promise(resolve => { ready = resolve; });
	const jobs = researchJobs({ inlineRoot: () => root, start(_command, args) {
		ready(join(args[args.indexOf('--prompt-file') + 1], '..'));
		return process.pid;
	} });
	t.after(() => jobs.close());
	let settled = false;
	const result = jobs.run(COMPUTER_USE, { prompt: 'fixture', model: 'test/model' }, root, controller.signal)
		.then(() => assert.fail('expected cancellation'), error => { settled = true; return error; });
	const dir = await started;
	controller.abort();
	await sleep(30);
	assert.ok(existsSync(workerFiles(dir).stop));
	assert.equal(settled, false);
	saveWorkerResult(dir, { stopped: true });
	assert.equal((await result).name, 'AbortError');
});

test('an ego continuation also rejects failed receipts and cannot fall back to a fresh provider', async t => {
	const root = fixture(t), id = 'previous123', prev = join(root, id), run = join(root, 'next');
	mkdirSync(prev); mkdirSync(run);
	const old = process.env.RUBATO_BROWSER_AGENT_CONFIG;
	t.after(() => { if (old == null) delete process.env.RUBATO_BROWSER_AGENT_CONFIG; else process.env.RUBATO_BROWSER_AGENT_CONFIG = old; });
	process.env.RUBATO_BROWSER_AGENT_CONFIG = join(root, 'browser.json');
	writeFileSync(process.env.RUBATO_BROWSER_AGENT_CONFIG, JSON.stringify({ backend: 'ego' }));
	const prepare = () => prepareResearch(BROWSER_AGENT, { prompt: 'resume', continue_id: id }, root, run, { readPools: () => [] });
	for (const ok of [false, true]) {
		writeFileSync(workerFiles(prev).result, JSON.stringify({ backend: 'ego', ok, model: 'agy/test', agySessionId: 'saved' }));
		if (!ok) await assert.rejects(prepare(), /Cannot continue/);
		else {
			const { args } = await prepare();
			assert.ok(args.includes('--agy-session-id=saved'));
			assert.ok(!args.some(arg => arg.startsWith('--fallback-models')));
		}
	}
});

test('prefixed credential assignments are masked without hiding diagnostic phrases', () => {
	for (const name of ['access_token', 'refresh_token', 'OPENAI_API_KEY', 'CLIENT_SECRET', 'DB_PASSWORD']) {
		const value = name === 'access_token' ? 'synthetic' : 'artificial';
		assert.equal(workerError(name + '=' + value + ' token expired'), name + '=[credential] token expired');
	}
	assert.equal(workerError('token expired'), 'token expired');
});

test('withDesktop wakes a stopped macOS Cua daemon once before failing health_report', async t => {
	const root = fixture(t), dir = fixture(t);
	let launches = 0, healthCalls = 0;
	const call = async tool => {
		if (tool === 'health_report' && ++healthCalls < 3) {
			throw new Error('Cua Driver daemon is not running on /tmp/cua-driver.sock');
		}
		return {};
	};
	const res = await withDesktop({
		root, dir, timeoutMs: 3000, platform: 'darwin', call,
		launchDaemon: async () => { launches++; },
		wait: async () => {},
	}, async () => ({ ok: true }));
	assert.equal(res.ok, true);
	assert.equal(launches, 1);
	assert.equal(healthCalls, 3);
});

test('withDesktop passes through when an older driver does not support health_report, but still blocks denied accessibility', async t => {
	const root = fixture(t), dir = fixture(t);
	const res = await withDesktop({
		root, dir, timeoutMs: 3000, platform: 'win32',
		call: async tool => {
			if (tool === 'health_report') throw new Error('Cua Driver refused health_report: unknown tool: health_report');
			return {};
		},
	}, async () => ({ ok: true }));
	assert.equal(res.ok, true);

	let launches = 0;
	await assert.rejects(withDesktop({
		root: fixture(t), dir: fixture(t), timeoutMs: 3000, platform: 'darwin',
		launchDaemon: async () => { launches++; },
		wait: async () => {},
		call: async tool => tool === 'health_report' ? { checks: [{ name: 'tcc_accessibility', status: 'fail' }] } : {},
	}, async () => ({ ok: true })), /Grant Cua Driver Accessibility/);
	assert.equal(launches, 0);
});

test('a protected process reusing a verified Windows PID cannot wedge Stop', async () => {
	const { trayLiveness } = await import('./src/research/desktop-process.mjs');
	const worker = { pid: 12345, born: 'worker' };
	let current = worker, inspections = 0;
	const alive = trayLiveness({
		probe() { if (current !== worker) throw Object.assign(new Error('protected'), { code: 'EPERM' }); },
		inspect: async () => { inspections++; return new Map([[worker.pid, current]]); },
	});
	assert.equal(await alive([worker]), true);
	current = { ...worker, born: 'system' };
	assert.equal(await alive([worker]), false);
	assert.equal(inspections, 2);
});

test('tray birth checks share a snapshot and never authorize Stop from a cached PID', async () => {
	const { trayLiveness } = await import('./src/research/desktop-process.mjs');
	const worker = { pid: 12345, born: 'first' };
	let inspections = 0, probes = 0, current = worker;
	const alive = trayLiveness({
		probe() { probes++; if (!current) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); },
		inspect: async () => { inspections++; return new Map([[worker.pid, current]]); },
	});
	await Promise.all([alive([worker]), alive([worker])]);
	for (let tick = 0; tick < 60; tick++) assert.equal(await alive([worker]), true);
	assert.equal(inspections, 1);
	assert.equal(probes, 62);
	current = { ...worker, born: 'reused' };
	assert.equal(await alive([worker], true), false);
	assert.equal(inspections, 2);
	assert.equal(await alive([current]), true);
	current = null;
	assert.equal(await alive([worker]), false);
	assert.equal(inspections, 3);
});
