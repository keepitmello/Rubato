// Split one Windows ESM graph across the immutable packs and app. Never
// consume files from a checkout at runtime; every import stays in the slot.
import { createRequire } from "node:module";
import { realpathSync, readFileSync, writeFileSync, readdirSync, mkdirSync, copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

// Only run after Windows dependency collapse and validation of the original
// closure. Compile a disposable sibling; callers publish only after validation.
// Browser or static assets whose extension matches `code` (.js/.mjs) and must
// be copied verbatim instead of esbuild-bundled with Node runtime preambles.
export const RAW_STATIC_ASSETS = new Set([
  "harness/t3-integration/src/companion/app-sdk.js",
]);

/**
 * Single canonical classifier for Windows compiled runtime outputs.
 * Used both by `bundleWindowsRuntime()` and by fast static preflight coverage checks.
 */
export function planWindowsRuntime(files, { read, requireWsWrapper = true } = {}) {
  if (typeof read !== "function") throw TypeError("planWindowsRuntime requires a read(relPath) function");
  const code = /\.(?:mjs|cjs|js|ts)$/;
  const pi = "engine/pi/node_modules/@earendil-works/";
  const features = "engine/pi/rubato-features/";
  const host = "harness/pi-server/src/";
  const call = "harness/companion/call-agent/";
  const agent = call + "node_modules/@livekit/agents/dist/";
  const catalog = "node_modules/@earendil-works/pi-ai/";
  const group = (p) =>
    p.startsWith("engine/pi/node_modules/")
      ? "engine/pi/node_modules/"
      : p.includes("node_modules/")
        ? "node_modules/"
        : "";
  // Stable paths that escape the import graph: hosted loads, child processes,
  // SDK/extension aliases, provider factories and worker URLs.
  const entries = new Set();
  const add = (base, names) =>
    names
      .trim()
      .split(/\s+/)
      .forEach((f) => entries.add(base + f));
  const loader = read(host + "hosted-runtime.mjs");
  for (const [, kind, name] of loader.matchAll(/\bload\((?:(base|ai) \+ )?'([^']+)'\)/g))
    entries.add((kind ? pi + (kind === "ai" ? "pi-ai" : "pi-coding-agent") + "/dist/" : "engine/pi/") + name);
  if (!entries.has(pi + "pi-coding-agent/dist/main.js") || !entries.has(pi + "pi-ai/dist/index.js")) {
    throw Error("Unrecognized hosted Pi entrypoint layout");
  }
  add(
    pi + "pi-coding-agent/dist/",
    `
      cli.js rpc-entry.js modes/interactive/external-editor.js core/extensions/pi-ai-extension-view.js
      rubato-features/context-notes/src/extensions/context-notes.mjs
    `,
  );
  add(
    pi,
    `
      pi-ai/dist/oauth.js pi-ai/dist/models.js pi-ai/dist/providers/all.js
      pi-ai/dist/rubato-features/provider-execution/extension.mjs pi-agent-core/dist/index.js
      pi-tui/dist/index.js pi-coding-agent/dist/index.js
    `,
  );
  add(
    features,
    `
      rubato-components/bootstrap.mjs child-runtime/child-rpc-entry.mjs
      child-runtime/provider-extension.mjs child-runtime/guard-extension.mjs
      child-runtime/role-prompt-extension.mjs service-tier/extension.mjs tool-guards/index.mjs
      prompt-rules/role-prompt.mjs prompt-rules/elapsed-time.mjs prompt-rules/handoff-return.mjs
      prompt-rules/broken-env.mjs
    `,
  );
  add(
    pi + "pi-ai/dist/",
    `
      rubato-features/providers/auth-pool/runtime-pool.mjs compat.js api/anthropic-messages.lazy.js
      providers/openai-codex.js providers/cursor.js providers/xai.js providers/anthropic.js
      providers/opencode.js providers/google-vertex.js
    `,
  );
  add(pi + "pi-coding-agent/dist/", "core/auth-storage.js core/model-runtime.js utils/open-browser.js rubato-features/session-catalog/catalog.mjs");
  add("engine/pi/node_modules/typebox/build/", "index.mjs compile/index.mjs value/index.mjs");
  add(call + "node_modules/@livekit/", "agents/dist/index.js rtc-node/dist/index.js");
  add("harness/", "pi-runtime/features/companion-home/call.mjs t3-integration/src/voice/live.mjs");
  add(agent, "ipc/job_proc_lazy_main.js ipc/inference_proc_lazy_main.js inference/eot/runner.js");
  add(
    "harness/",
    `
      rubato-pi/bin/rubato-pi.mjs rubato-pi/src/runtime-paths.mjs rubato-pi/src/system-prompt.mjs
      rubato-pi/src/role-contract.mjs rubato-pi/src/launch.mjs rubato-pi/src/anthropic-setup-token.mjs
      rubato-pi/src/claude-code-identity.mjs rubato-pi/src/extensions/remote-surface.mjs
      rubato-pi/src/rubato-stream.mjs rubato-pi/src/transforms/misc-claude-code-version.mjs
      rubato-pi/src/engine-paths.mjs rubato-pi/src/select-node.mjs rubato-pi/scripts/sync-speed-data.mjs
      msearch/src/authority.mjs msearch/msearch.mjs pi-runtime/pi-version.mjs
      pi-runtime/features/child-runtime/stock-rpc-runtime.mjs
      pi-runtime/features/session-title/session-title.mjs scheduler/src/service.mjs scheduler/src/cli.mjs
      scheduler/src/launchd.mjs
    `,
  );
  add(
    "packages/",
    `
      rubato-config-core/src/index.ts model-core/src/index.ts schedule-core/src/index.mjs
      rubato-runtime/src/dream/child-env.ts
      rubato-config-core/src/schema/reasoning-vocabulary.ts
      model-core/src/product-model-catalog.mjs model-core/src/agy-acp-run.mjs
      model-core/src/agy-accounts.mjs model-core/src/dream-defaults.mjs
    `,
  );
  const loose =
    /^(?:engine\/plugin\/|engine\/pi\/rubato-features\/rubato-components\/(?!bootstrap\.mjs)|harness\/(?:skills|prompts)\/)|\.bundled\.mjs$|\/node_modules\/(?:jiti|@silvia-odwyer\/photon-node|@cursor\/sdk(?:-[^/]+)?|@statsig\/(?:js-client|client-core)|zod)\/|^node_modules\/(?:jiti|qrcode-terminal|@silvia-odwyer\/photon-node|@cursor\/sdk(?:-[^/]+)?|@statsig\/(?:js-client|client-core)|zod)\//;
  for (const f of files) {
    if (!code.test(f) || loose.test(f) || RAW_STATIC_ASSETS.has(f) || f.endsWith(".d.ts")) continue;
    if (f.includes("node_modules/")) {
      if (
        /\/pi-(?:codemode\/dist\/runtime\/worker|coding-agent\/dist\/utils\/image-resize-worker)\.js$|\/openai\/resources\/evals\/evals\.mjs$/.test(
          f,
        )
      )
        entries.add(f);
      continue;
    }
    if (f.startsWith("harness/pi-runtime/")) continue;
    if (
      /^harness\/(?:scripts\/(?:[^/]+|control\/(?:connections-qr|index|workflow-mcp))|pi-server\/src\/[^/]+|companion\/(?:[^/]+|[^/]+\/[^/]+)|t3-integration\/(?:[^/]+|src\/(?:[^/]+|[^/]+\/service|stats\/scan-worker)|overlay\/.*))\.mjs$/.test(
        f,
      ) ||
      /(?:worker|cua-worker-run|worker-child|worker-host)\.(?:mjs|ts)$/.test(f)
    )
      entries.add(f);
  }
  // Development-only compiler: its imports are never shipped in an installed stage.
  entries.delete("harness/scripts/build-active-engine.mjs");
  entries.delete(features + "rubato-components/candidate-main.mjs");
  add(pi + "pi-coding-agent/dist/", "core/extensions/runner.js rubato-features/context-notes/extension.mjs");
  add(features, "media-tools/src/webfetch/content.js session-link/host-sdk.mjs");
  add("engine/pi/node_modules/", "jsdom/lib/jsdom/living/xhr/xhr-sync-worker.js");
  if (requireWsWrapper) {
    entries.add(resolveWsWrapper(files, call));
  } else if (files.includes(call + "node_modules/ws/wrapper.mjs") || files.includes("node_modules/ws/wrapper.mjs")) {
    entries.add(resolveWsWrapper(files, call));
  }
  add(
    "harness/",
    `
      rubato-pi/src/boot-chrome.mjs rubato-pi/src/extensions/statusline.mjs
      rubato-pi/src/extensions/provider-overlay.mjs companion/messenger/scripts/create-bot.mjs
      t3-integration/src/memory/dream-manual.mjs pi-runtime/features/parity-gaps/slim.mjs
    `,
  );
  add(pi + "pi-ai/dist/", "rubato-features/providers/src/anthropic-setup-token.mjs");
  add(features + "codemode/src/kernels/js/", "worker-entry.js inline-worker-entry.js");
  for (const dir of [features, "harness/pi-runtime/features/"])
    add(
      dir + "media-tools/src/research/",
      "cua-worker-run.mjs deep-research-run.mjs ego-browser-run.mjs gemini-task-run.mjs",
    );
  add(
    "harness/pi-server/node_modules/@earendil-works/pi-coding-agent/dist/",
    "cli.js core/extensions/pi-ai-extension-view.js",
  );
  add("harness/rubato-pi/src/", "transforms/cursor-exec-journal.mjs");
  add(
    features,
    `
      media-tools/src/read-media/index.mjs remote-surface/stock-ui-host.mjs
      terminal/src/background-wakes.mjs tool-execution/runtime.mjs tui-input/busy-enter.mjs
      tui-input/images.mjs
    `,
  );
  // Desktop and T3 load these modules by joining paths outside the graph.
  add("harness/pi-runtime/features/media-tools/src/research/", "desktop-process.mjs cua-health.mjs");
  add("harness/t3-integration/src/voice/", "runtime.mjs");
  add("harness/t3-integration/src/companion/", "apps.mjs");
  add(features, "remote-surface/protocol.mjs session-link/model-guide-runtime.mjs session-link/agent-allocation.mjs");
  for (const asset of RAW_STATIC_ASSETS) {
    if (entries.has(asset)) throw Error(`Raw static asset cannot also be an esbuild entry: ${asset}`);
  }
  // Pino transport workers are CJS programs loaded by filename, not by
  // static imports from the LiveKit agent.
  const cjs = files.filter(
    (p) => p.startsWith(call + "node_modules/") && /(?:pino|thread-stream)\/lib\/worker(?:-pipeline)?\.js$/.test(p),
  );
  const keep = new Set(
    files
      .filter((f) => !f.startsWith(catalog))
      .filter(
        (f) =>
          loose.test(f) ||
          RAW_STATIC_ASSETS.has(f) ||
          /\/@livekit\/(?:blingfire|local-inference)\/index.js$/.test(f) ||
          f.includes("jsonc-parser/lib/umd/") ||
          (!group(f) && !code.test(f) && !/(?:^|\/)(?:THIRD_PARTY_NOTICES\.md|README\.md|\.gitignore)$/.test(f)) ||
          /\.(?:node|dll|exe|wasm|ogg|css|html|png|jpg|gif|proto|tmpl)$/.test(f) ||
          (/\.json$/.test(f) &&
            ((!f.endsWith("package.json") &&
              /node_modules\/(?:@earendil-works|mdn-data|css-tree|jsdom|sharp|@img)\//.test(f)) ||
              /node_modules\/(?:@code-yeongyu|@earendil-works|@livekit|@img|typebox|jsonc-parser|ws|quickjs-wasi|css-tree|sharp|undici|jsdom|pino|thread-stream)\//.test(
                f,
              ))),
      ),
  );
  return { entries, keep, cjs, loose, catalog, group, code, call, staticAssets: RAW_STATIC_ASSETS };
}

export async function bundleWindowsRuntime(source, out) {
  const esbuild = createRequire(import.meta.url)("../../pi-server/node_modules/esbuild");
  const root = realpathSync(source);
  if (JSON.parse(readFileSync(path.join(root, "bundle.json"))).platform !== "win32") throw Error("Not a Windows stage");
  const posix = (p) => p.split(path.sep).join("/");
  const rel = (p) => posix(path.relative(root, p));
  const files = inventory(root);
  const read = (p) => readFileSync(path.join(root, p), "utf8");
  const { entries, keep, cjs, loose, catalog, group, code, call } = planWindowsRuntime(files, { read });
  const markers = new Map();
  // esbuild's CJS shim itself lives in a shared chunk. Preserve the URL
  // of each original source (including native require anchors), not the URL
  // of that shared helper. define uses the JS parser, not text substitution.
  const options = {
    absWorkingDir: root,
    entryPoints: [...entries].sort(),
    bundle: true,
    splitting: true,
    platform: "node",
    format: "esm",
    outbase: ".",
    outdir: ".out",
    target: "node24",
    outExtension: { ".js": ".mjs" },
    chunkNames: "chunks/[name]-[hash]",
    metafile: true,
    write: false,
    logLevel: "silent",
    define: { "process.versions.bun": "undefined" },
    external: [
      "@modelcontextprotocol/client",
      "*.node",
      "@livekit/rtc-ffi-bindings-win32-x64-msvc",
      "jiti",
      "@silvia-odwyer/photon-node",
      "@cursor/sdk",
      "@cursor/sdk/*",
    ],
    plugins: [
      {
        name: "windows",
        setup(b) {
          b.onResolve({ filter: /^jsonc-parser$/ }, (a) => ({
            path: path.join(root, "node_modules/jsonc-parser/lib/esm/main.js"),
          }));
          b.onResolve({ filter: /^\.\.\/engine-paths\.mjs$/ }, (a) =>
            posix(a.importer).endsWith("/context-notes.mjs") ? { path: "engine", namespace: "context" } : null,
          );
          b.onLoad({ filter: /.*/, namespace: "context" }, () => ({
            contents: `export const senpiPackageJson = import.meta.url;`,
          }));
          b.onResolve({ filter: /^\.\.\/\.\.\/\.\.\/companion\/inbox\.mjs$/ }, () => ({
            path: path.join(root, "harness/companion/inbox.mjs"),
          }));
          b.onLoad({ filter: /\.[cm]?[jt]s$/ }, async ({ path: file }) => {
            const p = rel(file);
            let s = read(p);
            if (p === call + "node_modules/@livekit/rtc-node/dist/index.js") {
              const folder = path.posix.dirname(p);
              const names = ["index.cjs", "data_streams/stream_reader.cjs", "data_streams/stream_writer.cjs"].flatMap(
                (x) => [...read(folder + "/" + x).matchAll(/^  (\w+): \(\) =>/gm)].map((m) => m[1]),
              );
              if (!names.includes("AudioFrame")) throw Error("Unknown LiveKit RTC exports");
              return { contents: `export { ${names.join(",")} } from './index.cjs';` };
            }
            if (p.endsWith("/XMLHttpRequest-impl.js"))
              s = s.replace(
                'require.resolve("./xhr-sync-worker.js")',
                '__rbPath(new URL("./xhr-sync-worker.js", import.meta.url))',
              );
            if (p.includes("/@livekit/rtc-ffi-bindings/native.js"))
              s = s.replaceAll(
                "require('@livekit/rtc-ffi-bindings-win32-x64-msvc",
                "__rbRequire(import.meta.url)('@livekit/rtc-ffi-bindings-win32-x64-msvc",
              );
            if (p.includes("/@livekit/av/"))
              s = s.replaceAll("require.resolve(", "__rbRequire(import.meta.url).resolve(");
            if (!/import\.meta\.(?:url|dirname|filename)|__dirname|__filename/.test(s)) return;
            const define = {};
            for (const k of [
              "import.meta.url",
              "import.meta.dirname",
              "import.meta.filename",
              "__dirname",
              "__filename",
            ])
              if (s.includes(k)) {
                const tag = `__rbref_${createHash("sha256")
                  .update(p + k)
                  .digest("hex")
                  .slice(0, 16)}`;
                markers.set(tag, [p, k]);
                define[k] = tag;
              }
            const x = await esbuild.transform(s, { define, loader: p.endsWith(".ts") ? "ts" : "js", target: "node24" });
            return { contents: x.code, loader: "js" };
          });
        },
      },
    ],
  };
  const result = await esbuild.build(options);
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.startsWith("../") || path.isAbsolute(input))
      throw Error(`Windows build imported outside the stage: ${input}`);
  }
  if (result.warnings.length)
    throw Error((await esbuild.formatMessages(result.warnings, { kind: "warning" })).join("\n"));
  // No build-machine paths or transitive content hashes in vendor imports.
  // The external manifest, not the chunk name, authenticates its actual bytes.
  // A chunk that contains any mutable code always belongs to the app pack.
  const generated = new Map();
  const names = new Map();
  const used = new Set();
  for (const [key, v] of Object.entries(result.metafile.outputs)) {
    const groups = new Set(Object.keys(v.inputs).map(group));
    const dir = groups.has("")
      ? Object.keys(v.inputs).some((p) => p.startsWith("engine/pi/"))
        ? "engine/pi/"
        : ""
      : groups.has("engine/pi/node_modules/")
        ? "engine/pi/node_modules/"
        : "node_modules/";
    const id = createHash("sha256")
      .update(JSON.stringify([v.entryPoint, Object.keys(v.inputs).sort()]))
      .digest("hex")
      .slice(0, 16);
    const name =
      v.entryPoint && entries.has(v.entryPoint)
        ? v.entryPoint
        : (!groups.size && v.entryPoint ? group(v.entryPoint) : dir) + "rubato-chunks/" + id + ".mjs";
    if (used.has(name)) throw Error(`Duplicate Windows output ${name}`);
    used.add(name);
    names.set(key, name);
  }
  for (const o of result.outputFiles) {
    const key = rel(o.path);
    const name = names.get(key);
    const v = result.metafile.outputs[key];
    if (!v) throw Error(`Missing esbuild output metadata: ${key}`);
    let text = o.text;
    const spec = (target) => {
      const p = path.posix.relative(path.posix.dirname(name), target);
      return p.startsWith(".") ? p : "./" + p;
    };
    for (const dep of v.imports)
      if (!dep.external) {
        const before = path.posix.relative(path.posix.dirname(key), dep.path);
        const from = before.startsWith(".") ? before : "./" + before;
        text = text.replaceAll(JSON.stringify(from), JSON.stringify(spec(names.get(dep.path))));
      }
    text = text.replace(/\b__rbref_[0-9a-f]+\b/g, (t) => {
      const [p, k] = markers.get(t);
      const url = `new URL(${JSON.stringify(spec(p))},import.meta.url)`;
      return k === "import.meta.url"
        ? `(${url}.href)`
        : k.endsWith("dirname")
          ? `__rbDir(__rbPath(${url}))`
          : `__rbPath(${url})`;
    });
    const pre = `import { createRequire as __rbRequire } from 'node:module'; import { fileURLToPath as __rbPath } from 'node:url'; import { dirname as __rbDir } from 'node:path'; const require=__rbRequire(import.meta.url);\n`;
    text = text.replace(/^(#![^\n]*\n)?/, (m) => m + pre);
    if (name.endsWith("xhr-sync-worker.js")) {
      generated.set(name.slice(0, -2) + "mjs", text);
      text = 'void import("./xhr-sync-worker.mjs");';
    }
    generated.set(name, text);
  }
  // The root and pi-server stock CLI have identical pinned sources.
  // Browser runners probe either location. Do not alias the patched engine.
  const cli = "node_modules/@earendil-works/pi-coding-agent/dist/cli.js";
  if (
    ["cli.js", "main.js", "../package.json"].some((file) => {
      const p = path.posix.join(path.posix.dirname(cli), file);
      return read(p) !== read("harness/pi-server/" + p);
    })
  )
    throw Error("Stock Pi CLI changed");
  generated.set(cli, `import "../../../../harness/pi-server/${cli}";\n`);
  const workers = await esbuild.build({
    absWorkingDir: root,
    entryPoints: cjs,
    platform: "node",
    bundle: true,
    format: "cjs",
    target: "node24",
    outbase: ".",
    outdir: ".out",
    write: false,
    logLevel: "silent",
  });
  for (const file of workers.outputFiles)
    generated.set(posix(path.relative(path.join(root, ".out"), file.path)), file.text);
  const notices = new Map();
  for (const f of files) {
    if (
      (group(f) || f.startsWith("harness/pi-runtime/features/") || f.startsWith("engine/pi/rubato-features/")) &&
      !loose.test(f) &&
      /(?:^|\/)[^/]*(?:license|notices?|copying|copyright)[^/]*$/i.test(f) &&
      !code.test(f)
    ) {
      const key = group(f) + "RUBATO-NOTICES.txt";
      if (!notices.has(key)) notices.set(key, []);
      notices.get(key).push(f + "\n" + read(f));
    }
  }
  for (const [k, blocks] of notices) generated.set(k, blocks.join("\n\n"));
  // Only the stock CLI shim and image/codemode workers use this root copy.
  // The graph must not accidentally start depending on a discarded catalog.
  if (Object.keys(result.metafile.inputs).some((key) => key.startsWith(catalog)))
    throw Error("Unexpected dependency on root Pi catalog");
  for (const f of keep) {
    mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
    copyFileSync(path.join(root, f), path.join(out, f));
  }
  for (const [f, s] of generated) {
    mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
    writeFileSync(path.join(out, f), s);
  }
  sealWindowsRuntime(out);
  return { entries: entries.size, chunks: generated.size, files: inventory(out).length };
}

export function resolveWsWrapper(files, call = "harness/companion/call-agent/") {
  const match = [call + "node_modules/ws/wrapper.mjs", "node_modules/ws/wrapper.mjs"].find((f) => files.includes(f));
  if (!match) throw Error("Missing ws/wrapper.mjs in staged Windows runtime");
  return match;
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const inventory = (root) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => path.relative(root, path.join(f.parentPath, f.name)).split(path.sep).join("/"))
    .sort();
export function sealWindowsRuntime(root) {
  const read = (p) => readFileSync(path.join(root, p));
  const json = (p) => JSON.parse(read(p));
  const write = (p, data) => writeFileSync(path.join(root, p), JSON.stringify(data, null, 2) + "\n");
  const pi = "engine/pi/";
  const base = pi + "rubato-features/rubato-components/";
  const buildPath = base + "rubato-build.json";
  const build = json(buildPath);
  for (const file of build.assets.filter((f) => f.path === "bootstrap.mjs")) file.sha256 = sha(read(base + file.path));
  write(buildPath, build);
  const receiptPath = pi + "rubato-pi-stage.json";
  const installPath = pi + "rubato-install.json";
  const install = json(installPath);
  // Normalize the one back-reference to break the stage ↔ install hash cycle.
  // Both verifiers also check the actual back-reference against the receipt.
  install.hashes.stageReceipt = "";
  const receipt = json(receiptPath);
  receipt.deployed = {
    schema: 2,
    files: inventory(root)
      .filter((p) => p !== receiptPath)
      .map((p) => ({ path: p, sha256: sha(p === installPath ? JSON.stringify(install) : read(p)) })),
  };
  write(receiptPath, receipt);
  install.hashes.stageReceipt = sha(read(receiptPath));
  write(installPath, install);
}
