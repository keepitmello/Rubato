import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildRsyncArgs, companionDataPaths, runCli } from './rubato-companion-host.mjs';

describe('rubato-companion-host CLI', () => {
  it('reports local mode when no client settings file exists', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rubato-ch-'));
    try {
      const settings = path.join(dir, 'client-settings.json');
      const out = runCli(['status', '--settings', settings]);
      assert.equal(out.mode, 'local');
      assert.equal(out.rubatoCompanionHostEnvironmentId, null);
      assert.equal(out.settingsExists, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sets a remote host id and clears it back to local without dropping other keys', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rubato-ch-'));
    try {
      const settings = path.join(dir, 'client-settings.json');
      writeFileSync(settings, JSON.stringify({ theme: 'dark' }));

      const setRemote = runCli(['set', 'env-oci-1', '--settings', settings]);
      assert.equal(setRemote.mode, 'remote');
      assert.equal(setRemote.rubatoCompanionHostEnvironmentId, 'env-oci-1');
      const parsedRemote = JSON.parse(readFileSync(settings, 'utf8'));
      assert.equal(parsedRemote.theme, 'dark');
      assert.equal(parsedRemote.rubatoCompanionHostEnvironmentId, 'env-oci-1');

      const setLocal = runCli(['set', 'local', '--settings', settings]);
      assert.equal(setLocal.mode, 'local');
      assert.equal(setLocal.rubatoCompanionHostEnvironmentId, null);
      const parsedLocal = JSON.parse(readFileSync(settings, 'utf8'));
      assert.equal(parsedLocal.theme, 'dark');
      assert.equal('rubatoCompanionHostEnvironmentId' in parsedLocal, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates companion ids and builds safe dry-run rsync args', () => {
    assert.throws(() => companionDataPaths('../evil'), /Invalid companion id/);
    assert.throws(() => buildRsyncArgs({ sourceDir: '/a', remoteDir: '~/.rubato/companion', sshHost: 'bad host;rm' }), /Invalid SSH host/);
    const args = buildRsyncArgs({ sourceDir: '/tmp/src/', remoteDir: '~/.rubato/companion', sshHost: 'oci', dryRun: true });
    assert.deepEqual(args, ['-az', '--partial', '--dry-run', '--itemize-changes', '/tmp/src/', 'oci:~/.rubato/companion/']);
  });

  it('runs dry-run sync without invoking ssh mkdir and rejects missing source', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rubato-ch-'));
    try {
      const src = path.join(dir, 'companion');
      mkdirSync(src);
      const calls = [];
      const fakeSpawn = (cmd, args) => {
        calls.push([cmd, args]);
        return { status: 0, stdout: 'dry-run ok', stderr: '' };
      };
      const res = runCli(['sync', '--to', 'oci', '--source', src, '--dry-run'], { spawn: fakeSpawn });
      assert.equal(res.ok, true);
      assert.equal(res.dryRun, true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0][0], 'rsync');
      assert.throws(() => runCli(['sync', '--to', 'oci', '--source', path.join(dir, 'missing')], { spawn: fakeSpawn }), /not found/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
