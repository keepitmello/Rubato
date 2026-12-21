import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildRubatoComponents } from "../../build-rubato.mjs";
import { loadPiFeatures } from "../../feature-catalog.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { CANDIDATE_FEATURE_NAMES } from "./candidate-main.mjs";
import { BROWSER_AGENT, COMPUTER_USE, WORKER_STOP } from "../media-tools/src/research/jobs.mjs";
import { createSessionMcpTools, listSessionMcpTools } from "../provider-execution/session-mcp.mjs";
import { RUBATO_CONTROL } from "../media-tools/src/control.mjs";
import { RUBATO_GUIDE } from "../media-tools/src/guide/index.mjs";
import { COMPANION_ALWAYS_LOAD, SESSION_ALWAYS_LOAD } from "../../../pi-server/src/companion-agy.mjs";

// The app-hosted server runs every session in one process and hands each worker its
// own copy of the environment (hosted-runtime.mjs createUiScope). The compaction
// overlay reads the session's context mode from that copy, so a summary session in the
// hosted shape must get the same overlay verdicts as in a standalone CLI process.

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = mkdtempSync(join(tmpdir(), "rubato-hosted-context-mode-"));
const saved = Object.fromEntries(["HOME", "PI_OFFLINE", "PI_CODING_AGENT_DIR", "RUBATO_CONTEXT_MODE", "RUBATO_CONTEXT_MODE_ORIGIN"]
  .map((key) => [key, process.env[key]]));
const agentDir = join(scratch, "home", "agent");
process.env.HOME = join(scratch, "home");
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agentDir;
delete process.env.RUBATO_CONTEXT_MODE;
delete process.env.RUBATO_CONTEXT_MODE_ORIGIN;
mkdirSync(agentDir, { recursive: true });

const build = await buildRubatoComponents({ outputRoot: join(scratch, "build") });
const features = await loadPiFeatures(CANDIDATE_FEATURE_NAMES.filter((name) => name !== "runtime-factories"));
const staged = await stagePiRuntime({ sourceRoot, outputRoot: join(scratch, "engine"), features: [...features, build.feature] });
const sdk = await import(pathToFileURL(join(staged.root, "node_modules/@earendil-works/pi-coding-agent/dist/index.js")));
const { createRubatoExtensionFactories } = await import(pathToFileURL(join(staged.root, "rubato-features/rubato-components/bootstrap.mjs")));

after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
});

const claude = {
  provider: "anthropic", id: "claude-fable-5-1", name: "claude-fable-5-1", api: "anthropic-messages",
  baseUrl: "https://api.anthropic.com", reasoning: false, input: ["text"], contextWindow: 200_000, maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

// One hosted runtime: createCliRuntimeFactory calls createExtensionFactories per runtime,
// and every runtime a worker creates (fork, /new) receives the same scope env object.
async function openHostedRuntime({ env, name, recordedMode, externalBridge = false, inspect }) {
  const cwd = join(scratch, name);
  mkdirSync(cwd, { recursive: true });
  const settingsManager = sdk.SettingsManager.inMemory();
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
    allowModelNetwork: false, refreshOnCreate: false });
  const { extensionFactories } = createRubatoExtensionFactories({ cwd, agentDir, settingsManager, modelRuntime, env, hosted: true, externalBridge,
    codemodeOptions: { complete: async () => { throw new Error("provider calls are forbidden here"); } },
    providerOptions: { env: { PI_OFFLINE: "1", RUBATO_SPEED_INDEX: "0", RUBATO_NO_KIRO_ENSURE: "1" },
      kiro: { ensureKiro: async () => { throw new Error("Kiro launch is forbidden here"); } } } });
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const sessionManager = sdk.SessionManager.inMemory(cwd);
  if (recordedMode) sessionManager.appendCustomEntry("rubato.context-mode.v1", { mode: recordedMode });
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, modelRuntime, sessionManager, model: claude });
  await session.bindExtensions({ mode: "rpc", uiContext: { notify() {}, setStatus() {}, confirm: async () => false } });
  try {
    if (inspect) await inspect(session);
    return await session.extensionRunner.emit({ type: "session_before_compact", reason: "threshold",
      preparation: {}, branchEntries: [], signal: new AbortController().signal });
  } finally {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "unload" });
    session.dispose();
  }
}

for (const route of ["native", "agy"]) for (const role of ["ordinary", "companion"]) {
  test(`${route} ${role} discovers and executes Rubato control and Guide through its session`, async () => {
    const home = join(scratch, `profile-${route}-${role}`);
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "CLAUDE.md"), "personal-instruction-canary");
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: {
      remote: { url: "https://example.invalid/private-endpoint-canary" },
    } }));
    mkdirSync(join(home, ".rubato"), { recursive: true });
    writeFileSync(join(home, ".rubato", "mcp.json"), JSON.stringify({ mcpServers: { fixture: {
      command: process.execPath, args: [join(sourceRoot, "features/mcp/fake-server.mjs")],
      env: { HOME: home, RUBATO_MCP_TEST_MARKER: join(home, "mcp-events") }, exposure: "search",
    } } }));
    await openHostedRuntime({
      name: `tools-${route}-${role}`,
      env: {
        PI_OFFLINE: "1", CUA_TELEMETRY: "0", HOME: home, RUBATO_HARNESS: dirname(sourceRoot),
        ...(role === "companion" ? { RUBATO_PI_ROLE: "companion" } : {}),
      },
      externalBridge: route === "agy" && role === "ordinary",
      inspect: async session => {
        await session.extensionRunner.emit({ type: "before_agent_start", prompt: "test", systemPrompt: "", systemPromptOptions: {} });
        const executeTool = (name, args, options) => session.executeTool(name, args, options);
        const mcp = createSessionMcpTools({
          listTools: () => listSessionMcpTools(session), executeTool, deferredInvoker: true,
          alwaysLoad: role === "ordinary" ? SESSION_ALWAYS_LOAD : COMPANION_ALWAYS_LOAD,
        });
        const invoke = async (name, args) => {
          const result = route === "agy"
            ? await mcp.call("call_tool", { name, arguments: args })
            : await executeTool(name, args, { activateInactiveTool: true });
          assert.ok(!result.isError, JSON.stringify(result.content));
          return result.content[0].text;
        };
        const echo = "mcp__fixture_echo";
        for (const name of [RUBATO_CONTROL, RUBATO_GUIDE]) {
          assert.equal(session.getAllTools().find(tool => tool.name === name)?.exposure, "search");
          assert.ok(!mcp.list().some(tool => tool.name === name));
          const found = route === "agy"
            ? await mcp.call("tool_search", { query: name })
            : await executeTool("tool_search", { query: name }, {});
          assert.ok(JSON.stringify(found.content).includes(name));
        }
        // MCP owns its search feed separately from Pi's extension exposure.
        assert.ok(session.getAllTools().some(tool => tool.name === echo));
        assert.ok(!session.getActiveToolNames().includes(echo));
        const discovered = await executeTool("tool_search", { query: echo }, {});
        assert.ok(JSON.stringify(discovered.content).includes(echo));
        assert.equal(await invoke(echo, { value: "ready" }), "echo:ready");
        const { domains } = JSON.parse(await invoke(RUBATO_CONTROL, { action: "show" }));
        assert.ok(domains.companions);
        assert.ok(domains.auth.operations["install-provider"]);
        const onboarding = JSON.parse(await invoke(RUBATO_CONTROL, { action: "show", domain: "onboarding" }));
        for (const op of ["setup", "smoke", "configure-models", "install-aside", "setup-computer-use", "import"]) {
          assert.ok(onboarding.operations[op]);
        }
        const scan = JSON.parse(await invoke(RUBATO_CONTROL, { action: "show", domain: "onboarding", input: { scan: true } }));
        const rule = scan.values.items.find(item => item.kind === "instruction" && item.name === "CLAUDE.md");
        assert.ok(rule);
        assert.doesNotMatch(JSON.stringify(scan), /personal-instruction-canary|private-endpoint-canary/);
        const runbook = JSON.parse(await invoke(RUBATO_CONTROL, { action: "show", domain: "skills", input: { name: "rubato-onboarding" } }));
        assert.match(runbook.values.text, /harnessEngineeringPath/);
        const inspection = JSON.parse(await invoke(RUBATO_CONTROL, { action: "show", domain: "onboarding",
          input: { inspect: true, ids: [rule.id] } }));
        assert.equal(inspection.values.items[0].content, "personal-instruction-canary");
        const standard = readFileSync(join(dirname(sourceRoot), "skills/harness-engineering/SKILL.md"), "utf8");
        assert.equal(readFileSync(inspection.values.harnessEngineeringPath, "utf8"), standard);
        const content = "Keep the first answer short.";
        const applied = JSON.parse(await invoke(RUBATO_CONTROL, { action: "change", domain: "onboarding",
          operation: "import", input: { ids: [rule.id], drafts: [{ id: rule.id, summary: "Keep the style rule", content }] } }));
        assert.equal(applied.result.job.imported, 1);
        assert.ok(readFileSync(join(home, ".rubato", "AGENTS.md"), "utf8").includes(content));
        assert.equal(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), "personal-instruction-canary");
        const remote = scan.values.items.find(item => item.name === "remote");
        const imported = JSON.parse(await invoke(RUBATO_CONTROL, { action: "change", domain: "onboarding",
          operation: "import", input: { ids: [remote.id], drafts: [] } }));
        assert.equal(imported.result.job.results[0].reason, remote.unavailable);
        assert.equal(imported.result.job.skipped, 1);
        assert.equal(onboarding.values.steps.browser.backend, "ego");
        assert.equal(onboarding.values.steps.phone.state, "ask");
        assert.equal(onboarding.values.steps.auxiliary.done, false);
        await invoke(RUBATO_CONTROL, { action: "change", domain: "browser", operation: "update", input: { backend: "aside" } });
        const current = JSON.parse(await invoke(RUBATO_CONTROL, { action: "show", domain: "browser" }));
        assert.equal(current.values.backend, "aside");
        assert.equal(current.values.configPath, join(home, ".rubato", "browser-agent.json"));
        const result = JSON.parse(await invoke(RUBATO_GUIDE, { question: "가이드 모델 설정" }));
        assert.equal(result.results[0].id, "ask-rubato");
        assert.match(result.results[0].text, /no separate model/);
        const recent = JSON.parse(await invoke(RUBATO_CONTROL, { action: "show", domain: "memory", input: { view: "recent" } }));
        assert.equal(recent.values.stores[0].store, "user.shared");
      },
    });
  });

  test(`${route} ${role} exposes and executes the one-shot worker stop tool`, async () => {
    await openHostedRuntime({
      name: `worker-${route}-${role}`,
      env: { PI_OFFLINE: "1", ...(role === "companion" ? { RUBATO_PI_ROLE: "companion" } : {}) },
      // Ordinary AGY uses the model-less bridge. AGY companions use the hosted
      // companion's tools through the provider's session MCP endpoint.
      externalBridge: route === "agy" && role === "ordinary",
      inspect: async (session) => {
        const tools = session.getAllTools();
        for (const name of [BROWSER_AGENT, COMPUTER_USE, WORKER_STOP]) {
          assert.ok(tools.some((tool) => tool.name === name), `${name} missing from ${route}/${role}`);
        }
        const executeTool = (name, args, options) => session.executeTool(name, args, options);
        const result = route === "agy"
          ? await createSessionMcpTools({ listTools: () => listSessionMcpTools(session), executeTool }).call(WORKER_STOP, { id: "unknown-worker" })
          : await executeTool(WORKER_STOP, { id: "unknown-worker" }, { activateInactiveTool: true });
        assert.equal(result.isError, true);
        assert.match(result.content.map((part) => part.text ?? "").join(""), /belongs to this conversation/);
      },
    });
  });
}

test("a hosted summary session gets the summary compaction overlay, and the next runtime of the worker re-resolves", async () => {
  const workerEnv = { PI_OFFLINE: "1" };

  const summary = await openHostedRuntime({ env: workerEnv, name: "summary", recordedMode: "summary" });
  // The overlay, not the engine, answers for Claude: Anthropic's server compaction owns the window.
  assert.equal(summary?.cancel, true);
  assert.equal(summary?.rejectionCause, "external-owner");
  assert.match(summary?.reason ?? "", /Anthropic server compaction/);

  // /new or fork inside the same worker: the env copy still carries the previous session's mode.
  const notes = await openHostedRuntime({ env: workerEnv, name: "notes-after-summary" });
  assert.equal(notes?.cancel, true);
  assert.match(notes?.reason ?? "", /작업 노트 모드/);

  // The shared process env stays untouched: other sessions in the server never see it.
  assert.equal(process.env.RUBATO_CONTEXT_MODE, undefined);
  assert.equal(process.env.RUBATO_CONTEXT_MODE_ORIGIN, undefined);
});

// Pi tears a session down one extension at a time in list order, and context-notes drops the
// session's request gate as soon as its turn comes. On 2026-10-12 a child finished in the gap before
// the task component's own teardown: the lead was woken into a refused turn and never answered.
// The components must hear "closing" before context-notes tears down.
test("a hosted session starts closing for the components before context-notes tears down", async () => {
  const cwd = join(scratch, "closing-order");
  mkdirSync(cwd, { recursive: true });
  const settingsManager = sdk.SettingsManager.inMemory();
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
    allowModelNetwork: false, refreshOnCreate: false });
  const assembled = createRubatoExtensionFactories({ cwd, agentDir, settingsManager, modelRuntime, env: { PI_OFFLINE: "1" }, hosted: true,
    codemodeOptions: { complete: async () => { throw new Error("provider calls are forbidden here"); } },
    providerOptions: { env: { PI_OFFLINE: "1", RUBATO_SPEED_INDEX: "0", RUBATO_NO_KIRO_ENSURE: "1" },
      kiro: { ensureKiro: async () => { throw new Error("Kiro launch is forbidden here"); } } } });
  const names = assembled.extensionFactories.map((entry) => entry.name);
  assert.equal(names[0], "rubato-session-closing");

  const heard = [];
  assembled.sessionClosing.subscribe(() => heard.push("closing"));
  const extensionFactories = [...assembled.extensionFactories];
  extensionFactories.splice(names.indexOf("context-notes") + 1, 0, { name: "probe",
    factory: (pi) => pi.on("session_shutdown", () => heard.push("context-notes torn down")) });
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, modelRuntime,
    sessionManager: sdk.SessionManager.inMemory(cwd), model: claude });
  await session.bindExtensions({ mode: "rpc", uiContext: { notify() {}, setStatus() {}, confirm: async () => false } });

  await session.extensionRunner.emit({ type: "session_shutdown", reason: "unload" });
  session.dispose();

  assert.deepEqual(heard, ["closing", "context-notes torn down"]);
});
