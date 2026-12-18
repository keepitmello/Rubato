import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Reserve a fresh private directory before issuing a credential (rotation revokes the old one).
// Only the paths leave this module; callers never choose a destination to overwrite.
export async function privateOutput({ home }) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(home, 'connection-'));
  return async (name, contents) => {
    const file = path.join(dir, name);
    await writeFile(file, contents, { flag: 'wx', mode: 0o600 });
    return file;
  };
}
