import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { callPeerBridge, defaultBridgePath } from '../device-client.mjs';

async function request(ctx, action, body) {
  const { env = process.env, platform = process.platform } = ctx;
  // The desktop publishes under os.homedir(), not Git Bash's alternate HOME.
  const home = platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE;
  const result = await callPeerBridge(action, body, {
    bridgePath: defaultBridgePath({ HOME: home, RUBATO_T3_BRIDGE_PATH: env.RUBATO_T3_BRIDGE_PATH }),
    signal: AbortSignal.timeout(10_000),
    fetchImpl: (url, init) => {
      // Project paths belong only to the local server that published the bridge.
      const target = new URL(url);
      if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port) {
        throw new Error('Expected a local desktop bridge.');
      }
      return (ctx.fetch ?? fetch)(url, { ...init, redirect: 'error' });
    },
  });
  if (!result.ok) {
    throw new Error(result.status === 500
      ? 'Rubato could not access this project. Check the folder and desktop permissions, then retry.'
      : 'Open or restart the latest Rubato desktop app on this computer, then retry project import.');
  }
  return result.data;
}

async function currentPaths(ctx) {
  const { paths } = await request(ctx, 'local_project_paths', {});
  if (!Array.isArray(paths) || !paths.every(root => typeof root === 'string' && path.isAbsolute(root))) {
    throw new Error('Invalid project list. Restart Rubato desktop and retry.');
  }
  // Disconnected drives can remain registered. Keep those paths, and resolve
  // symlink/junction aliases where the filesystem is available.
  return Promise.all(paths.map(root => realpath(root).catch(() => path.normalize(root))));
}

export async function registeredProjectPaths(ctx) {
  // A headless scan can still discover skills and settings. Registration below
  // always checks a fresh, successful listing before it attempts any change.
  return currentPaths(ctx).catch(() => []);
}

export async function registerProject(item, ctx) {
  if (item?.kind !== 'project' || typeof item.path !== 'string' || !path.isAbsolute(item.path)) {
    throw new Error('Choose a project folder from the current scan.');
  }
  const root = await realpath(item.path).catch(() => null);
  if (!root || root !== root.trim() || !await stat(root).then(info => info.isDirectory(), () => false)) {
    throw new Error('Project folder unavailable. Check the path and scan again.');
  }
  const key = value => (ctx.platform ?? process.platform) === 'win32'
    ? path.win32.normalize(value).toLowerCase() : value;
  const skipped = { status: 'skipped', reason: 'registered' };
  if ((await currentPaths(ctx)).some(existing => key(existing) === key(root))) return skipped;
  const { created } = await request(ctx, 'bootstrap_local_project', { workspaceRoot: root });
  if (typeof created !== 'boolean') throw new Error('Could not confirm project registration. Scan again.');
  return created ? { status: 'imported' } : skipped;
}
