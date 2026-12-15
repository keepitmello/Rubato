import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createComputerUseService } from '../src/computer-use/service.mjs';

test('crop setting is live, defaults on and fails closed on invalid files', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'crop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'settings.json');
  const service = createComputerUseService({ configPath, detectInstalled: () => ({ cuaDriver: true }) });
  assert.equal((await service.handle('status')).allowVisualCrops, true);
  writeFileSync(configPath, '{"legacy":1}');
  await service.handle('update', { allowVisualCrops: false });
  assert.equal((await service.handle('status')).allowVisualCrops, false);
  assert.equal(JSON.parse(readFileSync(configPath)).legacy, 1);
  await assert.rejects(service.handle('update', { allowVisualCrops: 'true' }));
  writeFileSync(configPath, '{');
  assert.equal((await service.handle('status')).allowVisualCrops, false);
  await assert.rejects(service.handle('update', { allowVisualCrops: true }));
});

test('Agy-only seat warns and mixed seat lists only eligible Pi workers', async () => {
  const service = createComputerUseService({ candidates: ({ tier }) => [
    { model: 'agy/main/one' }, ...(tier === 'main' ? [] : [{ model: 'fixture/pi' }]),
  ] });
  const status = await service.handle('status');
  assert.deepEqual(status.agyOnly, ['main']);
  assert.deepEqual(status.desktopModels, { main: [], light: ['fixture/pi'] });
});

test('anonymous diagnostics construct safe scalars even from hostile metadata', async () => {
  const { anonymousDiagnostics } = await import('../src/computer-use/service.mjs');
  const secret = '김민수 /Users/user token-abc jane@example.com';
  const hostile = { version: secret, accessibility: secret, diagnostics: { duplicate: secret, error: { message: secret } },
    code: secret, turns: secret, elapsed: secret, processed: 12400 };
  const report = anonymousDiagnostics(hostile, hostile, secret);
  assert.doesNotMatch(JSON.stringify(report), /김민수|Users|token-abc|example.com/);
  assert.equal(report.thousandsOfTokens, 12);
});
