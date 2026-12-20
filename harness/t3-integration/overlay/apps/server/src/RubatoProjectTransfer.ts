// @effect-diagnostics nodeBuiltinImport:off
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Limits apply to portable files, not ignored dependency trees or local caches.
const maxBytes = 64 * 1024 * 1024;
const maxEntries = 30_000;
const busy = new Set<string>();
type Tree = Record<string, string>;
type Dict = Record<string, unknown>;
interface Context { environmentId: string; stateDir: string; roots: readonly string[] }

function check(condition: unknown, message = "Invalid project transfer request."): asserts condition {
  if (!condition) throw new Error(message);
}
function dict(value: unknown): Dict {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Dict;
}
function sha(data: string | Buffer) { return createHash("sha256").update(data).digest("hex"); }
function digest(tree: Tree) { return sha(JSON.stringify(Object.keys(tree).sort().map(k => [k, tree[k]]))); }
function missing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }
async function stat(file: string) {
  try { return await fs.lstat(file); } catch (error) { if (missing(error)) return null; throw error; }
}
const sensitive = (part: string) => /^(?:\.ssh|\.gnupg|\.aws|\.netrc|\.git-credentials|\.npmrc|\.pypirc|id_rsa|id_ed25519|\.env(?:\.(?!example$|sample$).*)?)$/i.test(part);
const artifact = /^(?:node_modules|bower_components|\.venv|venv|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.cache|\.turbo|\.parcel-cache|\.next|\.nuxt|\.svelte-kit|\.gradle|\.pnpm-store|\.DS_Store|Thumbs\.db|coverage|dist|build|target)$/i;
function localOnly(name: string) {
  return name.split("/").some(part => sensitive(part) || artifact.test(part));
}
function portable(name: string, git = false) {
  check(name.length > 0 && name.length < 4096, "Invalid project path.");
  for (const [i, part] of name.split("/").entries()) {
    check(part && part !== "." && part !== ".." && !/[. ]$|[\\:*?"<>|\x00-\x1f\ufffd]/.test(part) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|git~\d+)(\.|$)/i.test(part) &&
      (part.toLowerCase() !== ".git" || (git && i === 0 && part === ".git")) &&
      !sensitive(part) &&
      !part.startsWith(".rubato-transfer-"), `Unsafe project path: ${name}`);
  }
}
function contains(root: string, candidate: string) {
  const rel = path.relative(root, candidate);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
}
async function directory(file: string, allowMissing = false) {
  const info = await stat(file);
  if (!info && allowMissing) return false;
  check(info?.isDirectory() && path.relative(file, await fs.realpath(file)) === "", `Unsafe project directory: ${file}`);
  return true;
}
async function identity(root: string) {
  const info = await fs.lstat(root, { bigint: true });
  check(info.isDirectory(), "Project folder changed.");
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}
async function readFile(file: string, limit: number) {
  const info = await fs.lstat(file);
  check(info.isFile() && info.nlink === 1, `Unsupported file or link: ${file}`);
  check(info.size <= limit, "Project transfer exceeds 64 MiB.");
  const handle = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    check(opened.isFile() && opened.dev === info.dev && opened.ino === info.ino && opened.size === info.size,
      `Project changed during transfer: ${file}`);
    const bytes = await handle.readFile();
    check(bytes.length === info.size, `Project changed during transfer: ${file}`);
    return { bytes, stamp: `${info.mode & 0o111 ? "x" : "f"}:${bytes.length}:${sha(bytes)}` };
  } finally { await handle.close(); }
}

// Existing repositories keep their own index, refs, credentials and hooks. Refuse
// divergent HEADs rather than treating a branch switch as project-wide edits.
async function gitHead(root: string) {
  const git = path.join(root, ".git");
  if (!await directory(git, true)) return null;
  const head = (await readFile(path.join(git, "HEAD"), 4096)).bytes.toString().trim();
  if (/^(?:[\da-f]{40}|[\da-f]{64})$/.test(head)) return head;
  check(head.startsWith("ref: refs/heads/"), "Unsupported Git HEAD.");
  const ref = head.slice(5);
  portable(ref);
  const loose = path.join(git, ref);
  let commit: string | undefined;
  if (await stat(loose)) {
    await directory(path.dirname(loose));
    commit = (await readFile(loose, 4096)).bytes.toString().trim();
  } else if (await stat(path.join(git, "packed-refs"))) {
    const packed = (await readFile(path.join(git, "packed-refs"), maxBytes)).bytes.toString();
    commit = packed.split(/\r?\n/).find(line => line.endsWith(` ${ref}`))?.split(" ")[0];
  }
  check(!commit || /^(?:[\da-f]{40}|[\da-f]{64})$/.test(commit), "Unsupported Git ref.");
  return `${ref}:${commit ?? "unborn"}`;
}

function safeGit(name: string, bytes?: Buffer) {
  // Never install active hooks, external object stores, worktree pointers or executable config.
  check(!/^\.git\/(?:hooks\/(?![^/]+\.sample$)|objects\/info\/(?:alternates|http-alternates)|worktrees|modules|commondir|config\.worktree|reftable)/i.test(name)
    && !name.endsWith(".lock"), `Unsupported or busy Git metadata: ${name}`);
  if (name.toLowerCase() === ".git/config" && bytes) {
    for (const line of bytes.toString().split(/\r?\n/)) {
      check(!line.endsWith("\\") && !/https?:\/\/[^/\s]*@/i.test(line) &&
        /^\s*(?:$|[#;]|\[(?:core|remote "[^"\]]+"|branch "[^"\]]+"|user|extensions)\]\s*$|(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|url|fetch|remote|merge|name|email|objectformat)\s*=)/i.test(line),
        "Git configuration requires a separate clone.");
      check(!/^\s*url\s*=\s*(?!\s*(?:https?:\/\/|ssh:\/\/|git@))/i.test(line), "Unsupported Git remote.");
    }
  }
}

// Give Git a rules-only tree. Never run it in a checkout (config, hooks,
// index, filters, and symlink traversal); absent peer paths are testable too.
// A trailing slash asks about a directory, even when it is a symlink on disk.
async function ignoredPaths(rules: Map<string, Buffer>, paths: string[]) {
  if (!rules.size || !paths.length) return new Set<string>();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "rubato-ignore-"));
  try {
    await fs.mkdir(path.join(cwd, ".git/objects"), { recursive: true });
    await fs.mkdir(path.join(cwd, ".git/refs"));
    await fs.writeFile(path.join(cwd, ".git/HEAD"), "ref: refs/heads/main\n");
    for (const [name, bytes] of rules) {
      const file = path.join(cwd, name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, bytes, { mode: 0o600, flag: "wx" });
    }
    const match = (ignoreCase: boolean) => new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error("Could not evaluate project Git ignore rules."));
      const child = execFile("git", ["-c", `core.ignoreCase=${ignoreCase}`, "check-ignore", "--no-index", "--stdin", "-z"], {
        cwd, timeout: 15_000, maxBuffer: maxBytes, windowsHide: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: cwd,
          GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_DIR: path.join(cwd, ".git"), GIT_WORK_TREE: cwd },
      }, (error, stdout, stderr) => {
        if ((error && error.code !== 1) || stderr) fail();
        else resolve(stdout);
      });
      child.stdin!.on("error", fail).end(paths.join("\0") + "\0");
    });
    // A negated pattern can re-include a different spelling on a case-folding
    // filesystem. Exclude anything private under either interpretation.
    const negation = Array.from(rules.values()).some(bytes => bytes.includes("!"));
    const output = (await match(true)) + (negation ? await match(false) : "");
    return new Set(output.split("\0").filter(Boolean).map(name => name.replace(/\/$/, "")));
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
}

async function scan(root: string, names: Set<string>, includeGit: boolean, candidates: string[], baseline: Tree | null) {
  const files: Tree = Object.create(null);
  const data: Tree = Object.create(null);
  const git: Tree = Object.create(null);
  const seen = new Set<string>();
  const rules = new Map<string, Buffer>();
  const hidden = new Set<string>();
  const retained = new Set<string>();
  function retainParents(name: string) {
    for (let index = name.indexOf("/"); index >= 0; index = name.indexOf("/", index + 1)) {
      retained.add(name.slice(0, index));
    }
  }
  let remaining = maxBytes;
  let ruleBytes = 0;
  async function rule(name: string) {
    const file = path.join(root, name);
    if (!await stat(file)) return;
    const { bytes } = await readFile(file, 1024 * 1024);
    ruleBytes += bytes.length;
    check(ruleBytes <= 4 * 1024 * 1024, "Project Git ignore rules are too large.");
    if (bytes.toString().split(/\r?\n/).some(line => line && !line.startsWith("#"))) rules.set(name, bytes);
  }
  if (await directory(path.join(root, ".git/info"), true)) await rule(".git/info/exclude");
  // One Git invocation per directory depth, not per file or per folder.
  let folders = [""];
  while (folders.length) {
    const entries = [];
    const paths: string[] = [];
    for (const prefix of folders) {
      const dir = path.join(root, prefix);
      await directory(dir);
      const metadata = prefix.startsWith(".git/");
      if (!metadata) await rule(`${prefix}.gitignore`);
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const name = prefix + entry.name;
        const inGit = metadata || name === ".git";
        if (inGit && !includeGit) continue;
        if (!inGit && localOnly(name)) { retainParents(name); continue; }
        if (!inGit) {
          paths.push(entry.isDirectory() ? `${name}/` : name);
          if (entry.isSymbolicLink()) paths.push(`${name}/`);
        }
        entries.push({ name, inGit, directoryLike: entry.isDirectory() || entry.isSymbolicLink() });
      }
    }
    folders = [];
    const ignored = await ignoredPaths(rules, paths);
    for (const { name, inGit, directoryLike } of entries) {
      if (ignored.has(name)) {
        retainParents(name);
        hidden.add(directoryLike ? `${name}/` : name);
        continue;
      }
      portable(name, inGit);
      const key = name.normalize("NFC").toLowerCase();
      check(!seen.has(key) && seen.size < maxEntries, `Too many or colliding project paths: ${name}`);
      seen.add(key);
      const file = path.join(root, name);
      const info = await fs.lstat(file);
      const tree = inGit ? git : files;
      if (info.isDirectory()) {
        if (inGit) safeGit(name);
        tree[name] = "dir";
        if (inGit) data[name] = "dir";
        folders.push(`${name}/`);
      } else {
        const { bytes, stamp } = await readFile(file, remaining);
        remaining -= bytes.length;
        tree[name] = stamp;
        if (inGit) safeGit(name, bytes);
        if (inGit || names.has(name)) data[name] = `${stamp[0]}:${bytes.toString("base64")}`;
      }
    }
  }
  const policy = digest(Object.fromEntries(Array.from(rules, ([name, bytes]) => [name, sha(bytes)])));
  const absent = Object.entries(baseline ?? {}).filter(([name]) => !Object.hasOwn(files, name))
    .map(([name, stamp]) => stamp === "dir" ? `${name}/` : name);
  const ignored = await ignoredPaths(rules, [...candidates, ...absent]);
  for (const path of hidden) ignored.add(path.replace(/\/$/, ""));
  const excluded = candidates.map(name => name.replace(/\/$/, "")).filter(name => ignored.has(name));
  const visibleBase = baseline && Object.fromEntries(Object.entries(baseline)
    .filter(([name]) => !ignored.has(name) && !localOnly(name)));
  return { files, data, policy, excluded, rules, hidden, visibleBase, retained: [...retained], hasRules: rules.size > 0,
    gitDigest: includeGit ? digest(normalized(git, true)) : null };
}

function normalized(files: Tree, windows: boolean) {
  return Object.fromEntries(Object.entries(files).map(([name, stamp]) =>
    [name, windows ? stamp.replace(/^x:/, "f:") : stamp]));
}

async function apply(root: string, current: Tree, body: Dict, copyOnly: boolean, hasGit: boolean,
  rules: Map<string, Buffer>, hidden: Set<string>) {
  const desired = dict(body.desired);
  const data = dict(body.data);
  const windows = body.windows === true;
  const prior = normalized(current, windows);
  const incoming = new Map<string, { bytes: Buffer; mode: number }>();
  const git: Tree = Object.create(null);
  const seen = new Set<string>();
  let size = 0;
  for (const [name, value] of Object.entries(data)) {
    const metadata = name === ".git" || name.startsWith(".git/");
    portable(name, metadata);
    check(metadata || !localOnly(name), `Unsafe project path: ${name}`);
    check(typeof value === "string");
    if (metadata) {
      check(!hasGit && !Object.keys(current).length && typeof body.gitDigest === "string");
      safeGit(name);
      if (value === "dir") { git[name] = value; continue; }
    }
    check(/^[xf]:/.test(value));
    const bytes = Buffer.from(value.slice(2), "base64");
    size += bytes.length;
    check(size <= maxBytes && bytes.toString("base64") === value.slice(2));
    const stamp = `${value[0]}:${bytes.length}:${sha(bytes)}`;
    if (metadata) {
      safeGit(name, bytes);
      git[name] = stamp;
    } else {
      check(Object.hasOwn(desired, name) && desired[name] === (windows ? stamp.replace(/^x:/, "f:") : stamp),
        `Invalid project data: ${name}`);
    }
    const executable = value[0] === "x" || (windows && current[name]?.startsWith("x:"));
    incoming.set(name, { bytes, mode: executable ? 0o700 : 0o600 });
  }
  if (body.gitDigest !== null) {
    check(git[".git"] === "dir" && git[".git/HEAD"] && digest(normalized(git, true)) === body.gitDigest,
      "Git transfer verification failed.");
  }
  // Two individually valid projects can exceed the bound when merged. Reject
  // the whole plan before writing a tree that the next scan could never read.
  let mergedBytes = 0;
  for (const [name, stamp] of Object.entries({ ...desired, ...git })) {
    const metadata = Object.hasOwn(git, name);
    portable(name, metadata);
    check(metadata || !localOnly(name), `Unsafe project path: ${name}`);
    const folded = name.normalize("NFC").toLowerCase();
    check(!seen.has(folded) && seen.size < maxEntries, `Colliding project paths: ${name}`);
    seen.add(folded);
    const slash = name.lastIndexOf("/");
    const tree = metadata ? git : desired;
    if (slash >= 0) check(tree[name.slice(0, slash)] === "dir", `Invalid project folder: ${name}`);
    if (Object.hasOwn(prior, name)) check((stamp === "dir") === (prior[name] === "dir"), `File type conflict: ${name}`);
    if (stamp !== "dir") {
      if (!Object.hasOwn(prior, name) || prior[name] !== stamp)
        check(incoming.has(name), `Missing project data: ${name}`);
      check(typeof stamp === "string");
      mergedBytes += Number(stamp.split(":")[1]);
      check(mergedBytes <= maxBytes, "Combined project exceeds 64 MiB.");
    }
  }
  const removed = Object.keys(prior).filter(name => !Object.hasOwn(desired, name) || desired[name] !== prior[name]);
  check(!copyOnly || !removed.length, "A project move cannot overwrite existing files.");
  // A remote edit to .gitignore must not publish formerly private files on
  // the next scan. Check the proposed rules before changing the worktree.
  const ruleFile = (name: string) => /(^|\/)\.gitignore$/i.test(name) || name === ".git/info/exclude";
  if (removed.some(ruleFile) || Array.from(incoming.keys()).some(ruleFile)) {
    const next = new Map(rules);
    for (const name of removed) next.delete(name);
    for (const [name, file] of incoming) if (ruleFile(name)) next.set(name, file.bytes);
    const planned = Object.entries(desired).map(([name, stamp]) => stamp === "dir" ? `${name}/` : name);
    const ignored = await ignoredPaths(next, [...hidden, ...planned]);
    for (const name of hidden) check(ignored.has(name.replace(/\/$/, "")), "Git ignore change would expose local files.");
    for (const name of Object.keys(desired)) check(!ignored.has(name), "Cannot write a Git-ignored project path.");
  }
  await directory(root);
  const stage = await fs.mkdtemp(path.join(root, ".rubato-transfer-"));
  const undo: Array<() => Promise<void>> = [];
  const ordered = (names: string[]) => names.sort((a, b) => a.length - b.length);
  const staged = new Map<string, string>();
  try {
    for (const [name, { bytes, mode }] of incoming) {
      const file = path.join(stage, randomUUID());
      await fs.writeFile(file, bytes, { flag: "wx", mode });
      staged.set(name, file);
    }
    // Move aside, then check the actual inode we took. A racing creator cannot
    // be overwritten: installation and rollback both use exclusive links.
    for (const name of ordered(removed).reverse()) {
      const file = path.join(root, name);
      await directory(path.dirname(file));
      if (prior[name] === "dir") {
        await fs.rmdir(file);
        undo.push(async () => { await fs.mkdir(file); });
      } else {
        const backup = path.join(stage, randomUUID());
        await fs.rename(file, backup);
        undo.push(() => fs.link(backup, file));
        check((await readFile(backup, maxBytes)).stamp === current[name], `Project changed: ${name}`);
      }
    }
    for (const name of ordered([...Object.keys(desired), ...Object.keys(git)])) {
      if (Object.hasOwn(prior, name) && prior[name] === desired[name]) continue;
      const file = path.join(root, name);
      await directory(path.dirname(file));
      const prepared = staged.get(name);
      if (!prepared) {
        await fs.mkdir(file, { mode: 0o700 });
        undo.push(() => fs.rmdir(file));
      } else {
        await fs.link(prepared, file);
        undo.push(async () => {
          const info = await fs.lstat(file);
          check(info.ino === (await fs.lstat(prepared)).ino);
          check(sha(await fs.readFile(prepared)) === sha(incoming.get(name)!.bytes));
          await fs.unlink(file);
        });
      }
    }
  } catch (error) {
    for (const restore of undo.reverse()) {
      try { await restore(); } catch { throw new Error(`Concurrent changes. Recovery files retained in ${stage}`); }
    }
    await fs.rm(stage, { recursive: true });
    throw error;
  }
  await fs.rm(stage, { recursive: true });
}

export async function projectTransfer(ctx: Context, action: string, input: unknown) {
  const body = dict(input);
  const peer = dict(body.peer);
  const raw = body.workspaceRoot;
  check(body.environmentId === ctx.environmentId && typeof peer.environmentId === "string" &&
    peer.environmentId !== ctx.environmentId && typeof peer.workspaceRoot === "string", "Unexpected project device.");
  check(typeof raw === "string" && path.isAbsolute(raw) && !raw.split(/[\\/]/).includes("..") &&
    !raw.startsWith("\\\\") && (body.operation === "sync" || body.operation === "move"));
  const root = path.resolve(raw);
  const state = path.resolve(ctx.stateDir);
  check(!contains(root, os.homedir()) && !contains(root, state) && !contains(state, root), "Unsafe project folder.");
  portable(root.slice(path.parse(root).root.length).split(path.sep).join("/"));
  const registered = ctx.roots.some(r => path.relative(r, root) === "");
  const copyOnly = body.destination === true && (body.operation === "move" || !registered);
  check(registered || copyOnly, "Project folder is not registered.");
  const key = sha(JSON.stringify([ctx.environmentId, root, peer.environmentId, peer.workspaceRoot]));
  const store = path.join(state, "project-transfers");
  const checkpoint = path.join(store, `${key}.json`);
  const receipt = path.join(store, `${key}.destination`);
  check(!Array.from(busy).some(other => contains(other, root) || contains(root, other)), "Project transfer is busy.");
  busy.add(root);
  try {
    const exists = await directory(root, true);
    check(exists || (copyOnly && body.operation === "move"), "Project folder is missing.");
    if (!registered && exists && (await fs.readdir(root)).some(name => !localOnly(name))) {
      check(await stat(receipt) && await fs.readFile(receipt, "utf8") === await identity(root),
        "Move destination is not empty.");
      check(action !== "read", "Cannot read an unregistered project.");
    }
    const saved: { folder: string; files: Tree } | null = await stat(checkpoint)
      ? JSON.parse(await fs.readFile(checkpoint, "utf8")) : null;
    const baseline = saved?.files ?? null;
    // The renderer can only narrow the portable set. Re-evaluate local exclusions
    // independently on every apply, including names that do not exist yet.
    const omitted = new Set<string>();
    if (body.omit !== undefined) {
      check(Array.isArray(body.omit) && body.omit.length <= maxEntries * 4);
      for (const name of body.omit) { check(typeof name === "string"); omitted.add(name); }
    }
    const projected = (tree: Tree) => Object.fromEntries(Object.entries(tree).filter(([name]) => !omitted.has(name)));
    const candidates: string[] = [];
    if (action === "scope") {
      check(Array.isArray(body.paths) && body.paths.length <= maxEntries * 4);
      for (const item of body.paths) {
        check(typeof item === "string");
        portable(item.replace(/\/$/, ""));
        candidates.push(item);
      }
    } else if (action === "apply") {
      for (const [name, stamp] of Object.entries(dict(body.desired))) {
        portable(name);
        check(!omitted.has(name) && !localOnly(name), `Unsafe project path: ${name}`);
        candidates.push(stamp === "dir" ? `${name}/` : name);
      }
    }
    const inspect = async () => {
      const present = await directory(root, true);
      const folder = present ? await identity(root) : null;
      check(!saved || (folder === saved.folder && baseline), "Project folder was replaced. Check the linked folder.");
      const head = present ? await gitHead(root) : null;
      const names = action === "read" && Array.isArray(body.names) ? new Set<string>(body.names) : new Set<string>();
      const git = (action === "read" && body.git === true) || (action === "verify" && typeof body.gitDigest === "string");
      const { files, data, gitDigest, excluded, policy, hasRules, rules, hidden, retained, visibleBase } = present
        ? await scan(root, names, git, candidates, baseline)
        : { files: {}, data: {}, gitDigest: null, excluded: [], policy: null, hasRules: false,
            rules: new Map<string, Buffer>(), hidden: new Set<string>(), retained: [], visibleBase: null };
      if (present) check(folder === await identity(root), "Project folder changed during transfer.");
      const revision = sha(JSON.stringify([folder, digest(files), head, policy, baseline && digest(baseline)]));
      const pruneBaseline = Object.keys(baseline ?? {}).length !== Object.keys(visibleBase ?? {}).length;
      return { folder, excluded, rules, hidden, data, gitDigest, snapshot: {
        exists: present, files, head, revision, baseline: visibleBase, pruneBaseline,
        hasRules, retained, windows: process.platform === "win32",
      } };
    };
    const { folder, excluded, snapshot, data, gitDigest, rules, hidden } = await inspect();
    if (action === "scan") return snapshot;
    check(snapshot.revision === body.revision, "Project changed during transfer. Retry synchronization.");
    if (action === "scope") return { excluded };
    if (action === "read") return { data, gitDigest };
    if (action === "verify") {
      check(snapshot.exists && gitDigest === body.gitDigest, "Project transfer verification failed.");
      return snapshot;
    }
    if (action === "checkpoint") {
      check(snapshot.exists);
      await fs.mkdir(store, { recursive: true, mode: 0o700 });
      const temp = `${checkpoint}.${randomUUID()}`;
      await fs.writeFile(temp, JSON.stringify({ folder, files: normalized(projected(snapshot.files), body.windows === true) }), { mode: 0o600, flag: "wx" });
      await fs.rename(temp, checkpoint);
      return { saved: true };
    }
    check(action === "apply" && (body.operation === "sync" || copyOnly));
    if (!exists) {
      const pending = [root];
      let parent = path.dirname(root);
      while (!await directory(parent, true)) { pending.push(parent); parent = path.dirname(parent); }
      for (const dir of pending.reverse()) {
        await directory(path.dirname(dir));
        await fs.mkdir(dir, { mode: 0o700 });
      }
    }
    if (!registered) {
      await fs.mkdir(store, { recursive: true, mode: 0o700 });
      await fs.writeFile(receipt, await identity(root), { mode: 0o600 });
    }
    check(!excluded.length, "Cannot write a Git-ignored project path.");
    check(body.gitDigest === null || !Object.keys(snapshot.files).length);
    await apply(root, projected(snapshot.files), body, copyOnly, snapshot.head !== null, rules, hidden);
    return (await inspect()).snapshot;
  } finally { busy.delete(root); }
}
