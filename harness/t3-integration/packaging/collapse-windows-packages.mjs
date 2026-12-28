// Only run on disposable Windows stages. Keep Node's package boundaries (including
// nested versions), external imports, entry paths and native worker URLs intact.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Audited layouts, not guesses based on package size. No wildcard public API,
// bin, plugin discovery or arbitrary CJS deep imports. Keep multi-entry CJS
// graphs loose: Bun cannot split them without duplicating module instances.
const layouts = new Map([
  ["typebox", ["build/"]],
  ["@bufbuild/protobuf", ["dist/esm/", "dist/cjs/"]],
  ["@msgpack/msgpack", ["dist.esm/", "dist.cjs/"]],
  ["zod-to-json-schema", ["dist/esm/"]],
  ["json-schema-to-ts", ["lib/esm/", "lib/cjs/"]],
  ["@smithy/core", ["dist-es/"]],
  ["@smithy/types", ["dist-es/"]],
  ["@aws-sdk/core", ["dist-es/"]],
  ["@aws-sdk/types", ["dist-es/"]],
  ["jose", ["dist/browser/", "dist/node/esm/"]],
]);
for (const name of ["core", "api", "api-logs", "sdk-metrics", "sdk-trace", "resources"]) {
  layouts.set(`@opentelemetry/${name}`, ["build/src/", "build/esm/", "build/esnext/"]);
}
const js = /\.[cm]?js$/;
const posix = file => file.split(path.sep).join("/");
const call = "harness/companion/call-agent";

function entryPoints(pkg) {
  const entries = new Set();
  function visit(value) {
    if (typeof value === "string" && js.test(value)) entries.add(value.replace(/^\.\//, ""));
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  }
  visit([pkg.main, pkg.module, pkg.esnext, pkg.exports]);
  return [...entries].sort();
}

async function inventory(root) {
  const packages = [];
  const deep = new Set();
  let usesRx = false;
  let typedEmitter = false;
  // Inspect even workers, path-loaded features and private nested dependencies.
  // A deep path not accounted for by public exports vetoes the transformation.
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const rel = posix(path.relative(root, file));
    if (entry.name === "package.json" && /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package.json$/.test(rel)) {
      const pkg = JSON.parse(await readFile(file, "utf8"));
      if (layouts.has(pkg.name) || pkg.name === "rxjs") packages.push({ dir: entry.parentPath, pkg });
      if (rel === `${call}/node_modules/typed-emitter/package.json` && pkg.version === "2.1.0" && pkg.optionalDependencies?.rxjs === "*") {
        typedEmitter = true;
      } else if (pkg.dependencies?.rxjs || pkg.optionalDependencies?.rxjs || pkg.peerDependencies?.rxjs) usesRx = true;
    }
    if (!js.test(entry.name)) continue;
    const source = await readFile(file, "utf8");
    if (!rel.includes("/node_modules/rxjs/") && /["'`]rxjs(?:["'`/])/.test(source)) usesRx = true;
    for (const [, name, sub] of source.matchAll(/(?:from\s*|import\s*\(?\s*|require(?:\.resolve)?\s*\(\s*)["'`]((?:@[\w.-]+\/)?[\w.-]+)\/([^"'`\s]+)["'`]/g)) {
      if (layouts.has(name)) deep.add(`${name}/${sub}`);
    }
  }
  return { packages, deep, pruneRx: typedEmitter && !usesRx };
}

async function build(dir, bun, files, entries, cjs) {
  const temp = await mkdtemp(path.join(tmpdir(), "rubato-collapse-"));
  const out = path.join(temp, "out");
  const src = path.join(temp, "src");
  try {
    // Bun can drop re-export definitions from split sideEffects:false packages.
    // Never change published metadata or let the compiler see workspace peers.
    await cp(dir, src, { recursive: true });
    for (const file of await readdir(src, { recursive: true })) {
      if (path.basename(file) !== "package.json") continue;
      const manifest = path.join(src, file);
      const meta = JSON.parse(await readFile(manifest, "utf8"));
      delete meta.sideEffects;
      await writeFile(manifest, JSON.stringify(meta));
    }
    const ext = path.extname(entries[0]);
    execFileSync(bun, ["build", "--target=node", "--packages=external", "--root=.", `--outdir=${out}`,
      `--entry-naming=[dir]/[name]${ext}`, ...(cjs ? ["--format=cjs"] : ["--splitting", "--chunk-naming=shared-[hash].mjs"]),
      ...entries.map(file => `./${file}`)], { cwd: src, stdio: ["ignore", "ignore", "pipe"] });
    const generated = (await readdir(out, { recursive: true, withFileTypes: true })).filter(e => e.isFile());
    if (generated.length >= files.length) return;
    for (const file of entries) if (!existsSync(path.join(out, file))) throw new Error(`Missing bundled entry: ${file}`);
    for (const file of files) await rm(path.join(dir, file));
    await cp(out, dir, { recursive: true });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function collapsePureJsPackages(root, { bun = "bun", protectedPaths = new Set() } = {}) {
  const { packages, deep, pruneRx } = await inventory(root);
  const changed = [];
  for (const { dir, pkg } of packages) {
    const rel = posix(path.relative(root, dir));
    if (!rel.endsWith(`node_modules/${pkg.name}`) || pkg.bin || existsSync(path.join(dir, "node_modules")) || protectedPaths.has(rel) ||
        [...protectedPaths].some(file => file.startsWith(`${rel}/`))) continue;
    const tree = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(e => !e.isDirectory());
    if (tree.some(e => !e.isFile() || !(js.test(e.name) || /^(?:package\.json|licen[cs]e(?:\.(?:md|txt))?|notice|tsconfig\.[\w.]+\.json)$/i.test(e.name)))) continue;
    const files = tree.filter(e => js.test(e.name)).map(e => posix(path.relative(dir, path.join(e.parentPath, e.name))));
    if (files.length < 15) continue;
    // typed-emitter's optional dependency exists only for its TypeScript declarations.
    if (pkg.name === "rxjs") {
      if (pruneRx && rel === `${call}/node_modules/rxjs` && pkg.version === "7.8.2") {
        await rm(dir, { recursive: true });
        changed.push(rel);
      }
      continue;
    }
    if (JSON.stringify(pkg.exports ?? {}).includes("*")) continue;
    if ([...deep].some(spec => spec.startsWith(`${pkg.name}/`) && !pkg.exports?.[`.${spec.slice(pkg.name.length)}`])) continue;
    let unsafe = false;
    for (const file of files) {
      const text = await readFile(path.join(dir, file), "utf8");
      if (/import\.meta|__dirname|__filename|\breadFileSync\b|require\.resolve/.test(text)) unsafe = true;
      // OpenTelemetry reads OS machine IDs; Smithy streams user-supplied files.
      if (/['"](?:node:)?fs(?:\/promises)?['"]/.test(text) &&
          !(pkg.name === "@opentelemetry/resources" && /getMachineId-(linux|bsd)\.js$/.test(file)) &&
          pkg.name !== "@smithy/core") unsafe = true;
      if (unsafe) break;
    }
    if (unsafe) continue;
    const entries = entryPoints(pkg);
    for (const prefix of layouts.get(pkg.name)) {
      const selected = entries.filter(e => e.startsWith(prefix));
      if (!selected.length || selected.some(e => !files.includes(e))) continue;
      const ext = path.extname(selected[0]);
      const cjs = /(?:cjs|build\/src)\/$/.test(prefix) || ext === ".cjs";
      if ((cjs && selected.length > 1) || selected.some(e => path.extname(e) !== ext)) continue;
      const inputs = files.filter(f => f.startsWith(prefix) && path.extname(f) === ext);
      if (inputs.length > selected.length) await build(dir, bun, inputs, selected, cjs);
    }
    if ((await readdir(dir, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).length < tree.length) changed.push(rel);
  }
  return changed.sort();
}
