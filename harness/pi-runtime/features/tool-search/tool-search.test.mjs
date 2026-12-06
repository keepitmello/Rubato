import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";

import { mcpFeature } from "../mcp/feature.mjs";
import { createSessionMcpTools, listSessionMcpTools } from "../provider-execution/session-mcp.mjs";
import { toolExecutionFeature } from "../tool-execution/index.mjs";
import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { toolSearchFeature } from "./feature.mjs";
import { TOOL_SEARCH_TOOL_NAME } from "./tool.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const runtimeRoot = resolve(featureDir, "../..");
const fakeServerPath = resolve(featureDir, "../mcp/fake-server.mjs");
const scratchRoot = await mkdtemp(join(tmpdir(), "rubato-tool-search-"));
const stagedRoot = join(scratchRoot, "runtime");

after(() => rm(scratchRoot, { recursive: true, force: true }));

await stagePiRuntime({
  sourceRoot: runtimeRoot,
  outputRoot: stagedRoot,
  features: [toolExecutionFeature, toolSearchFeature, mcpFeature],
});

async function markerLines(path) {
  try {
    return (await readFile(path, "utf8")).trim().split("\n").filter(Boolean);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function waitForMarker(path, marker, count = 1) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if ((await markerLines(path)).filter((line) => line === marker).length >= count) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  assert.fail(`Timed out waiting for marker '${marker}' x${count}`);
}

test("actual staged Pi discovers inactive MCP tools, invokes one in the same turn, rehydrates, aborts, and closes", async (t) => {
  const cwd = join(scratchRoot, "project");
  const agentDir = join(scratchRoot, "agent");
  const markerPath = join(scratchRoot, "mcp.log");
  await Promise.all([mkdir(cwd), mkdir(agentDir)]);

  const runtime = resolvePiRuntime({ root: stagedRoot });
  const sdk = await import(pathToFileURL(runtime.sdkEntry));
  const searchRuntime = await import(pathToFileURL(join(stagedRoot, "rubato-features/tool-search/index.mjs")));
  const mcpRuntime = await import(pathToFileURL(join(stagedRoot, "rubato-features/mcp/index.mjs")));
  const searchService = new searchRuntime.ToolSearchService();
  const server = {
    name: "fake server",
    type: "stdio",
    lifecycle: "eager",
    exposure: "search",
    command: process.execPath,
    args: [fakeServerPath],
    env: { RUBATO_MCP_TEST_MARKER: markerPath },
    requestTimeoutMs: 2_000,
    stderr: "pipe",
  };
  const loader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      { name: "rubato-tool-search", factory: searchRuntime.createToolSearchExtension(searchService) },
      { name: "rubato-mcp", factory: mcpRuntime.createMcpExtension({ servers: [server], toolSearchService: searchService }) },
    ],
  });
  await loader.reload();
  const sessionManager = sdk.SessionManager.inMemory(cwd);
  const { session } = await sdk.createAgentSession({ cwd, agentDir, resourceLoader: loader, sessionManager });
  t.after(async () => {
    try { await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" }); }
    finally { session.dispose(); }
  });
  const errors = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });

  // MCP attaches in the background so session_start cannot pin the first
  // prompt; before_agent_start is what waits for it, and a real turn always
  // passes through there. Asserting straight after bindExtensions raced that
  // attach, and losing the race also orphaned the server the dispose hook was
  // about to close, which left the runner alive until the CI timeout.
  await session.extensionRunner.emit({ type: "before_agent_start" });

  const echoName = "mcp__fake_server_echo";
  assert.equal(errors.length, 0);
  assert.ok(session.getActiveToolNames().includes("tool_search"));
  assert.ok(!session.getActiveToolNames().includes(echoName));
  assert.equal(session.getAllTools().find(({ name }) => name === echoName)?.allowLazyActivation, true);
  assert.equal(searchService.getCatalog().filter(({ name }) => name === echoName).length, 1);

  // The external AGY model receives schemas in the search result: activation in
  // this session alone cannot change the external model's callable tool prefix.
  const external = createSessionMcpTools({
    listTools: () => listSessionMcpTools(session),
    executeTool: (name, args, options) => session.executeTool(name, args, options),
    alwaysLoad: [TOOL_SEARCH_TOOL_NAME],
  });
  const externalBefore = external.list();
  const discovery = JSON.parse((await external.call(TOOL_SEARCH_TOOL_NAME, {
    query: "echo value", source: "mcp",
  })).content[0].text);
  const echoDefinition = discovery.tools.find(({ name }) => name === echoName);
  assert.deepEqual(echoDefinition.inputSchema, session.getAllTools().find(({ name }) => name === echoName).parameters);
  assert.deepEqual(external.list(), externalBefore, "search does not expand the external tool prefix");
  assert.equal((await external.call(echoDefinition.name, { value: "external-search" })).content[0].text,
    "echo:external-search");
  // A known tool is callable without a second search, including after local activation was cleared.
  session.setActiveToolsByName([TOOL_SEARCH_TOOL_NAME]);
  assert.equal((await external.call(echoName, { value: "external-known" })).content[0].text, "echo:external-known");
  session.setActiveToolsByName([TOOL_SEARCH_TOOL_NAME]);

  const search = await session.executeTool("tool_search", { query: "echo value", source: "mcp" });
  assert.deepEqual(search.details.activated, [echoName]);
  assert.doesNotMatch(search.content[0].text, /tool_search:activated|registrationId/, "the rehydration marker stays out of what the model reads");
  assert.ok(session.getActiveToolNames().includes(echoName));

  // This is intentionally the next host call in the same turn: it uses the
  // general executor and cannot bypass validation or extension middleware.
  const echo = await session.executeTool(echoName, { value: "same-turn" });
  assert.equal(echo.content[0].text, "echo:same-turn");

  const controller = new AbortController();
  const slow = session.executeTool("mcp__fake_server_slow", {}, {
    activateInactiveTool: true,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(new Error("search MCP cancelled")), 30);
  const aborted = await slow;
  assert.equal(aborted.details.isError, true);
  assert.match(aborted.content[0].text, /search MCP cancelled/);
  await waitForMarker(markerPath, "cancelled:slow");

  sessionManager.appendMessage({
    role: "user",
    content: [{ type: "text", text: search.content[0].text }],
    details: search.details,
    timestamp: Date.now(),
  });
  session.setActiveToolsByName(["tool_search"]);
  await session.reload();
  // reload replays session_start, so the re-attach is in the background again.
  await session.extensionRunner.emit({ type: "before_agent_start" });
  assert.ok(session.getActiveToolNames().includes(echoName), "ownership-valid history restores the MCP tool");
  assert.equal((await markerLines(markerPath)).filter((line) => line === "initialized").length, 2);

  await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" });
  await waitForMarker(markerPath, "exit", 2);
  assert.equal(errors.length, 0);
});

test("only the direct tool set starts active; other extension tools wait in the search catalog", async (t) => {
  const cwd = join(scratchRoot, "surface-project");
  const agentDir = join(scratchRoot, "surface-agent");
  await Promise.all([mkdir(cwd), mkdir(agentDir)]);

  const runtime = resolvePiRuntime({ root: stagedRoot });
  const sdk = await import(pathToFileURL(runtime.sdkEntry));
  const searchRuntime = await import(pathToFileURL(join(stagedRoot, "rubato-features/tool-search/index.mjs")));
  const tool = (name, extra = {}) => ({
    name,
    label: name,
    description: `${name} fixture capability`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: name }] }; },
    ...extra,
  });
  const loader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      { name: "rubato-tool-search", factory: searchRuntime.createToolSearchExtension(new searchRuntime.ToolSearchService()) },
      {
        name: "surface-fixture",
        factory: (pi) => {
          pi.registerTool(tool("todo"));
          pi.registerTool(tool("team_send"));
          pi.registerTool(tool("mode_gated", { allowLazyActivation: false }));
          for (const name of ["probe_a", "probe_b", "probe_c", "probe_d", "probe_e"]) pi.registerTool(tool(name));
        },
      },
    ],
  });
  await loader.reload();
  const { session } = await sdk.createAgentSession({ cwd, agentDir, resourceLoader: loader, sessionManager: sdk.SessionManager.inMemory(cwd) });
  t.after(() => session.dispose());
  await session.bindExtensions({});

  const active = session.getActiveToolNames();
  assert.ok(active.includes("todo"), JSON.stringify(active));
  assert.ok(active.includes("tool_search"), JSON.stringify(active));
  assert.ok(!active.includes("team_send"), JSON.stringify(active));
  assert.ok(active.includes("mode_gated"), "an owner that forbids lazy activation keeps its tool");
  assert.ok(!active.includes("grep"), "engine builtins stay out");
  assert.ok(!session.getAllTools().some(({ name, exposure }) => name === "grep" && exposure === "search"));

  const search = await session.executeTool("tool_search", { query: "team_send" });
  assert.deepEqual(search.details.activated, ["team_send"]);
  assert.ok(session.getActiveToolNames().includes("team_send"));

  // A broad search turns on only its best three; the rest are named, not activated.
  const broad = await session.executeTool("tool_search", { query: "probe fixture capability" });
  assert.equal(broad.details.activated.length, 3);
  const probes = ["probe_a", "probe_b", "probe_c", "probe_d", "probe_e"];
  assert.equal(session.getActiveToolNames().filter((name) => probes.includes(name)).length, 3);
  const named = probes.filter((name) => !broad.details.activated.includes(name));
  for (const name of named) assert.match(broad.content[0].text, new RegExp(`not active.*${name}`));
});

test("a restart restores tools activated on the live branch, not on a branch the user rewound away from", async () => {
  const { createToolSearchExtension, emitActivationMarker } = await import("./index.mjs");
  const { deriveExtensionRegistrationId } = await import("./marker.mjs");
  const tool = (name) => ({ name, label: name, description: name, exposure: "search", searchKeywords: [], sourceInfo: { path: "ext.mjs" } });
  const [kept, rewound] = [tool("kept_tool"), tool("rewound_tool")];
  const activation = (t) => ({ type: "message", message: { role: "toolResult", details: {
    marker: emitActivationMarker([{ name: t.name, registrationId: deriveExtensionRegistrationId(t.sourceInfo, t.name) }]) } } });
  const live = activation(kept);
  let active = ["read"];
  const handlers = {};
  createToolSearchExtension()({ on: (name, handler) => { handlers[name] = handler; }, registerLazyToolActivator() {}, registerTool() {},
    getAllTools: () => [kept, rewound], getActiveTools: () => active, setActiveTools: (names) => { active = names; } });
  handlers.session_start({}, { sessionManager: { getEntries: () => [activation(rewound), live], getBranch: () => [live] } });
  assert.ok(active.includes(kept.name));
  assert.ok(!active.includes(rewound.name));
});
