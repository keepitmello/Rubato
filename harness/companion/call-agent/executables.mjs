import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch { return false; }
}

/** Prefer an explicit override, then this installation's own binary, then the system. */
export function findExecutable(name, env, { override, vendor, fallback = [], platform = process.platform,
  dir = import.meta.dirname, available = executable, searchPath = true } = {}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const file = windows ? `${name}.exe` : name;
  const dirs = searchPath ? String(env.PATH ?? env.Path ?? '').split(paths.delimiter).filter(Boolean) : [];
  return [override, vendor && paths.join(dir, 'vendor', vendor, file),
    ...dirs.map(folder => paths.join(folder, file)), ...fallback].find(candidate => candidate && available(candidate)) ?? null;
}
