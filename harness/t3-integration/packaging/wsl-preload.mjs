import path from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { startWslEngine } from './wsl-engine.mjs';

// --import is also inherited by Node workers. Only the T3 server owns a Pi process.
if (isMainThread && process.argv[1] === path.join(import.meta.dirname, 'apps/server/dist/bin.mjs')) {
  const { child, exited } = await startWslEngine(path.join(import.meta.dirname, 'rubato'));
  child.unref();
  child.channel?.unref();
  child.stdout.unref();
  // Fail the managed launch, rather than leaving a ready-looking backend with
  // a dead provider. DesktopBackendManager owns retries and the selected distro.
  void exited.then(error => { console.error(error); process.exit(1); });
}
