import assert from "node:assert/strict";
import { PI_VERSION } from "../../pi-version.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { files, patches } from "./patches.mjs";
import { listSessionCatalogPage } from "./catalog.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const runtimeRoot = resolve(featureDir, "../..");
const pristinePackage =
  process.env.PI_SESSION_CATALOG_TEST_PACKAGE ??
  resolvePiRuntime({ root: runtimeRoot }).codingAgentDir;
const scratchRoot = mkdtempSync(join(tmpdir(), "rubato-pi-session-catalog-"));
const patchedPackage = join(scratchRoot, "pi-coding-agent");

after(() => rmSync(scratchRoot, { recursive: true, force: true }));

function sha256(source) {
  return createHash("sha256").update(source).digest("hex");
}

function withoutNodeOptions(env) {
  const copy = { ...env };
  delete copy.NODE_OPTIONS;
  delete copy.NODE_COMPILE_CACHE;
  return copy;
}

function preparePatchedPackage() {
  mkdirSync(patchedPackage, { recursive: true });
  cpSync(join(pristinePackage, "dist"), join(patchedPackage, "dist"), { recursive: true });
  copyFileSync(join(pristinePackage, "package.json"), join(patchedPackage, "package.json"));
  symlinkSync(join(pristinePackage, "node_modules"), join(patchedPackage, "node_modules"), "dir");
  // npm hoists most of pi's dependencies (cross-spawn, ...) next to the package, not under
  // it; link that level too so the scratch copy resolves them the way the install does.
  const hoisted = resolve(pristinePackage, "../..");
  if (basename(hoisted) === "node_modules") symlinkSync(hoisted, join(scratchRoot, "node_modules"), "dir");
  for (const file of files) {
    const target = join(patchedPackage, file.path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file.sourcePath, target);
  }
  for (const spec of patches) {
    const target = join(patchedPackage, spec.path);
    const pristine = readFileSync(target, "utf8");
    assert.equal(sha256(pristine), spec.preimageSha256, `${spec.path} pristine hash`);
    writeFileSync(target, spec.apply(pristine));
  }
}

function userMessage(text, timestamp = Date.now()) {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp,
  };
}

function sessionJsonl({ id, cwd, text, timestamp }) {
  return [
    JSON.stringify({
      type: "session",
      version: 3,
      id,
      cwd,
      timestamp: new Date(timestamp).toISOString(),
    }),
    JSON.stringify({
      type: "message",
      id: `entry-${id}`,
      parentId: null,
      timestamp: new Date(timestamp).toISOString(),
      message: userMessage(text, timestamp),
    }),
  ].join("\n") + "\n";
}

preparePatchedPackage();

test("actual SDK restores a durable empty conversation's selected model and effort without a turn", async () => {
  const sdk = await import(pathToFileURL(join(patchedPackage, "dist/index.js")).href);
  const cwd = join(scratchRoot, "empty-body"), agentDir = join(cwd, "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", apiKey: "unused-offline-key", baseUrl: "http://127.0.0.1:9/v1",
    models: ["global-default", "selected-body"].map(id => ({
      id, name: id, reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 256,
    })),
  } } }));
  const sessionFile = join(cwd, "empty.jsonl");
  writeFileSync(sessionFile, JSON.stringify({
    type: "session", version: 3, id: "empty-body", cwd, timestamp: new Date().toISOString(),
  }) + "\n");
  const manager = sdk.SessionManager.open(sessionFile);
  manager.appendModelChange("fixture", "selected-body");
  manager.appendThinkingLevelChange("high");
  const settingsManager = sdk.SettingsManager.inMemory({
    defaultProvider: "fixture", defaultModel: "global-default", defaultThinkingLevel: "low",
  });
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await resourceLoader.reload();
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader,
    sessionManager: sdk.SessionManager.open(sessionFile), tools: [] });
  try {
    assert.equal(session.model.id, "selected-body");
    assert.equal(session.thinkingLevel, "high");
    assert.equal(session.sessionManager.buildSessionContext().messages.length, 0);
    assert.equal(settingsManager.getDefaultModel(), "global-default");
    assert.equal(settingsManager.getDefaultThinkingLevel(), "low");
  } finally { session.dispose(); }
});

test("manifest is stock-version locked, additive, drift-strict, and valid JavaScript", () => {
  assert.equal(patches.length, 3);
  assert.deepEqual(files.map((file) => file.path), [
    "dist/rubato-features/session-catalog/catalog.mjs",
  ]);
  assert.equal(new Set(patches.map((spec) => spec.id)).size, patches.length);

  for (const spec of patches) {
    assert.equal(spec.packageName, "@earendil-works/pi-coding-agent");
    assert.equal(spec.version, PI_VERSION);
    const pristine = readFileSync(join(pristinePackage, spec.path), "utf8");
    const output = readFileSync(join(patchedPackage, spec.path), "utf8");
    assert.equal(sha256(pristine), spec.preimageSha256);
    assert.notEqual(output, pristine);
    assert.throws(() => spec.apply(output), /expected anchor is missing/);
  }

  for (const path of ["dist/core/session-manager.js", ...files.map((file) => file.path)]) {
    const syntax = spawnSync(process.execPath, ["--check", join(patchedPackage, path)], {
      encoding: "utf8",
      env: withoutNodeOptions(process.env),
    });
    assert.equal(syntax.status, 0, syntax.stderr);
  }
});

test("actual SessionManager persists the first user turn and survives restart and fork", async () => {
  const moduleUrl = pathToFileURL(join(patchedPackage, "dist/index.js")).href;
  const { SessionManager } = await import(moduleUrl);
  const cwd = join(scratchRoot, "first-user-cwd");
  const sessionDir = join(scratchRoot, "first-user-sessions");
  const forkCwd = join(scratchRoot, "fork-cwd");
  const forkDir = join(scratchRoot, "fork-sessions");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  mkdirSync(forkCwd, { recursive: true });
  mkdirSync(forkDir, { recursive: true });

  const manager = SessionManager.create(cwd, sessionDir, { id: "first-user" });
  const sessionFile = manager.getSessionFile();
  assert.equal(existsSync(sessionFile), false, "an untouched session stays ephemeral");
  manager.appendModelChange("offline", "fake-model");
  assert.equal(existsSync(sessionFile), false, "metadata alone does not create a session file");
  const userEntryId = manager.appendMessage(userMessage("persist before provider"));
  assert.equal(existsSync(sessionFile), true, "the first user append flushes the file");

  const lines = readFileSync(sessionFile, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(lines[0].type, "session");
  assert.equal(lines.at(-1).id, userEntryId);
  assert.equal(lines.at(-1).message.content[0].text, "persist before provider");

  const restartScript = `
const { SessionManager } = await import(process.argv[1]);
const session = SessionManager.open(process.argv[2]);
const messages = session.getEntries().filter((entry) => entry.type === "message");
process.stdout.write(JSON.stringify({
  id: session.getSessionId(),
  cwd: session.getCwd(),
  texts: messages.map((entry) => entry.message.content[0].text),
}));
`;
  const restarted = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", restartScript, moduleUrl, sessionFile],
    { encoding: "utf8", env: withoutNodeOptions(process.env) },
  );
  assert.equal(restarted.status, 0, restarted.stderr);
  assert.deepEqual(JSON.parse(restarted.stdout), {
    id: "first-user",
    cwd,
    texts: ["persist before provider"],
  });

  const forked = SessionManager.forkFrom(sessionFile, forkCwd, forkDir, { id: "forked-first-user" });
  assert.equal(existsSync(forked.getSessionFile()), true);
  assert.equal(forked.getHeader().parentSession, sessionFile);
  assert.deepEqual(
    forked.getEntries()
      .filter((entry) => entry.type === "message")
      .map((entry) => entry.message.content[0].text),
    ["persist before provider"],
  );
});

// A full disk once failed two appends; the engine kept them in memory, the next message
// pointed at a parent the file never got, and after a restart the session refused to open.
test("a failed transcript append is not kept in memory, so the next entry hangs from a persisted parent", async () => {
  const { SessionManager } = await import(pathToFileURL(join(patchedPackage, "dist/index.js")).href);
  const cwd = join(scratchRoot, "failed-append-cwd");
  const sessionDir = join(scratchRoot, "failed-append-sessions");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });

  const manager = SessionManager.create(cwd, sessionDir, { id: "failed-append" });
  const firstId = manager.appendMessage(userMessage("written"));
  const sessionFile = manager.getSessionFile();

  chmodSync(sessionFile, 0o444);
  try {
    assert.throws(() => manager.appendMessage(userMessage("lost with the disk full")), { code: "EACCES" });
  } finally {
    chmodSync(sessionFile, 0o600);
  }
  assert.equal(manager.getLeafId(), firstId, "the leaf stays on the last entry the file has");

  const nextId = manager.appendMessage(userMessage("after space came back"));
  const next = manager.getEntries().find((entry) => entry.id === nextId);
  assert.equal(next.parentId, firstId);

  const reopened = SessionManager.open(sessionFile);
  assert.deepEqual(reopened.getEntries(), manager.getEntries(), "memory and file hold the same history");
  assert.deepEqual(
    reopened.getBranch().filter((entry) => entry.type === "message").map((entry) => entry.message.content[0].text),
    ["written", "after space came back"],
  );
});

// A write the file size limit (or a full disk) cuts short must leave the file as it was.
// Runs in a child under `ulimit -f` so the kernel, not a mock, stops the write.
function underFileSizeLimit(blocks, script, sessionDir) {
  const moduleUrl = pathToFileURL(join(patchedPackage, "dist/index.js")).href;
  const child = spawnSync(
    "/bin/bash",
    ["-c", `ulimit -f ${blocks}; exec "$0" --input-type=module --eval "$1" "$2" "$3"`,
      process.execPath, script, moduleUrl, sessionDir],
    { encoding: "utf8", env: withoutNodeOptions(process.env) },
  );
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

const fileSizeLimitHelpers = `
const { SessionManager } = await import(process.argv[1]);
const { statSync, existsSync } = await import("node:fs");
const sessionDir = process.argv[2];
const user = (text) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const texts = (manager) => manager.getBranch().filter((e) => e.type === "message").map((e) => e.message.content[0].text);
const codeOf = (fn) => { try { fn(); return null; } catch (error) { return error.code; } };
`;

test("a cut-short append leaves no torn line for the next append to glue onto", () => {
  const sessionDir = join(scratchRoot, "torn-append-sessions");
  mkdirSync(sessionDir, { recursive: true });
  const result = underFileSizeLimit(8, fileSizeLimitHelpers + `
const manager = SessionManager.create(sessionDir, sessionDir, { id: "torn-append" });
manager.appendMessage(user("written"));
const file = manager.getSessionFile();
const before = statSync(file).size;
const code = codeOf(() => manager.appendMessage(user("x".repeat(64 * 1024))));
const after = statSync(file).size;
manager.appendMessage(user("after space came back"));
const reopened = SessionManager.open(file);
process.stdout.write(JSON.stringify({ code, grew: after - before, texts: texts(reopened),
  same: JSON.stringify(reopened.getEntries()) === JSON.stringify(manager.getEntries()) }));
`, sessionDir);
  assert.equal(result.code, "EFBIG");
  assert.equal(result.grew, 0, "the failed append left no bytes behind");
  assert.deepEqual(result.texts, ["written", "after space came back"]);
  assert.equal(result.same, true, "memory and file hold the same history");
});

test("a cut-short first flush leaves no file, so the next message can create it", () => {
  const sessionDir = join(scratchRoot, "torn-flush-sessions");
  mkdirSync(sessionDir, { recursive: true });
  const result = underFileSizeLimit(1, fileSizeLimitHelpers + `
const manager = SessionManager.create(sessionDir, sessionDir, { id: "torn-flush" });
const file = manager.getSessionFile();
const code = codeOf(() => manager.appendMessage(user("x".repeat(64 * 1024))));
const leftFile = existsSync(file);
const retry = codeOf(() => manager.appendMessage(user("after space came back")));
process.stdout.write(JSON.stringify({ code, leftFile, retry, texts: texts(SessionManager.open(file)) }));
`, sessionDir);
  assert.equal(result.code, "EFBIG");
  assert.equal(result.leftFile, false, "the half-written new file was removed");
  assert.equal(result.retry, null);
  assert.deepEqual(result.texts, ["after space came back"]);
});

test("actual paged catalog is stable and only fully parses a normal result page", async () => {
  const moduleUrl = pathToFileURL(join(patchedPackage, "dist/index.js")).href;
  const { SessionManager } = await import(moduleUrl);
  const cwd = join(scratchRoot, "catalog-cwd");
  const otherCwd = join(scratchRoot, "other-cwd");
  const sessionDir = join(scratchRoot, "catalog-sessions");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(otherCwd, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });

  const base = Date.now() - 300_000;
  for (let index = 0; index < 120; index += 1) {
    const id = `session-${String(index).padStart(3, "0")}`;
    const timestamp = base + index * 1_000;
    const path = join(sessionDir, `${id}.jsonl`);
    writeFileSync(path, sessionJsonl({
      id,
      cwd,
      text: index === 3 ? "needle-only-in-an-old-session" : `message-${index}`,
      timestamp,
    }));
    const fileSeconds = (index >= 118 ? base + 119_000 : timestamp) / 1_000;
    utimesSync(path, fileSeconds, fileSeconds);
  }
  writeFileSync(
    join(sessionDir, "other-project.jsonl"),
    sessionJsonl({ id: "other-project", cwd: otherCwd, text: "not in current scope", timestamp: base + 500_000 }),
  );
  writeFileSync(join(sessionDir, "malformed.jsonl"), "{not-json}\n");

  const firstProgress = [];
  const first = await SessionManager.listPage(
    cwd,
    sessionDir,
    (loaded, total) => firstProgress.push([loaded, total]),
    { offset: 0, limit: 12 },
  );
  assert.equal(first.total, 120);
  assert.equal(first.sessions.length, 12);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.sessions.map((session) => session.id), [
    "session-118",
    "session-119",
    "session-117",
    "session-116",
    "session-115",
    "session-114",
    "session-113",
    "session-112",
    "session-111",
    "session-110",
    "session-109",
    "session-108",
  ]);
  assert.equal(firstProgress.length, 12, "normal paging fully parses only the selected page");
  assert.deepEqual(firstProgress.at(-1), [12, 120]);

  const secondProgress = [];
  const second = await SessionManager.listPage(
    cwd,
    sessionDir,
    (loaded, total) => secondProgress.push([loaded, total]),
    { offset: 12, limit: 12 },
  );
  assert.equal(second.sessions.length, 12);
  assert.equal(second.sessions[0].id, "session-107");
  assert.equal(new Set([...first.sessions, ...second.sessions].map((session) => session.id)).size, 24);
  assert.deepEqual(secondProgress.at(-1), [24, 120]);

  const searchProgress = [];
  const search = await SessionManager.listPage(
    cwd,
    sessionDir,
    (loaded, total) => searchProgress.push([loaded, total]),
    { offset: 0, limit: 5, query: "NEEDLE-ONLY" },
  );
  assert.equal(search.total, 1);
  assert.equal(search.hasMore, false);
  assert.deepEqual(search.sessions.map((session) => session.id), ["session-003"]);
  assert.equal(searchProgress.length, 120, "unindexed message search deliberately scans the scope");
  assert.deepEqual(searchProgress.at(-1), [120, 120]);

  const all = await SessionManager.listAllPage(sessionDir, undefined, { offset: 0, limit: 3 });
  assert.equal(all.total, 121, "listAllPage includes the valid session from the other cwd");
  assert.deepEqual(all.sessions.map((session) => session.id), [
    "other-project",
    "session-118",
    "session-119",
  ]);
});

test("subdirectory scans also keep jsonl files sitting in the sessions root", async () => {
  const root = join(scratchRoot, "mixed-sessions");
  const nested = join(root, "--Users-example-project--");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(root, "flat-today.jsonl"), "{\"type\":\"session\",\"id\":\"flat-today\"}\n");
  writeFileSync(join(nested, "encoded.jsonl"), "{\"type\":\"session\",\"id\":\"encoded\"}\n");
  const page = await listSessionCatalogPage({
    root,
    includeSubdirectories: true,
    readHeader: (path) => JSON.parse(readFileSync(path, "utf8").split("\n")[0]),
    buildInfo: async (path) => ({ id: JSON.parse(readFileSync(path, "utf8").split("\n")[0]).id, path }),
  });
  assert.deepEqual(new Set(page.sessions.map((session) => session.id)), new Set(["flat-today", "encoded"]));
});

test("listPage of the encoded cwd folder still finds jsonl in the sessions root", async () => {
  const moduleUrl = pathToFileURL(join(patchedPackage, "dist/index.js")).href;
  const { SessionManager } = await import(moduleUrl);
  const agentDir = join(scratchRoot, "resume-agent");
  const cwd = join(scratchRoot, "resume-cwd");
  mkdirSync(cwd, { recursive: true });
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const nested = SessionManager.create(cwd, undefined, { id: "nested-encoded" });
    nested.appendMessage(userMessage("nested"));
    const encoded = nested.getSessionDir();
    writeFileSync(
      join(agentDir, "sessions", "flat-astra.jsonl"),
      sessionJsonl({ id: "flat-astra", cwd, text: "astra work", timestamp: Date.now() + 1000 }),
    );
    const page = await SessionManager.listPage(cwd, encoded, undefined, { offset: 0, limit: 10 });
    assert.ok(page.sessions.some((session) => session.id === "flat-astra"), "flat Astra jsonl in sessions/ must appear");
    assert.ok(page.sessions.some((session) => session.id === "nested-encoded"), "encoded cwd jsonl must still appear");
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test("resume lists a rolled-over conversation once, not its immutable segment", async () => {
  const { SessionManager } = await import(pathToFileURL(join(patchedPackage, "dist/index.js")).href);
  const agentDir = join(scratchRoot, "rollover-agent");
  const sessions = join(agentDir, "sessions"), cwd = join(scratchRoot, "rollover-project");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const live = join(sessions, "long-chat.jsonl"), segments = join(sessions, "long-chat-archive");
    const other = join(sessions, "project-archive");
    mkdirSync(segments, { recursive: true });
    mkdirSync(other);
    const record = (id, text) => sessionJsonl({ id, cwd, text, timestamp: Date.now() });
    writeFileSync(live, record("long-chat", "latest question"));
    // Rollover preserves the original header in the segment, including its id and cwd.
    writeFileSync(join(segments, "0001.jsonl"), record("long-chat", "early question"));
    const unrelated = join(other, "another.jsonl");
    writeFileSync(unrelated, record("other-session", "unrelated question"));
    for (const page of [await SessionManager.listPage(cwd), await SessionManager.listAllPage()]) {
      assert.deepEqual(page.sessions.map((item) => item.path).sort(), [live, unrelated].sort());
      assert.equal(page.total, 2);
    }
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});
