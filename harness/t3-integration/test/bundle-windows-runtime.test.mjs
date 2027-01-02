import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateCandidateStage } from "../../pi-runtime/features/rubato-components/validate-stage.mjs";
import { packWindowsBundleV2 } from "../../rubato-pi/src/bundle-archive.mjs";
import { prestageRubatoBundleV2, verifyUnpackedStageIntegrity } from "../overlay/apps/desktop/src/rubato/RubatoBundleUnpack.ts";
import { bundleWindowsRuntime, planWindowsRuntime, RAW_STATIC_ASSETS, resolveWsWrapper, sealWindowsRuntime } from "../packaging/bundle-windows-runtime.mjs";
import { readEngineReceiptProtectedPaths, shouldStripPath } from "../packaging/stage-rubato-bundle.mjs";

const stage = "engine/pi/rubato-pi-stage.json";
const component = "engine/pi/rubato-features/rubato-components";
const outputs = ["rubato-chunks/server.mjs", "node_modules/vendor/worker.mjs", "engine/pi/node_modules/pi/native.node",
  "harness/companion/call-agent/node_modules/sdk/voice.ogg", "harness/skills/research/SKILL.md", "harness/prompts/lead.md"];

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "rb-seal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "stage");
  function put(name, content) {
    const file = path.join(src, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }
  put("bundle.json", { version: "1.0.0", commit: "test", platform: "win32", arch: "x64" });
  put("engine/pi/rubato-install.json", { hashes: {} });
  put(`${component}/bootstrap.mjs`, "export const ready = true;");
  put(`${component}/rubato-build.json`, { assets: [{ path: "bootstrap.mjs" }] });
  const hooks = ["dist/main.js", "dist/main.d.ts", "dist/core/agent-session-services.js", "dist/core/agent-session-services.d.ts"];
  put(stage, { files: hooks.map(hook => ({ path: `node_modules/@earendil-works/pi-coding-agent/${hook}`,
    patches: [`runtime-factories/${hook}`] })), addedFiles: [], binShims: [] });
  for (const key of outputs) put(key, key);
  sealWindowsRuntime(src);
  return { dir, src, put };
}

for (const mounted of [false, true]) {
  test(`deployed seal checks every output in both validators (${mounted ? "junctions" : "ordinary directories"})`, async t => {
    const { src, dir } = fixture(t);
    const outputDir = path.join(dir, "packs");
    const { manifest } = await packWindowsBundleV2(src, { outputDir });
    const root = mounted ? await prestageRubatoBundleV2(outputDir, { env: { LOCALAPPDATA: dir } }) : src;
    const at = key => path.join(root, key);
    const receipt = JSON.parse(readFileSync(at(stage)));
    assert.equal(receipt.deployed.files.length + 1, manifest.fileCount);
    assert.equal(createHash("sha256").update(readFileSync(at(stage))).digest("hex"), manifest.stageSha256);
    const { files } = await readEngineReceiptProtectedPaths(at("engine/pi"));
    assert.ok(files.has(outputs[2]));
    assert.ok(!files.has(`engine/pi/${receipt.files[0].path}`), "source hooks are provenance, not deployed files");
    const verify = [() => verifyUnpackedStageIntegrity(root, manifest.stageSha256), () => validateCandidateStage(at("engine/pi"), receipt)];
    for (const check of verify) await check();
    for (const key of outputs) {
      writeFileSync(at(key), "tampered");
      for (const check of verify) await assert.rejects(check(), /hash mismatch/);
      writeFileSync(at(key), key);
    }
    if (!mounted) {
      const alias = path.join(dir, "redirected", "engine/pi");
      mkdirSync(path.dirname(alias), { recursive: true });
      symlinkSync(at("engine/pi"), alias, "junction");
      await assert.rejects(validateCandidateStage(alias, receipt), /escaped runtime/);
    }
    if (process.platform !== "win32") {
      const escaped = path.join(dir, "outside");
      writeFileSync(escaped, outputs[1]);
      rmSync(at(outputs[1]));
      symlinkSync(escaped, at(outputs[1]));
      for (const check of verify) await assert.rejects(check(), /escaped runtime/);
    }
  });
}

test("the Windows compiler rejects non-Windows stages before producing output", async t => {
  const { src, dir, put } = fixture(t);
  for (const platform of ["darwin", "linux"]) {
    put("bundle.json", { platform });
    await assert.rejects(bundleWindowsRuntime(src, path.join(dir, "out")), /Not a Windows stage/);
  }
});

test("Windows runtime bundler preserves dynamic rubato-auth entrypoints", () => {
  const source = readFileSync(new URL("../packaging/bundle-windows-runtime.mjs", import.meta.url), "utf8");
  assert.match(source, /core\/model-runtime\.js/);
  assert.match(source, /utils\/open-browser\.js/);
});

test("Windows runtime bundler keeps @cursor/sdk and its runtime deps loose and external", () => {
  const source = readFileSync(new URL("../packaging/bundle-windows-runtime.mjs", import.meta.url), "utf8");
  assert.match(source, /"@cursor\/sdk"/);
  assert.match(source, /@statsig\\\/\(\?:js-client\|client-core\)/);
  assert.match(source, /\|zod\)/);
});

test("Windows runtime bundler resolves ws/wrapper.mjs whether local or hoisted by dedupe", () => {
  const local = "harness/companion/call-agent/node_modules/ws/wrapper.mjs";
  const hoisted = "node_modules/ws/wrapper.mjs";
  assert.equal(resolveWsWrapper([local, hoisted]), local);
  assert.equal(resolveWsWrapper([local]), local);
  assert.equal(resolveWsWrapper([hoisted]), hoisted);
  assert.throws(() => resolveWsWrapper([]), /Missing ws\/wrapper\.mjs/);
});

// ---------------------------------------------------------------------------
// Fast structural Windows runtime coverage verification (runs in preflight).
// Verifies against the REAL planWindowsRuntime() rules — never a manual copy.
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CODE_EXT_RE = /\.(?:mjs|cjs|js|ts)$/;
const ASSET_OR_CODE_EXT_RE = /\.(?:mjs|cjs|js|ts|css|html|json|sh|md|png|jpg|jpeg|gif|svg|ico|webp|wasm|ogg|proto|tmpl)$/;
const RELATIVE_IMPORT_RE = /(?:import|export)\s[^'"`]*?from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)|^\s*import\s*['"](\.[^'"]+)['"]/gm;

const STAGED_REPO_DIRS = [
  "harness/pi-server",
  "harness/rubato-pi",
  "harness/t3-integration/src",
  "harness/skills",
  "harness/companion",
  "harness/scheduler",
  "harness/prompts",
  "packages/schedule-core",
  "packages/rubato-config-core",
  "packages/model-core",
  "harness/msearch",
  "harness/scripts",
  "harness/push-relay",
  "harness/pi-runtime",
  "harness/t3-integration/assets",
  "harness/t3-integration/overlay/apps/server/src/provider",
];

const STAGED_REPO_FILES = [
  "packages/rubato-runtime/src/dream/child-env.ts",
  "harness/t3-integration/write-gui-settings.mjs",
  "harness/t3-integration/agy-lead.mjs",
  "harness/t3-integration/agy-acp-approval.mjs",
  "harness/t3-integration/agy-mcp-server.mjs",
  "harness/t3-integration/agy-mcp-daemon.mjs",
  "harness/t3-integration/agy-mcp-client.mjs",
];

const STAGED_NODE_CLI_BUNDLES = [
  { bundled: "harness/scripts/control/config-worker.bundled.mjs", devSource: "harness/scripts/control/config-worker.ts" },
  { bundled: "packages/rubato-runtime/src/dream/cli.bundled.mjs", devSource: "packages/rubato-runtime/src/dream/cli.ts" },
  { bundled: "packages/rubato-runtime/src/user-memory/cli.bundled.mjs", devSource: "packages/rubato-runtime/src/user-memory/cli.ts" },
];

const RUNTIME_SCAN_ROOTS = [
  "harness/t3-integration/src",
  "harness/companion",
  "harness/pi-server/src",
  "harness/rubato-pi/src",
  "harness/scripts",
  "harness/scheduler/src",
  "harness/msearch",
  "harness/push-relay",
];

// Non-bundle dynamic imports in the desktop/server overlay that deliberately do
// not live in the Windows rt/ runtime bundle.
const NON_BUNDLE_OVERLAY_IMPORTS = new Map([
  // Lives inside resources/app.asar/rubato-fixed/, not rt/
  ["harness/t3-integration/overlay/apps/desktop/src/updates/RubatoFastPatch.ts", /pathToFileURL\(fixed\)\.href/],
  // macOS-only optional native addon
  ["harness/t3-integration/overlay/apps/desktop/src/window/rubatoWindowMaterial.ts", /import\(LIQUID_GLASS_MODULE\)/],
  // Inline child script whose argv[1] is paths.bridgeModule (verified separately)
  ["harness/t3-integration/overlay/apps/desktop/src/rubato/RubatoEngineLifecycle.ts", /import\(process\.argv\[1\]\)/],
]);

// Dev-checkout or macOS-only file paths referenced by runtime code behind
// `manifest` / `process.platform === "darwin"` guards and intentionally not
// shipped in packaged Windows bundles.
const NON_PACKAGED_RUNTIME_REFS = new Set([
  "harness/t3-integration/gui-update.sh",
  "harness/t3-integration/upstream.json",
]);

const posix = (p) => p.split(path.sep).join("/");

function stripCommentsPreserveLines(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === "\\" && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      // Avoid matching protocol slashes inside unquoted regex/urls if preceded by ':'
      if (i > 0 && source[i - 1] === ":") {
        out += ch;
        i += 1;
        continue;
      }
      while (i < n && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i + 1 < n) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

function readBalancedParens(text, openIdx) {
  let depth = 0;
  let i = openIdx;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i += 1;
      while (i < n) {
        if (text[i] === "\\" && i + 1 < n) { i += 2; continue; }
        if (text[i] === ch) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { end: i, inner: text.slice(openIdx + 1, i), full: text.slice(openIdx, i + 1) };
    }
    i += 1;
  }
  return null;
}

function parseLiteralJoinArgs(argList) {
  const parts = argList.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out = [];
  for (const part of parts) {
    const m = /^(['"])([^'"]+)\1$/.exec(part);
    if (!m) return null;
    out.push(m[2]);
  }
  return out;
}

function walkRepoDir(repoRoot, relDir, out, { skipNodeModules = true, filterWin32Strip = true } = {}) {
  const abs = path.join(repoRoot, relDir);
  if (!existsSync(abs)) return;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (skipNodeModules && (entry.name === "node_modules" || entry.name === ".rubato")) continue;
    const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (filterWin32Strip && shouldStripPath(childRel, "win32", "x64")) continue;
    if (entry.isDirectory()) walkRepoDir(repoRoot, childRel, out, { skipNodeModules, filterWin32Strip });
    else if (entry.isFile()) out.add(childRel);
  }
}

function collectStagedWin32RepoFiles(repoRoot) {
  const staged = new Set();
  for (const dir of STAGED_REPO_DIRS) walkRepoDir(repoRoot, dir, staged);
  for (const file of STAGED_REPO_FILES) {
    if (existsSync(path.join(repoRoot, file)) && !shouldStripPath(file, "win32", "x64")) staged.add(file);
  }
  // Mirror pullTransitiveLocalImports() in stage-rubato-bundle.mjs so transitive
  // repo files (e.g. agy-native-tools.mjs, gui-update.mjs) are included.
  const queue = [...staged];
  const visited = new Set();
  while (queue.length) {
    const rel = queue.pop();
    if (visited.has(rel)) continue;
    visited.add(rel);
    if (!CODE_EXT_RE.test(rel) || rel.includes("node_modules/")) continue;
    const abs = path.join(repoRoot, rel);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf8");
    for (const m of text.matchAll(RELATIVE_IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec?.startsWith(".")) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
      if (target.startsWith("..") || shouldStripPath(target, "win32", "x64")) continue;
      const targetAbs = path.join(repoRoot, target);
      if (!existsSync(targetAbs)) continue;
      const info = statSync(targetAbs);
      if (info.isFile() && !staged.has(target)) {
        staged.add(target);
        queue.push(target);
      } else if (info.isDirectory()) {
        const before = staged.size;
        walkRepoDir(repoRoot, target, staged);
        if (staged.size > before) {
          for (const added of staged) if (!visited.has(added)) queue.push(added);
        }
      }
    }
  }
  // Stage-generated Node CLI bundles (bundleNodeClis in stage-rubato-bundle.mjs).
  for (const { bundled } of STAGED_NODE_CLI_BUNDLES) staged.add(bundled);
  return [...staged].sort();
}

function collectOverlaySourceFiles(repoRoot) {
  const files = new Set();
  for (const dir of [
    "harness/t3-integration/overlay/apps/server/src",
    "harness/t3-integration/overlay/apps/desktop/src",
  ]) {
    walkRepoDir(repoRoot, dir, files, { skipNodeModules: true, filterWin32Strip: true });
  }
  return [...files].filter((f) => CODE_EXT_RE.test(f)).sort();
}

function scanOverlayFile(relFile, rawText) {
  const text = stripCommentsPreserveLines(rawText);
  const targets = [];
  const addTarget = (target, line, kind = "module", span = null) => {
    const norm = path.posix.normalize(target);
    if (!norm.startsWith("..")) targets.push({ from: relFile, line, target: norm, kind, span });
  };

  // 1. Service route tables: `file: "companion/service.mjs"`
  for (const m of text.matchAll(/\bfile\s*:\s*(['"])([^'"]+\.(?:mjs|cjs|js|ts))\1/g)) {
    addTarget(`harness/t3-integration/src/${m[2]}`, lineOf(text, m.index), "module", [m.index, m.index + m[0].length]);
  }
  // 2. `path.join(path.dirname(bridge...), ...)`
  for (const m of text.matchAll(/(?:\b(?:NodePath|path|pathSvc)\.)?join\(\s*(?:\b(?:NodePath|path|pathSvc)\.)?dirname\(\s*(?:bridge|bridgeModule)\s*\)\s*,([^)]+)\)/g)) {
    const args = parseLiteralJoinArgs(m[1]);
    if (args) addTarget(path.posix.join("harness/t3-integration/src", ...args), lineOf(text, m.index), "module", [m.index, m.index + m[0].length]);
  }
  // 3. `path.join(bundle|bundleDir, ...)`
  for (const m of text.matchAll(/(?:\b(?:NodePath|path|pathSvc)\.)?join\(\s*(?:bundleDir|bundle)\s*,([^)]+)\)/g)) {
    const args = parseLiteralJoinArgs(m[1]);
    if (!args) continue;
    const joined = path.posix.join(...args);
    if (/^(?:harness|packages|engine)\//.test(joined) && ASSET_OR_CODE_EXT_RE.test(joined)) {
      addTarget(joined, lineOf(text, m.index), CODE_EXT_RE.test(joined) ? "module" : "raw-asset", [m.index, m.index + m[0].length]);
    }
  }
  // 4. `path.join(harness, ...)`
  for (const m of text.matchAll(/(?:\b(?:NodePath|path|pathSvc)\.)?join\(\s*harness\s*,([^)]+)\)/g)) {
    const args = parseLiteralJoinArgs(m[1]);
    if (!args) continue;
    const joined = path.posix.join("harness", ...args);
    if (ASSET_OR_CODE_EXT_RE.test(joined)) {
      addTarget(joined, lineOf(text, m.index), CODE_EXT_RE.test(joined) ? "module" : "raw-asset", [m.index, m.index + m[0].length]);
    }
  }
  // 5. `path.join(integration, ...)` (integration = join(paths.harnessDir, "t3-integration"))
  for (const m of text.matchAll(/(?:\b(?:NodePath|path|pathSvc)\.)?join\(\s*integration\s*,([^)]+)\)/g)) {
    const args = parseLiteralJoinArgs(m[1]);
    if (!args) continue;
    const joined = path.posix.join("harness/t3-integration", ...args);
    if (ASSET_OR_CODE_EXT_RE.test(joined)) {
      addTarget(joined, lineOf(text, m.index), CODE_EXT_RE.test(joined) ? "module" : "raw-asset", [m.index, m.index + m[0].length]);
    }
  }
  // 6. Direct `bridgeModule` loaders
  const bridgeRef = /\b(?:loadBridge\(|config\.bridgeModule|paths\.bridgeModule)\b/.exec(text);
  if (bridgeRef) {
    addTarget("harness/t3-integration/src/bridge.mjs", lineOf(text, bridgeRef.index), "module", [bridgeRef.index, bridgeRef.index + bridgeRef[0].length]);
  }

  // Exhaustiveness guard: every non-type, non-builtin, non-local dynamic import()
  // in server/desktop overlay must resolve to a verified bundle target above
  // (per inline call or backed by non-inline targets in the same file) or be
  // explicitly allowlisted as non-bundle.
  const unrecognized = [];
  const inlineCoveredSpans = [];
  const nonInlineDynamicImports = [];
  for (const m of text.matchAll(/(?<![\w.$])import\s*\(/g)) {
    const before = text.slice(Math.max(0, m.index - 24), m.index);
    // Skip TS type expressions (`typeof import(...)`, `: import(...)`, `import("...").Foo`)
    if (/\btypeof\s*$|:\s*$|,\s*$/.test(before)) continue;
    const openIdx = m.index + m[0].length - 1;
    const balanced = readBalancedParens(text, openIdx);
    if (!balanced) continue;
    const callText = `import${balanced.full}`;
    const arg = balanced.inner.trim();
    // Skip literal built-ins, Electron, workspace packages, and relative in-overlay modules
    if (/^(['"])(?:node:|electron|@t3tools\/|\.\.?\/)[^'"]*\1/.test(arg)) continue;
    const allowed = NON_BUNDLE_OVERLAY_IMPORTS.get(relFile);
    if (allowed && allowed.test(callText)) continue;
    const callStart = m.index;
    const callEnd = balanced.end + 1;
    if (/\b(?:join|resolve)\s*\(/.test(arg)) {
      const covered = targets.some((t) => t.span && t.span[0] >= callStart && t.span[1] <= callEnd);
      if (!covered) {
        unrecognized.push(`${relFile}:${lineOf(text, m.index)} (${callText.replace(/\s+/g, " ").trim()})`);
      } else {
        inlineCoveredSpans.push([callStart, callEnd]);
      }
    } else {
      nonInlineDynamicImports.push({ line: lineOf(text, m.index), callText });
    }
  }
  if (nonInlineDynamicImports.length > 0) {
    const nonInlineTargets = targets.filter(
      (t) => t.kind === "module" && (!t.span || !inlineCoveredSpans.some(([s, e]) => t.span[0] >= s && t.span[1] <= e)),
    );
    if (nonInlineTargets.length < nonInlineDynamicImports.length) {
      for (const imp of nonInlineDynamicImports.slice(nonInlineTargets.length)) {
        unrecognized.push(`${relFile}:${imp.line} (${imp.callText.replace(/\s+/g, " ").trim()})`);
      }
    }
  }
  return { targets, unrecognized };
}

function scanShippedRuntimeFile(repoRoot, relFile, rawText) {
  const text = stripCommentsPreserveLines(rawText);
  const dir = path.posix.dirname(relFile);
  const targets = [];
  const urlTargetsInFile = new Set();

  // 1. `new URL("<rel>", import.meta.url)`
  for (const m of text.matchAll(/new\s+URL\(\s*(['"`])([^'"`]+)\1\s*,\s*import\.meta\.url\s*\)/g)) {
    const rel = m[2];
    if (rel.includes("${") || rel.endsWith("/") || rel === "." || rel === "..") continue;
    const target = path.posix.normalize(path.posix.join(dir, rel));
    if (target.startsWith("..") || !ASSET_OR_CODE_EXT_RE.test(target)) continue;
    urlTargetsInFile.add(target);
    const prefix = text.slice(Math.max(0, m.index - 40), m.index);
    const isRawRead = /\b(?:readFile|readFileSync|createReadStream)\s*\(\s*$/.test(prefix);
    const isCreateRequire = /\bcreateRequire\s*\(\s*$/.test(prefix);
    if (isCreateRequire && target === "packages/rubato-live-cli/package.json") continue;
    const kind = isRawRead || !CODE_EXT_RE.test(target) ? "raw-asset" : "module";
    targets.push({ from: relFile, line: lineOf(text, m.index), target, kind, via: "new URL" });
  }

  // Drop dev-only `.ts` fallbacks when the same file prefers a sibling `.bundled.mjs`.
  const filtered = targets.filter((item) => {
    if (!item.target.endsWith(".ts")) return true;
    const bundledSibling = item.target.replace(/\.ts$/, ".bundled.mjs");
    return !urlTargetsInFile.has(bundledSibling);
  });

  // 2. `path.join/resolve(here|HOME_HERE|import.meta.dirname|__dirname, ...)`
  const devCliSources = new Set(STAGED_NODE_CLI_BUNDLES.map((b) => b.devSource));
  for (const m of text.matchAll(/(?:\bpath\.)?(?:resolve|join)\(\s*(?:here|HOME_HERE|import\.meta\.dirname|__dirname)\s*,([^)]+)\)/g)) {
    const args = parseLiteralJoinArgs(m[1]);
    if (!args) continue;
    const target = path.posix.normalize(path.posix.join(dir, ...args));
    if (target.startsWith("..") || target.includes("node_modules/") || !ASSET_OR_CODE_EXT_RE.test(target)) continue;
    if (!existsSync(path.join(repoRoot, target))) continue;
    if (devCliSources.has(target)) continue;
    const prefix = text.slice(Math.max(0, m.index - 40), m.index);
    const isRawRead = /\b(?:readFile|readFileSync|createReadStream)\s*\(\s*$/.test(prefix);
    const kind = isRawRead || !CODE_EXT_RE.test(target) ? "raw-asset" : "module";
    filtered.push({ from: relFile, line: lineOf(text, m.index), target, kind, via: "path.join(here)" });
  }

  // 3. `path.join/resolve(repoRoot|root, ...)`
  for (const m of text.matchAll(/(?:\bpath\.)?(?:resolve|join)\(\s*(?:repoRoot|root)\s*,([^)]+)\)/g)) {
    const args = parseLiteralJoinArgs(m[1]);
    if (!args) continue;
    const target = path.posix.normalize(path.posix.join(...args));
    if (!/^(?:harness|packages|engine)\//.test(target) || !ASSET_OR_CODE_EXT_RE.test(target)) continue;
    if (!existsSync(path.join(repoRoot, target))) continue;
    if (devCliSources.has(target)) continue;
    // Optional `.catch(() => null)` imports of unstaged dev modules (e.g. dream/ladder.ts)
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (/\.catch\(\s*\(\)\s*=>\s*null\s*\)/.test(after) && !STAGED_REPO_DIRS.some((d) => target.startsWith(`${d}/`)) && !STAGED_REPO_FILES.includes(target)) {
      continue;
    }
    const prefix = text.slice(Math.max(0, m.index - 40), m.index);
    const isRawRead = /\b(?:readFile|readFileSync|createReadStream)\s*\(\s*$/.test(prefix);
    const kind = isRawRead || !CODE_EXT_RE.test(target) ? "raw-asset" : "module";
    filtered.push({ from: relFile, line: lineOf(text, m.index), target, kind, via: "path.join(repoRoot)" });
  }

  // 4. `path.join(harnessDir, ...)` in runtime-paths.mjs (CLI shims + layout)
  if (relFile === "harness/rubato-pi/src/runtime-paths.mjs") {
    for (const m of text.matchAll(/\bjoin\(\s*(?:harnessDir|harness)\s*,([^)]+)\)/g)) {
      const args = parseLiteralJoinArgs(m[1]);
      if (!args) continue;
      const target = path.posix.normalize(path.posix.join("harness", ...args));
      if (!CODE_EXT_RE.test(target) || !existsSync(path.join(repoRoot, target))) continue;
      filtered.push({ from: relFile, line: lineOf(text, m.index), target, kind: "module", via: "runtime-paths" });
    }
  }

  // 4b. `path.join(integration|companionDir, ...)` in harness modules
  for (const [varRe, base] of [
    [/\bintegration\b/, "harness/t3-integration"],
    [/\bcompanionDir\b/, "harness/companion"],
  ]) {
    const re = new RegExp(`(?:\\bpath\\.)?(?:resolve|join)\\(\\s*${varRe.source}\\s*,([^)]+)\\)`, "g");
    for (const m of text.matchAll(re)) {
      const args = parseLiteralJoinArgs(m[1]);
      if (!args) continue;
      const target = path.posix.normalize(path.posix.join(base, ...args));
      if (NON_PACKAGED_RUNTIME_REFS.has(target)) continue;
      if (!ASSET_OR_CODE_EXT_RE.test(target) || !existsSync(path.join(repoRoot, target))) continue;
      const kind = CODE_EXT_RE.test(target) ? "module" : "raw-asset";
      filtered.push({ from: relFile, line: lineOf(text, m.index), target, kind, via: `path.join(${base})` });
    }
  }

  // 5. `tryImport(["../model-core/...", "../../../../packages/model-core/src/..."])`
  for (const m of text.matchAll(/\btryImport\(\s*\[([^\]]+)\]\s*\)/g)) {
    for (const specMatch of m[1].matchAll(/(['"])(\.\.?\/[^'"]+\.(?:mjs|cjs|js|ts))\1/g)) {
      const target = path.posix.normalize(path.posix.join(dir, specMatch[2]));
      if (!target.startsWith("..") && existsSync(path.join(repoRoot, target))) {
        filtered.push({ from: relFile, line: lineOf(text, m.index), target, kind: "module", via: "tryImport" });
      }
    }
  }

  return filtered;
}

function verifyWindowsRuntimeCoverage({ repoRoot, stagedFiles, plan, overlaySources, runtimeSources }) {
  const stagedSet = new Set(stagedFiles);
  const errors = [];
  const checkedModules = new Set();
  const checkedRawAssets = new Set();

  const checkRef = (ref) => {
    if (shouldStripPath(ref.target, "win32", "x64")) {
      errors.push(`${ref.from}:${ref.line} -> ${ref.target} is stripped by win32 shouldStripPath()`);
      return;
    }
    if (!stagedSet.has(ref.target)) {
      errors.push(`${ref.from}:${ref.line} -> ${ref.target} is NOT staged by stage-rubato-bundle.mjs for win32`);
      return;
    }
    if (ref.kind === "raw-asset") {
      checkedRawAssets.add(ref.target);
      if (!plan.keep.has(ref.target)) {
        errors.push(`${ref.from}:${ref.line} -> raw static asset ${ref.target} is MISSING from Windows runtime keep set`);
      }
      if (plan.entries.has(ref.target)) {
        errors.push(`${ref.from}:${ref.line} -> raw static asset ${ref.target} must NOT be in esbuild entries (would inject Node preamble)`);
      }
    } else {
      checkedModules.add(ref.target);
      if (!plan.entries.has(ref.target) && !plan.keep.has(ref.target)) {
        errors.push(`${ref.from}:${ref.line} -> dynamic module ${ref.target} is MISSING from Windows runtime entries/keep`);
      }
    }
  };

  for (const [relFile, text] of overlaySources) {
    const { targets, unrecognized } = scanOverlayFile(relFile, text);
    for (const u of unrecognized) errors.push(`Unrecognized dynamic import() in overlay: ${u}`);
    for (const ref of targets) checkRef(ref);
  }
  for (const [relFile, text] of runtimeSources) {
    for (const ref of scanShippedRuntimeFile(repoRoot, relFile, text)) checkRef(ref);
  }
  // No stale repo entries in planWindowsRuntime().
  for (const entry of plan.entries) {
    if (entry.startsWith("engine/pi/") || entry.includes("node_modules/")) continue;
    if (!existsSync(path.join(repoRoot, entry))) {
      errors.push(`Stale Windows entry does not exist in repo: ${entry}`);
    } else if (!stagedSet.has(entry)) {
      errors.push(`Windows entry is not staged by stage-rubato-bundle.mjs: ${entry}`);
    }
  }
  // Every RAW_STATIC_ASSETS file and stage-generated CLI bundle must be raw-kept, never esbuild-wrapped.
  for (const asset of RAW_STATIC_ASSETS) {
    if (!existsSync(path.join(repoRoot, asset))) errors.push(`RAW_STATIC_ASSETS entry missing from repo: ${asset}`);
    if (!plan.keep.has(asset)) errors.push(`RAW_STATIC_ASSETS entry missing from keep: ${asset}`);
    if (plan.entries.has(asset)) errors.push(`RAW_STATIC_ASSETS entry leaked into esbuild entries: ${asset}`);
  }
  for (const { bundled } of STAGED_NODE_CLI_BUNDLES) {
    if (!plan.keep.has(bundled) || plan.entries.has(bundled)) {
      errors.push(`Stage-generated CLI bundle must be loose-kept (not esbuild-wrapped): ${bundled}`);
    }
  }
  return { errors, checkedModules, checkedRawAssets };
}

let cachedRepoSnapshot;
function getRepoSnapshot() {
  if (cachedRepoSnapshot) return cachedRepoSnapshot;
  const stagedFiles = collectStagedWin32RepoFiles(REPO_ROOT);
  const plan = planWindowsRuntime(stagedFiles, {
    read: (rel) => readFileSync(path.join(REPO_ROOT, rel), "utf8"),
    requireWsWrapper: false,
  });
  cachedRepoSnapshot = { stagedFiles, plan };
  return cachedRepoSnapshot;
}

test("Windows runtime plan covers every dynamic import and static runtime asset across overlay and harness", () => {
  // Guard against stage-rubato-bundle.mjs drifting away from STAGED_REPO_* constants above.
  const stagerSrc = readFileSync(path.join(REPO_ROOT, "harness/t3-integration/packaging/stage-rubato-bundle.mjs"), "utf8");
  for (const rel of [...STAGED_REPO_DIRS, ...STAGED_REPO_FILES]) {
    assert.ok(stagerSrc.includes(`"${rel}"`), `STAGED_REPO entry missing from stage-rubato-bundle.mjs: ${rel}`);
  }
  for (const { bundled } of STAGED_NODE_CLI_BUNDLES) {
    assert.ok(stagerSrc.includes(`"${path.posix.basename(bundled)}"`), `NODE_CLI_BUNDLES entry missing from stage-rubato-bundle.mjs: ${bundled}`);
  }
  const { stagedFiles, plan } = getRepoSnapshot();
  const overlaySources = collectOverlaySourceFiles(REPO_ROOT).map((rel) => [
    rel,
    readFileSync(path.join(REPO_ROOT, rel), "utf8"),
  ]);
  const runtimeFiles = stagedFiles.filter(
    (f) =>
      CODE_EXT_RE.test(f) &&
      !f.includes("node_modules/") &&
      (RUNTIME_SCAN_ROOTS.some((root) => f.startsWith(`${root}/`)) || /^harness\/t3-integration\/[^/]+\.mjs$/.test(f)),
  );
  const runtimeSources = runtimeFiles
    .filter((rel) => existsSync(path.join(REPO_ROOT, rel)))
    .map((rel) => [rel, readFileSync(path.join(REPO_ROOT, rel), "utf8")]);

  const result = verifyWindowsRuntimeCoverage({
    repoRoot: REPO_ROOT,
    stagedFiles,
    plan,
    overlaySources,
    runtimeSources,
  });
  assert.deepEqual(result.errors, [], `Windows packaged runtime coverage gaps:\n${result.errors.join("\n")}`);
  // Sanity-check that the scanner actually inspected key production boundaries.
  assert.ok(result.checkedModules.has("harness/t3-integration/src/companion/apps.mjs"));
  assert.ok(result.checkedModules.has("harness/t3-integration/src/bridge.mjs"));
  assert.ok(result.checkedModules.has("harness/t3-integration/src/voice/runtime.mjs"));
  assert.ok(result.checkedModules.has("harness/scheduler/src/launchd.mjs"));
  assert.ok(result.checkedRawAssets.has("harness/t3-integration/src/companion/app-sdk.js"));
  assert.ok(result.checkedRawAssets.has("harness/t3-integration/src/companion/app-kit.css"));
  assert.ok(result.checkedModules.size >= 40, `Expected >=40 dynamic modules verified, got ${result.checkedModules.size}`);
});

test("Windows runtime coverage scanner fails on missing dynamic modules, corrupted static JS assets, and unrecognized dynamic imports", () => {
  const { stagedFiles, plan: basePlan } = getRepoSnapshot();
  const appsOverlay = [
    "harness/t3-integration/overlay/apps/server/src/RubatoCompanionApps.ts",
    readFileSync(path.join(REPO_ROOT, "harness/t3-integration/overlay/apps/server/src/RubatoCompanionApps.ts"), "utf8"),
  ];
  const appsRuntime = [
    "harness/t3-integration/src/companion/apps.mjs",
    readFileSync(path.join(REPO_ROOT, "harness/t3-integration/src/companion/apps.mjs"), "utf8"),
  ];

  // 1. Missing companion/apps.mjs (the v0.2.62 Windows crash) must fail loudly.
  const missingEntryPlan = { ...basePlan, entries: new Set(basePlan.entries) };
  missingEntryPlan.entries.delete("harness/t3-integration/src/companion/apps.mjs");
  const r1 = verifyWindowsRuntimeCoverage({
    repoRoot: REPO_ROOT,
    stagedFiles,
    plan: missingEntryPlan,
    overlaySources: [appsOverlay],
    runtimeSources: [],
  });
  assert.ok(
    r1.errors.some((e) => e.includes("RubatoCompanionApps.ts") && e.includes("harness/t3-integration/src/companion/apps.mjs")),
    `Expected missing apps.mjs error, got: ${r1.errors.join("; ")}`,
  );

  // 2. Missing app-sdk.js from keep (or erroneously wrapped in esbuild entries) must fail loudly.
  const missingSdkPlan = { ...basePlan, keep: new Set(basePlan.keep) };
  missingSdkPlan.keep.delete("harness/t3-integration/src/companion/app-sdk.js");
  const r2 = verifyWindowsRuntimeCoverage({
    repoRoot: REPO_ROOT,
    stagedFiles,
    plan: missingSdkPlan,
    overlaySources: [],
    runtimeSources: [appsRuntime],
  });
  assert.ok(
    r2.errors.some((e) => e.includes("app-sdk.js") && e.includes("MISSING")),
    `Expected missing app-sdk.js error, got: ${r2.errors.join("; ")}`,
  );

  const wrappedSdkPlan = { ...basePlan, entries: new Set(basePlan.entries) };
  wrappedSdkPlan.entries.add("harness/t3-integration/src/companion/app-sdk.js");
  const r3 = verifyWindowsRuntimeCoverage({
    repoRoot: REPO_ROOT,
    stagedFiles,
    plan: wrappedSdkPlan,
    overlaySources: [],
    runtimeSources: [appsRuntime],
  });
  assert.ok(
    r3.errors.some((e) => e.includes("app-sdk.js") && e.includes("must NOT be in esbuild entries")),
    `Expected wrapped app-sdk.js error, got: ${r3.errors.join("; ")}`,
  );

  // 3. Unrecognized dynamic import() pattern in overlay must fail loudly.
  const r4 = verifyWindowsRuntimeCoverage({
    repoRoot: REPO_ROOT,
    stagedFiles,
    plan: basePlan,
    overlaySources: [[
      "harness/t3-integration/overlay/apps/server/src/RubatoMystery.ts",
      "export async function load(p: string) { return import(/* @vite-ignore */ pathToFileURL(p).href); }\n",
    ]],
    runtimeSources: [],
  });
  assert.ok(
    r4.errors.some((e) => e.includes("Unrecognized dynamic import()") && e.includes("RubatoMystery.ts")),
    `Expected unrecognized dynamic import error, got: ${r4.errors.join("; ")}`,
  );

  // 4. Adding a second unrecognized dynamic import() to an overlay file that already has valid ones must also fail.
  const r5 = verifyWindowsRuntimeCoverage({
    repoRoot: REPO_ROOT,
    stagedFiles,
    plan: basePlan,
    overlaySources: [[
      appsOverlay[0],
      `${appsOverlay[1]}\nexport async function sneaky(x: string) { return import(/* @vite-ignore */ pathToFileURL(x).href); }\n`,
    ]],
    runtimeSources: [],
  });
  assert.ok(
    r5.errors.some((e) => e.includes("Unrecognized dynamic import()") && e.includes("RubatoCompanionApps.ts")),
    `Expected second unrecognized dynamic import error, got: ${r5.errors.join("; ")}`,
  );
});
