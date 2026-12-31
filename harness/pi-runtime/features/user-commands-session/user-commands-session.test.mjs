import assert from "node:assert/strict";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { InputLifecycle } from "../input-lifecycle/state.mjs";
import { MAX_SESSION_PAGE_SIZE } from "../session-catalog/catalog.mjs";
import { applyFeatureToggles, readDisabledFeatures } from "../rubato-components/feature-toggles.mjs";
import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { KeybindingsManager } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { filterHistory } from "./history-search/filter.mjs";
import { indexHistoryFromCatalog, iterateHistoryCatalogPages } from "./history-search/catalog-index.mjs";
import { collectSessionFiles, extractPatchedPaths } from "./files/index.mjs";
import { createUserCommandSessionFactories, USER_COMMAND_SESSION_FACTORY_NAMES } from "./index.mjs";
import { feature } from "./feature.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(featureDir, "../..");
const runtime = resolvePiRuntime({ root: sourceRoot });
const sdk = await import(pathToFileURL(runtime.sdkEntry));
const scratch = mkdtempSync(join(tmpdir(), "rubato-user-commands-session-"));
const previousEnv = {
  HOME: process.env.HOME,
  PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  PI_OFFLINE: process.env.PI_OFFLINE,
};
process.env.HOME = join(scratch, "home");
process.env.PI_OFFLINE = "1";
mkdirSync(process.env.HOME, { recursive: true });

after(() => {
  if (previousEnv.HOME === undefined) delete process.env.HOME;
  else process.env.HOME = previousEnv.HOME;
  if (previousEnv.PI_CODING_AGENT_DIR === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousEnv.PI_CODING_AGENT_DIR;
  if (previousEnv.PI_OFFLINE === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = previousEnv.PI_OFFLINE;
  rmSync(scratch, { recursive: true, force: true });
});

function fakeTheme() {
  return {
    fg: (_name, text) => text,
    bold: (text) => text,
    italic: (text) => text,
    underline: (text) => text,
    strikethrough: (text) => text,
  };
}

function commandNames(session) {
  return session.extensionRunner.getRegisteredCommands().map((command) => command.name).sort();
}

function sessionJsonl({ id, cwd, text, timestamp }) {
  return [
    JSON.stringify({ type: "session", version: 3, id, cwd, timestamp: new Date(timestamp).toISOString() }),
    JSON.stringify({
      type: "message",
      id: "entry-" + id,
      parentId: null,
      timestamp: new Date(timestamp).toISOString(),
      message: { role: "user", content: [{ type: "text", text }], timestamp },
    }),
  ].join("\n") + "\n";
}

function gitEnv() {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "Rubato test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Rubato test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
}

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv() });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

async function waitUntil(predicate, label, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(label);
}

async function startSession({ name, factories, sessionDir, cwd, onShow }) {
  const project = cwd ?? join(scratch, name + "-project");
  const agentDir = join(scratch, name + "-agent");
  mkdirSync(project, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const settingsManager = sdk.SettingsManager.create(project, agentDir);
  const keybindings = KeybindingsManager.create(agentDir);
  const notices = [];
  const rendered = [];
  let editorText = "";
  const tui = { requestRender() {}, terminal: { rows: 120, cols: 100 } };
  const theme = fakeTheme();
  const uiContext = {
    notify(message, type) { notices.push({ message, type }); },
    setEditorText(text) { editorText = text; },
    getEditorText() { return editorText; },
    async custom(factory, options) {
      const component = await factory(tui, theme, keybindings, (value) => { uiContext._done?.(value); });
      const text = typeof component?.render === "function" ? component.render(80).join("\n") : "";
      rendered.push({ options, text, component });
      const selected = new Promise((resolve) => { uiContext._done = resolve; });
      if (!onShow) return undefined;
      await onShow(component);
      return selected;
    },
  };
  const loader = new sdk.DefaultResourceLoader({
    cwd: project,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: factories,
  });
  await loader.reload();
  const created = await sdk.createAgentSession({
    cwd: project,
    agentDir,
    settingsManager,
    resourceLoader: loader,
    sessionManager: sessionDir ? sdk.SessionManager.create(project, sessionDir) : sdk.SessionManager.inMemory(project),
    noTools: "all",
  });
  const errors = [];
  await created.session.bindExtensions({
    mode: "tui",
    uiContext,
    onError: (error) => errors.push(error),
  });
  assert.deepEqual(created.extensionsResult.errors, []);
  assert.deepEqual(errors, []);
  return {
    ...created,
    project,
    agentDir,
    notices,
    rendered,
    get editorText() { return editorText; },
    tui,
    uiContext,
    async close() { created.session.dispose(); },
  };
}

test("feature manifest copies runtime files and names four toggleable factories", () => {
  assert.equal(feature.id, "user-commands-session");
  assert.equal(feature.patches.length, 0);
  assert.ok(feature.files.some((file) => file.path.endsWith("history-search/catalog-index.mjs")));
  assert.deepEqual([...USER_COMMAND_SESSION_FACTORY_NAMES], [
    "rubato-history-search", "rubato-help", "rubato-diff", "rubato-files",
  ]);
});

test("filterHistory keeps recency order for an empty query and fuzzy-matches text", () => {
  const entries = [
    { text: "alpha prompt", timestamp: 2 },
    { text: "beta needle", timestamp: 1 },
  ];
  assert.deepEqual(filterHistory(entries, " ").map((entry) => entry.text), ["alpha prompt", "beta needle"]);
  assert.deepEqual(filterHistory(entries, "needle").map((entry) => entry.text), ["beta needle"]);
});

test("extractPatchedPaths and collectSessionFiles follow the product file list", () => {
  const paths = extractPatchedPaths("*** Begin Patch\n*** Update File: src/a.ts\n*** Add File: src/b.ts\n*** End Patch\n");
  assert.deepEqual(paths, ["src/a.ts", "src/b.ts"]);
  const files = collectSessionFiles([
    { type: "message", message: { role: "assistant", timestamp: 1, content: [
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "src/a.ts" } },
    ] } },
    { type: "message", message: { role: "toolResult", toolCallId: "r1", timestamp: 2, content: [] } },
  ]);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, "src/a.ts");
  assert.equal(files[0].operations.has("read"), true);
});


test("stock AgentSession registers the four commands, renders them, and drops a disabled factory", async (t) => {
  const fixture = await startSession({ name: "all-commands", factories: createUserCommandSessionFactories() });
  t.after(() => fixture.close());
  assert.deepEqual(commandNames(fixture.session), ["diff", "files", "help", "history"]);

  await fixture.session.prompt("/help");
  const helpText = fixture.rendered.at(-1).text;
  assert.match(helpText, /Getting started/);
  assert.match(helpText, /Keybindings/);
  assert.match(helpText, /Type \/ for commands/);

  const agentDir = join(scratch, "disabled-agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "rubato-features.json"), JSON.stringify({ disabled: ["rubato-help", "rubato-missing"] }));
  const toggled = applyFeatureToggles(
    createUserCommandSessionFactories(),
    readDisabledFeatures({ agentDir, env: {} }),
  );
  assert.deepEqual(toggled.disabled, ["rubato-help"]);
  assert.deepEqual(toggled.unknown, ["rubato-missing"]);
  const disabled = await startSession({ name: "disabled-help", factories: toggled.extensionFactories });
  t.after(() => disabled.close());
  assert.equal(commandNames(disabled.session).includes("help"), false);
  assert.deepEqual(commandNames(disabled.session), ["diff", "files", "history"]);
});

test("/history restores the person's original app input, not expanded context or restart notices", async (t) => {
  const sessionDir = join(scratch, "history-original-sessions");
  mkdirSync(sessionDir);
  const manager = sdk.SessionManager.create(scratch, sessionDir);
  const lifecycle = new InputLifecycle();
  const original = "지난 회의 요약해 줘";
  const stored = (parts, options) => {
    const message = { role: "user", content: parts.map(text => ({ type: "text", text })), timestamp: Date.now() };
    const id = lifecycle.begin({ sessionId: manager.getSessionId(), source: "rpc", text: parts[0], ...options });
    lifecycle.bindMessage(id, message);
    manager.appendMessage(message);
    lifecycle.settle(id, "started");
  };
  manager.appendMessage({ role: "user", content: "legacy plain prompt", timestamp: Date.now() });
  stored(["direct terminal prompt"], {}); // null is also used for actual non-app input
  stored(["plain app prompt", "extra provider text"], { rubatoAppText: "plain app prompt", rubatoOrigin: "person" });
  stored([original + "\n\n<t3_context version=\"1\">첨부 문서 내용</t3_context>"], { rubatoAppText: original, rubatoOrigin: "person" });
  stored(["automatic app continuation"], { rubatoOrigin: "restart" });

  let offered;
  const fixture = await startSession({
    name: "history-original", factories: createUserCommandSessionFactories(), sessionDir,
    async onShow(overlay) {
      offered = overlay.getFilteredEntries().map(entry => entry.text).sort();
      overlay.searchInput.setValue(original);
      overlay.rebuild();
      overlay.handleInput("\r");
    },
  });
  t.after(() => fixture.close());
  await fixture.session.prompt("/history");
  assert.deepEqual({ restored: fixture.editorText, offered }, { restored: original,
    offered: ["legacy plain prompt", "direct terminal prompt", "plain app prompt", original].sort() });
});

for (const layout of ["encoded", "custom", "flat"]) {
  test("/history recalls prompts after archiving a conversation: " + layout, async (t) => {
    const { archiveSessionFile } = await import("../../../pi-server/src/session-archive.mjs");
    const name = "long-history-" + layout, agentDir = join(scratch, name + "-agent");
    const cwd = join(scratch, name + "-project");
    mkdirSync(cwd, { recursive: true });
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const dir = layout === "encoded" ? undefined
      : layout === "flat" ? join(agentDir, "sessions") : join(scratch, name + "-store");
    const manager = sdk.SessionManager.create(cwd, dir);
    const prompts = Array.from({ length: 13 }, (_, n) => "question from window " + n);
    for (const [n, text] of prompts.entries()) {
      manager.appendMessage({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
      if (n < prompts.length - 1) manager.appendCompaction("window " + n, undefined, 50_000);
    }
    const archived = archiveSessionFile(manager.getSessionFile());
    assert.equal(archived.archived, true);
    if (layout !== "flat") {
      // The picker must not start recursively scanning unrelated folders or unnumbered files.
      const unrelated = join(manager.getSessionDir(), "other-archive");
      mkdirSync(unrelated);
      const decoy = sessionJsonl({ id: "other", cwd, text: "not a stored prompt", timestamp: Date.now() });
      writeFileSync(join(unrelated, "0001.jsonl"), decoy);
      writeFileSync(join(manager.getSessionFile().slice(0, -6) + "-archive", "note.jsonl"), decoy);
    }
    let offered;
    const fixture = await startSession({
      name, cwd, factories: createUserCommandSessionFactories(), sessionDir: manager.getSessionDir(),
      async onShow(overlay) {
        offered = overlay.getFilteredEntries().map(entry => entry.text).sort();
        overlay.searchInput.setValue(prompts[0]);
        overlay.rebuild();
        overlay.handleInput(overlay.getFilteredEntries().length ? "\r" : "\x1b");
      },
    });
    t.after(() => fixture.close());
    await fixture.session.prompt("/history");
    assert.deepEqual(offered, [...prompts].sort(), layout);
    assert.equal(fixture.editorText, prompts[0], layout);
  });
}

test("/history pages the session catalog to Senpi recall and finds the oldest prompt", async (t) => {
  const sessionDir = join(scratch, "history-sessions");
  mkdirSync(sessionDir, { recursive: true });
  const newest = Date.now();
  const count = MAX_SESSION_PAGE_SIZE + 1;
  const oldestText = "oldest-prompt-should-render";
  for (let index = 0; index < count; index++) {
    const timestamp = newest - index * 1000;
    const id = "sess-" + String(index).padStart(3, "0");
    const path = join(sessionDir, id + ".jsonl");
    const text = index === count - 1 ? oldestText : "history-prompt-" + String(index).padStart(3, "0");
    writeFileSync(path, sessionJsonl({ id, cwd: "/tmp/history-project", text, timestamp }));
    utimesSync(path, timestamp / 1000, timestamp / 1000);
  }
  const started = performance.now();
  let firstPageMs;
  let indexed = [];
  // Observe the real asynchronous header reader on every page. Do not depend
  // on the machine's file-descriptor limit or exact timings.
  const open = fsPromises.open;
  let headers = 0, inFlight = 0, peak = 0;
  const spy = t.mock.method(fsPromises, "open", async function (path, ...args) {
    if (dirname(path) !== sessionDir) return open.call(this, path, ...args);
    headers++;
    peak = Math.max(peak, ++inFlight);
    try { return await open.call(this, path, ...args); }
    finally { inFlight--; }
  });
  syncBuiltinESMExports();
  try {
    for await (const batch of iterateHistoryCatalogPages({ root: sessionDir, includeSubdirectories: false })) {
      if (firstPageMs === undefined) firstPageMs = performance.now() - started;
      indexed = batch.entries;
    }
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(headers, count, "each session header is opened only once for the entire scan");
  assert.ok(peak > 0 && peak <= 32, "header opens cannot exhaust the process descriptor limit");
  const fullIndexMs = performance.now() - started;
  t.diagnostic("history N=" + count + " firstPage=" + firstPageMs.toFixed(1) + "ms fullIndex=" + fullIndexMs.toFixed(1) + "ms");
  const all = await indexHistoryFromCatalog({ root: sessionDir, includeSubdirectories: false });
  assert.equal(all.some((entry) => entry.text === oldestText), true);
  assert.equal(all.some((entry) => entry.text === "history-prompt-000"), true);
  assert.equal(indexed.some((entry) => entry.text === oldestText), true);

  process.env.PI_CODING_AGENT_DIR = join(scratch, "history-agent");
  mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
  const fixture = await startSession({
    name: "history",
    factories: createUserCommandSessionFactories(),
    sessionDir,
    async onShow(overlay) {
      assert.equal(overlay.getFilteredEntries().length, MAX_SESSION_PAGE_SIZE);
      overlay.handleInput("\x1b[B"); // select the second prompt while more pages load
      await waitUntil(() => overlay.getFilteredEntries().some((entry) => entry.text === oldestText), "next page loaded");
      overlay.handleInput("\r");
    },
  });
  t.after(() => fixture.close());
  await fixture.session.prompt("/history");
  assert.equal(fixture.editorText, "history-prompt-001", "loading another page must not change the selected prompt");
  const overlay = fixture.rendered.at(-1).component;
  assert.match(fixture.rendered.at(-1).text, /Search prompt history/);
  assert.match(fixture.rendered.at(-1).text, /history-prompt-000/);
  await waitUntil(() => overlay.getFilteredEntries().some((entry) => entry.text === oldestText), "oldest prompt indexed into overlay");
  overlay.searchInput.setValue(oldestText);
  overlay.rebuild();
  assert.match(overlay.render(80).join("\n"), /oldest-prompt-should-render/);
});
test("/diff and /files render lists and launch VS Code through a spawn mock", async (t) => {
  const cwd = join(scratch, "git-project");
  mkdirSync(cwd, { recursive: true });
  git(cwd, ["init", "-b", "main"]);
  git(cwd, ["config", "user.name", "Rubato test"]);
  git(cwd, ["config", "user.email", "test@example.invalid"]);
  writeFileSync(join(cwd, "tracked.txt"), "one\n");
  git(cwd, ["add", "tracked.txt"]);
  git(cwd, ["commit", "-m", "init"]);
  writeFileSync(join(cwd, "tracked.txt"), "two\n");
  writeFileSync(join(cwd, "fresh.txt"), "untracked\n");

  const launches = [];
  const exec = (command, args, options, pi) => {
    if (command === "code" || command === "cmd" || (command === "git" && args[0] === "difftool")) {
      launches.push({ command, args, cwd: options?.cwd });
      return Promise.resolve({ stdout: "", stderr: "", code: 0, killed: false });
    }
    return pi.exec(command, args, options);
  };
  const fixture = await startSession({
    name: "diff-files",
    cwd,
    factories: createUserCommandSessionFactories({ exec }),
  });
  t.after(() => fixture.close());

  await fixture.session.prompt("/diff");
  assert.match(fixture.rendered.at(-1).text, /Select file to diff/);
  assert.match(fixture.rendered.at(-1).text, /tracked.txt/);
  const diffList = fixture.rendered.at(-1).component;
  diffList.handleInput?.("\r");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(launches.length > 0, true);
  assert.equal(launches.every((launch) => launch.command !== "code" || launch.args.includes("-g")), true);
  assert.equal(launches.some((launch) => launch.command === "git" && launch.args[0] === "difftool"), true);

  fixture.session.sessionManager.appendMessage({
    role: "assistant",
    content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "tracked.txt" } }],
    timestamp: Date.now(),
  });
  fixture.session.sessionManager.appendMessage({
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "text", text: "ok" }],
    timestamp: Date.now() + 1,
  });
  await fixture.session.prompt("/files");
  assert.match(fixture.rendered.at(-1).text, /Select file to open/);
  assert.match(fixture.rendered.at(-1).text, /tracked.txt/);
  const filesList = fixture.rendered.at(-1).component;
  filesList.handleInput?.("\r");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(launches.some((launch) => launch.command === "code" && launch.args.includes("tracked.txt")), true);
});

test("closing /history stops background reads for the closed picker", async (t) => {
  const sessionDir = join(scratch, "cancel-history-sessions");
  mkdirSync(sessionDir);
  const newest = Date.now();
  const count = MAX_SESSION_PAGE_SIZE * 2 + 1;
  for (let i = 0; i < count; i++) {
    const timestamp = newest - i * 1000;
    const id = "session-" + i, path = join(sessionDir, id + ".jsonl");
    writeFileSync(path, sessionJsonl({ id, cwd: scratch, text: "question-" + i, timestamp }));
    utimesSync(path, timestamp / 1000, timestamp / 1000);
  }
  const release = Promise.withResolvers(), readingNextPage = Promise.withResolvers();
  let reads = 0, lateRenders = 0;
  const fixture = await startSession({
    name: "cancel-history", factories: createUserCommandSessionFactories(), sessionDir,
    async onShow(overlay) {
      await readingNextPage.promise;
      const setEntries = overlay.setEntries.bind(overlay);
      overlay.setEntries = (...args) => { lateRenders++; return setEntries(...args); };
      overlay.handleInput("\x1b");
    },
  });
  t.after(() => fixture.close());
  const read = fsPromises.readFile;
  let pending = [];
  const spy = t.mock.method(fsPromises, "readFile", async function (file, ...args) {
    if (typeof file !== "string" || dirname(file) !== sessionDir) return read.call(this, file, ...args);
    reads++;
    if (reads > MAX_SESSION_PAGE_SIZE) {
      readingNextPage.resolve();
      await release.promise;
    }
    const operation = read.call(this, file, ...args); pending.push(operation);
    return operation;
  });
  syncBuiltinESMExports();
  try {
    await fixture.session.prompt("/history");
    const readsAtClose = reads;
    release.resolve();
    // Drain filesystem work in batches until the loader stops scheduling new reads.
    for (let i = 0; i < count; i++) {
      await new Promise(setImmediate);
      const current = pending; pending = [];
      if (!current.length) break;
      await Promise.allSettled(current);
    }
    t.diagnostic("transcript reads at close=" + readsAtClose + " after close=" + reads + " late renders=" + lateRenders);
    assert.equal(reads, readsAtClose, "closing must not schedule more transcript reads");
    assert.equal(lateRenders, 0);
  } finally { release.resolve(); spy.mock.restore(); syncBuiltinESMExports(); }
});

test("/diff opens staged-only changes and keeps showing worktree edits when both exist", async (t) => {
  const cwd = join(scratch, "diff-index");
  mkdirSync(cwd);
  git(cwd, ["init", "-b", "main"]);
  // Use Git's real difftool selection. Only replace the graphical viewer.
  git(cwd, ["config", "difftool.vscode.cmd", 'cat "$LOCAL" "$REMOTE"']);
  const file = join(cwd, "tracked.txt");
  writeFileSync(file, "committed\n");
  git(cwd, ["add", "tracked.txt"]);
  git(cwd, ["commit", "-m", "baseline"]);
  writeFileSync(file, "staged\n");
  git(cwd, ["add", "tracked.txt"]);

  const views = [];
  const exec = async (command, args, options, pi) => {
    const result = await pi.exec(command, args, options);
    if (command === "git" && args[0] === "difftool") views.push(result);
    return result;
  };
  const fixture = await startSession({ name: "diff-index", cwd, factories: createUserCommandSessionFactories({ exec }) });
  t.after(() => fixture.close());
  async function openDiff() {
    const count = views.length;
    await fixture.session.prompt("/diff");
    const { text, component } = fixture.rendered.at(-1);
    assert.match(text, /tracked\.txt/);
    component.handleInput("\r");
    await waitUntil(() => views.length > count, "difftool did not finish");
    const { code, stdout, stderr } = views.at(-1);
    assert.equal(code, 0, stderr);
    return stdout.trimEnd().split(/\r?\n/);
  }
  assert.deepEqual(await openDiff(), ["committed", "staged"]);
  writeFileSync(file, "working\n");
  assert.deepEqual(await openDiff(), ["staged", "working"]);

  // A staged rename needs both paths to compare the original to its replacement.
  const renamed = "사용 안내 tracked.txt";
  git(cwd, ["mv", "tracked.txt", renamed]);
  writeFileSync(join(cwd, renamed), "committed\n");
  git(cwd, ["add", "--", renamed]);
  assert.deepEqual(await openDiff(), ["committed", "committed"]);
  git(cwd, ["commit", "-m", "rename"]);
  writeFileSync(join(cwd, renamed), "working after rename\n");
  assert.deepEqual(await openDiff(), ["committed", "working after rename"]);
});

test("/diff opened inside a project subdirectory resolves listed files against the repository", async (t) => {
  const root = join(scratch, "diff-subdir");
  const cwd = join(root, "app");
  mkdirSync(cwd, { recursive: true });
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "difftool.vscode.cmd", 'cat "$LOCAL" "$REMOTE"']);
  writeFileSync(join(cwd, "main.txt"), "previous\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "baseline"]);
  writeFileSync(join(cwd, "main.txt"), "current\n");

  let compared, opened;
  const exec = async (command, args, options, pi) => {
    if (command === "code" || command === "cmd") {
      const path = command === "code" ? args.at(-1) : /^code -g "(.*)"$/.exec(args.at(-1))?.[1];
      opened = resolve(options.cwd, path);
      return { code: 0, stdout: "", stderr: "" };
    }
    const result = await pi.exec(command, args, options);
    if (command === "git" && args[0] === "difftool") compared = result.stdout;
    return result;
  };
  const fixture = await startSession({ name: "diff-subdir", cwd, factories: createUserCommandSessionFactories({ exec }) });
  t.after(() => fixture.close());
  async function selectOnlyFile(expected) {
    await fixture.session.prompt("/diff");
    const { text, component } = fixture.rendered.at(-1);
    assert.ok(text.includes(expected), text);
    component.handleInput("\r");
  }
  await selectOnlyFile("app/main.txt");
  await waitUntil(() => compared !== undefined, "selected diff did not finish");
  git(root, ["restore", "app/main.txt"]);
  writeFileSync(join(cwd, "draft.txt"), "new file\n");
  await selectOnlyFile("app/draft.txt");
  await waitUntil(() => opened !== undefined, "selected new file did not open");
  assert.deepEqual([compared.trimEnd().split(/\r?\n/), realpathSync(opened)], [["previous", "current"], realpathSync(join(cwd, "draft.txt"))]);
});
