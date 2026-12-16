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
