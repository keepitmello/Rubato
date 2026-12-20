// One last agreed tree per pair, on both servers, not in a particular renderer.
// Directory markers keep empty directories and make delete/edit conflicts visible.
type Tree = Record<string, string>;
export interface TransferLocation { environmentId: string; workspaceRoot: string }
interface Snapshot {
  files: Tree;
  baseline: Tree | null;
  pruneBaseline: boolean;
  revision: string;
  head: string | null;
  hasRules: boolean;
  retained: string[];
  windows: boolean;
  exists: boolean;
}
type Request = <T>(location: TransferLocation, action: string, body: Record<string, unknown>) => Promise<T>;

function equal(a: Tree | null, b: Tree | null) {
  if (!a || !b) return a === b;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && a[key] === b[key]);
}

function normalize(files: Tree, windows: boolean) {
  return Object.fromEntries(Object.entries(files).map(([key, value]) =>
    [key, windows ? value.replace(/^x:/, "f:") : value]));
}

function merge(left: Tree, right: Tree, base: Tree | null, move: boolean) {
  const result: Tree = Object.create(null);
  const conflict = (name: string): never => { throw new Error(`Project file conflict: ${name}`); };
  for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = Object.hasOwn(left, name) ? left[name] : undefined;
    const b = Object.hasOwn(right, name) ? right[name] : undefined;
    const old = base && Object.hasOwn(base, name) ? base[name] : undefined;
    const next = a === b ? a : move ? (b === undefined ? a : conflict(name)) :
      a === old ? b : b === old ? a : conflict(name);
    if (next !== undefined) result[name] = next;
    if (a && b && (a === "dir") !== (b === "dir")) conflict(name);
  }
  const seen = new Set<string>();
  for (const name of Object.keys(result)) {
    const key = name.normalize("NFC").toLowerCase();
    const slash = name.lastIndexOf("/");
    if (seen.has(key) || (slash >= 0 && result[name.slice(0, slash)] !== "dir")) conflict(name);
    seen.add(key);
  }
  return result;
}

// Do not leave a sibling request holding the server's project lock on immediate retry.
async function both<T>(requests: [T | Promise<T>, T | Promise<T>]) {
  const [a, b] = await Promise.allSettled(requests);
  if (a.status === "rejected") throw a.reason;
  if (b.status === "rejected") throw b.reason;
  return [a.value, b.value] as const;
}

export async function runProjectTransfer(source: TransferLocation, target: TransferLocation,
  operation: "sync" | "move", request: Request) {
  if (source.environmentId === target.environmentId || !["sync", "move"].includes(operation))
    throw new Error("Expected two different project environments.");
  const move = operation === "move";
  const endpoint = (here: TransferLocation, peer: TransferLocation, destination: boolean) =>
    <T>(action: string, body: Record<string, unknown> = {}) => request<T>(here, action,
      { ...body, environmentId: here.environmentId, workspaceRoot: here.workspaceRoot,
        peer: { environmentId: peer.environmentId, workspaceRoot: peer.workspaceRoot }, destination, operation });
  const left = endpoint(source, target, false);
  const right = endpoint(target, source, true);
  const [a, b] = await both([left<Snapshot>("scan"), right<Snapshot>("scan")]);
  if (!a.exists || (!move && !b.exists)) throw new Error("Project folder is missing.");
  if (!Array.isArray(a.retained) || !Array.isArray(b.retained))
    throw new Error("Update both devices before transferring project files.");
  const windows = a.windows || b.windows;
  // A routine check where both live trees still match both checkpoints has
  // nothing to apply or re-verify. Never take this shortcut for a move.
  if (!move && a.head === b.head && a.baseline && !a.pruneBaseline && !b.pruneBaseline &&
    equal(a.baseline, b.baseline) && equal(normalize(a.files, windows), a.baseline) &&
    equal(normalize(b.files, windows), b.baseline)) {
    return { verified: true, files: Object.values(a.files).filter(value => value !== "dir").length,
      operation, sourceRetained: true };
  }
  // A missing path may be ignored, not deleted. Ask both servers about the
  // union (including absent paths) before requesting any file contents.
  const paths = [...new Set([a.files, b.files, a.baseline, b.baseline].flatMap(tree =>
    Object.entries(tree ?? {}).map(([name, stamp]) => stamp === "dir" ? `${name}/` : name)))];
  const scope = async (side: typeof left, snapshot: Snapshot) => snapshot.hasRules
    ? (await side<{ excluded: string[] }>("scope", { paths, revision: snapshot.revision })).excluded : [];
  const [local, remote] = await both([scope(left, a), scope(right, b)]);
  const excluded = new Set([...local, ...remote]);

  const project = (tree: Tree) => Object.fromEntries(Object.entries(tree).filter(([name]) => !excluded.has(name)));
  const x = normalize(project(a.files), windows);
  const y = normalize(project(b.files), windows);
  const baseA = a.baseline && project(a.baseline);
  const baseB = b.baseline && project(b.baseline);
  // A failed second checkpoint can only be repaired automatically if both live trees agree.
  if (!equal(baseA, baseB) && !equal(x, y)) throw new Error("Project sync history conflict.");
  const desired = merge(x, y, baseA, move);
  // Keep only local directory scaffolding when deleting its last portable
  // child. Never recursively remove a folder containing ignored descendants.
  const retained = new Set([...a.retained, ...b.retained]);
  const needed = new Set<string>();
  for (const name of Object.keys(desired).sort((a, b) => b.length - a.length)) {
    if (retained.has(name) && !needed.has(name) && desired[name] === "dir" &&
      (!Object.hasOwn(x, name) || !Object.hasOwn(y, name))) delete desired[name];
    else if (name.includes("/")) needed.add(name.slice(0, name.lastIndexOf("/")));
  }
  for (const name of retained) if (!Object.hasOwn(desired, name)) excluded.add(name);
  const omit = [...excluded];
  const seedGit = a.head !== null && b.head === null && Object.keys(b.files).length === 0 && !b.baseline;
  if (!seedGit && a.head !== b.head) throw new Error("Git HEAD differs between project folders.");
  const changes = (tree: Tree) => Object.keys(desired).filter(name =>
    !Object.hasOwn(tree, name) || desired[name] !== tree[name]);
  const toLeft = changes(x);
  const toRight = changes(y);
  const read = (from: typeof left, snapshot: Snapshot, names: string[], git: boolean) =>
    names.length || git ? from<{ data: unknown; gitDigest: string | null }>("read",
      { revision: snapshot.revision, names, git }) : { data: {}, gitDigest: null };
  const [forward, reverse] = await both([read(left, a, toRight, seedGit), read(right, b, toLeft, false)]);
  const update = async (side: typeof left, before: Snapshot, current: Tree, packet: typeof forward) => {
    if (before.exists && equal(current, desired) && packet.gitDigest === null) return before;
    return side<Snapshot>("apply", { revision: before.revision, desired, windows, omit, ...packet });
  };
  const afterB = await update(right, b, y, forward);
  const afterA = move ? a : await update(left, a, x, reverse);
  const verify = async (side: typeof left, after: Snapshot) => {
    const now = await side<Snapshot>("verify", { revision: after.revision, gitDigest: forward.gitDigest });
    if (!now.exists || now.head !== a.head || !equal(normalize(project(now.files), windows), desired))
      throw new Error("Project transfer verification failed.");
    return now;
  };
  const [verifiedA, verifiedB] = await both([verify(left, afterA), verify(right, afterB)]);
  for (const [side, now] of [[left, verifiedA], [right, verifiedB]] as const) {
    if (now.pruneBaseline || !equal(now.baseline, desired)) {
      const saved = await side<{ saved: boolean }>("checkpoint", { revision: now.revision, windows, omit });
      if (!saved.saved) throw new Error("Could not save project sync history.");
    }
  }
  return { verified: true, files: Object.values(desired).filter(value => value !== "dir").length,
    operation, sourceRetained: true };
}
