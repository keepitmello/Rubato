// The Android app's runtime version: which over-the-air updates a build takes (update-mobile.sh).
// Expo's fingerprint of the native side, keyed so a Mac and a Windows build agree: pnpm cuts its
// store folder names shorter on Windows (.pnpm/<name>_<hash>), so the same package sits at a
// different path there and Expo's own hash differs although every file is the same. Here each
// source is keyed by the path after its last node_modules/, with forward slashes, and hashed again.
//
//   expo-updates fingerprint:generate --platform android | node android-runtime.mjs
//
// Run with RUBATO_ANDROID=1 and without RUBATO_ANDROID_RUNTIME, which carries the result into
// app.config.ts (shell-edits.mjs); the iPhone keeps Expo's own fingerprint.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function sourceKey(source) {
  const where = String(source.filePath ?? source.id ?? '').replaceAll('\\', '/');
  const cut = where.lastIndexOf('node_modules/');
  return `${source.type}\t${cut === -1 ? where : `node_modules/${where.slice(cut + 'node_modules/'.length)}`}`;
}

/** The runtime version for a fingerprint (the JSON fingerprint:generate prints). */
export function androidRuntime(fingerprint) {
  if (!Array.isArray(fingerprint?.sources) || fingerprint.sources.length === 0) throw new Error('no fingerprint sources');
  const lines = fingerprint.sources.map((source) => `${sourceKey(source)}\t${source.hash}`).sort();
  return createHash('sha1').update(lines.join('\n')).digest('hex');
}

// Run as a script: compared by real path, since a checkout is often reached through a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.stdout.write(`${androidRuntime(JSON.parse(readFileSync(0, 'utf8')))}\n`);
}
