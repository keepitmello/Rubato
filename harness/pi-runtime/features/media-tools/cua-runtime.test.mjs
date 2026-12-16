import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildWorkerEnv, runPiCuaAttempt, workerError } from './src/research/cua-worker-run.mjs';
import { COMPUTER_USE, prepareResearch } from './src/research/jobs.mjs';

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

import { existsSync, readFileSync } from 'node:fs';
import { acquireDesktopLease, nativeDriver, withDesktop } from './src/research/desktop-runtime.mjs';
import { runWorkerWithFailover } from './src/research/worker-models.mjs';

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
	const { researchJobs } = await import('./src/research/jobs.mjs');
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
	const { watchWorkerStop } = await import('./src/research/worker-control.mjs');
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
	assert.equal(result.delivery_uncertain, true);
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

test('macOS starts with fixed cursor motion; unsupported settings retry the same session once', async t => {
	for (const [platform, override, expected] of [['darwin', undefined, 30], ['darwin', '0', 30], ['darwin', '65', 65], ['win32']]) {
		const starts = [];
		const call = async (tool, args) => {
			if (tool === 'start_session') {
				starts.push(args);
				if (override === '0' && starts.length === 1) throw new Error('unsupported cursor_motion');
			}
			return {};
		};
		const result = await withDesktop({ root: fixture(t), dir: fixture(t), timeoutMs: 3000, call,
			platform, env: { RUBATO_CUA_GLIDE_MS: override } }, async session => ({ ok: true, session }));
		const { session } = result;
		assert.ok(result.ok);
		assert.deepEqual(starts, expected ? [{ session, cursor_badge: { show_session_label: false },
			cursor_motion: { timing: 'fixed', glide_duration_ms: expected, dwell_after_click_ms: 0, arc_size: 0, idle_hide_ms: 3000 } },
			...(override === '0' ? [{ session }] : [])] : [{ session }]);
	}
});
