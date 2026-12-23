// The same local source boundary at draft, private inspection and handoff.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import { listCompanions } from './registry.mjs';
import { hashContent, SkillProposalError } from './proposal-store.mjs';

export function proposalEnvironment(env = process.env) {
  return env.RUBATO_ENVIRONMENT_ID || `local:${hashContent(hostname()).slice(0, 16)}`;
}

function invalid() {
  throw new SkillProposalError(403, 'unsafe-reference', 'A reference does not belong to the selected workspace.');
}

function contains(dir, file) {
  let base;
  try { base = realpathSync(dir); } catch { base = path.resolve(dir); }
  const rel = path.relative(base, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

/** Only named, bounded source files. Never a linked file, private home or hidden configuration. */
export function readProposalSource(root, name, { memoryRoot, env = process.env, home = env.HOME || env.USERPROFILE || homedir() }) {
  if (typeof name !== 'string' || name.length > 512 || !path.isAbsolute(root) || path.dirname(root) === root ||
      !/^[\p{L}\d_@+ .()/\[\]-]+\.(?:[cm]?[jt]sx?|py|sh|swift|kt|rs|go|cpp|h|java|rb|md|css|html|vue|svelte)$/iu.test(name) ||
      name.split('/').some(part => !part.trim() || part.startsWith('.'))) invalid();
  const file = path.join(root, name);
  if (realpathSync(file) !== file || realpathSync(root) !== root) invalid();
  const privateDirs = [memoryRoot, path.join(home, '.claude', 'roo-channel'),
    ...listCompanions({ ...env, HOME: home, USERPROFILE: home }).map(profile => profile.home)];
  if (privateDirs.some(dir => dir && contains(dir, file))) invalid();
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1_000_000) invalid();
  return readFileSync(file, 'utf8');
}
