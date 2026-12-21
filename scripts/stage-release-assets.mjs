import { mkdirSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';

const [downloads, output] = process.argv.slice(2);
const assets = new Map();
for (const entry of readdirSync(downloads, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  const source = path.join(entry.parentPath, entry.name);
  if (!entry.isFile()) throw new Error(`Release asset is not a regular file: ${source}`);
  if (assets.has(entry.name)) {
    throw new Error(`Duplicate release asset ${entry.name}: ${assets.get(entry.name)} and ${source}`);
  }
  assets.set(entry.name, source);
}
if (!assets.size) throw new Error('No release assets were downloaded');

// The two directories share a filesystem, so even large installers move without a copy.
mkdirSync(output);
for (const [name, source] of assets) renameSync(source, path.join(output, name));
