import { execFileSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  FAST_PATCH_FILE, FAST_PATCH_KEY_ID, RUNTIME_FILE, safePackName, sha256,
  hashInstalledAsars, hashInstalledShell, measure, signFastPatchManifest, verifyFastPatchManifest,
} from '../../rubato-pi/src/fast-patch-manifest.mjs';

// Probe the packaged shell, not the CI host's Node/Electron. Never pass signing credentials to it.
export async function packagedShellHash(resources) {
  const env = { SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: '1' };
  const versions = JSON.parse(execFileSync(path.join(resources, '..', 'Rubato.exe'),
    ['-p', 'JSON.stringify(process.versions)'], { env, encoding: 'utf8' }));
  const node = path.join(resources, 'engine', 'node.exe');
  const nodeVersion = execFileSync(node, ['-p', 'process.versions.node'], { env, encoding: 'utf8' }).trim();
  return hashInstalledShell(resources, { electronVersion: versions.electron, nodeVersion, arch: 'x64', abi: versions.modules });
}

export async function signWindowsFastPatch({ version, sequence, resources, output, shellHash, privateKey,
  now = Date.now(), trustedKeys }) {
  const raw = await readFile(path.join(resources, 'rubato-bundle.json'));
  const runtime = JSON.parse(raw);
  if (runtime.schema !== 2 || runtime.version !== version || runtime.platform !== 'win32' || runtime.arch !== 'x64' ||
      runtime.packs?.map(p => p.kind).join(',') !== 'deps,engine-deps,assets,app') throw new Error('Unexpected runtime manifest');
  const packs = [];
  for (const { kind, file, archiveBytes, sha256: expected, fileCount } of runtime.packs) {
    if (!safePackName(file) || file !== `rubato-${kind}.tar.zst`) throw new Error('Invalid archive name');
    const measured = await measure(path.join(resources, file));
    if (archiveBytes !== measured.bytes || expected !== measured.sha256) throw new Error('Archive does not match manifest');
    packs.push({ kind, file, ...measured, fileCount });
  }
  // These are fixed shell inputs, never replacement payloads.
  const shellAsars = await hashInstalledAsars(resources);
  const manifest = signFastPatchManifest({
    schema: 1, keyId: FAST_PATCH_KEY_ID, version, sequence, channel: 'stable', platform: 'win32', arch: 'x64',
    publishedAt: new Date(now).toISOString(), expiresAt: new Date(now + 90 * 86400000).toISOString(),
    minBootstrapVersion: 1, shellAsars, shellCompatHash: shellHash, runtimeManifestSha256: sha256(raw), packs,
  }, privateKey);
  const verified = verifyFastPatchManifest(manifest, { currentSequence: 0, currentVersion: '0.0.0', now,
    localShellCompatHash: shellHash, shellAsars, bootstrapVersion: 1 }, trustedKeys);
  if (!verified.ok) throw new Error('Release signature self-check failed');
  for (const { file } of packs) {
    await copyFile(path.join(resources, file), path.join(output, file));
  }
  await writeFile(path.join(output, RUNTIME_FILE), raw);
  await writeFile(path.join(output, FAST_PATCH_FILE), JSON.stringify(manifest) + '\n');
  return manifest;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: Object.fromEntries(['version', 'sequence', 'resources', 'output', 'shell-hash']
      .map(key => [key, { type: 'string' }])) });
    const secret = process.env.RUBATO_FAST_PATCH_SIGNING_KEY?.trim();
    delete process.env.RUBATO_FAST_PATCH_SIGNING_KEY;
    if (!secret) throw new Error('Missing key');
    const bytes = secret.startsWith('-----') ? Buffer.from(secret) : Buffer.from(secret, 'base64');
    const privateKey = createPrivateKey(bytes[0] === 0x30 ? { key: bytes, format: 'der', type: 'pkcs8' } : bytes);
    await signWindowsFastPatch({ ...values, sequence: Number(values.sequence), privateKey,
      shellHash: values['shell-hash'] ?? await packagedShellHash(values.resources) });
  } catch {
    console.error('Windows fast-patch signing failed. Check release inputs and the configured signing key.');
    process.exitCode = 1;
  }
}
