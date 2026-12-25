import assert from "node:assert/strict";
import { PI_VERSION } from "../rubato-components/pi-version.mjs";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { sessionPromptFeature } from "../session-prompt/patches.mjs";
import { runtimeFactoriesFeature } from "../runtime-factories/feature.mjs";
import { files, patches, promptRulesFeature } from "./feature.mjs";
import { SOURCE as WINDOW_SOURCE } from "../../../rubato-pi/src/context-notes/protocol.mjs";
import { SERVER_COMPACTION_BLOCK, SYSTEM_PROMPT_REPLACEMENT_ENTRY_TYPE } from "./role-prompt.mjs";
import { registerSessionPrompt, sessionPromptPlaces } from "../../../t3-integration/src/session-prompts.mjs";
import { createCompanionAgyProvider, HYDROGEN } from "../../../pi-server/src/companion-agy.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(featureDir, "../..");
const promptsDir = resolve(sourceRoot, "../prompts");
const scratch = mkdtempSync(join(tmpdir(), "rubato-prompt-rules-"));
const staged = await stagePiRuntime({
  sourceRoot,
  outputRoot: join(scratch, "stage"),
  features: [runtimeFactoriesFeature, sessionPromptFeature, promptRulesFeature],
});
const runtime = resolvePiRuntime({ root: staged.root });
const sdk = await import(pathToFileURL(runtime.sdkEntry));
const { AssistantMessageEventStream } = await import(pathToFileURL(join(runtime.packages["@earendil-works/pi-ai"].dir, "dist/utils/event-stream.js",
)).href);
// 0.86.0: provider stream 입력이 Context -> TranscriptContext 로 바뀌었다. TranscriptContext
// 에는 messages 만 있으므로 시스템 프롬프트와 도구 목록을 messages 에서 되짚어 읽는다.
const { getCurrentSystemPrompt, getCurrentTools } = await import(pathToFileURL(join(runtime.packages["@earendil-works/pi-ai"].dir, "dist/utils/transcript.js",
)).href);
const promptRules = await import(pathToFileURL(join(
  staged.root,
  "rubato-features/prompt-rules/index.mjs",
)).href);

after(() => rmSync(scratch, { recursive: true, force: true }));

function withoutNodeOptions(env, extra = {}) {
  const clean = { ...env, ...extra };
  delete clean.NODE_OPTIONS;
  delete clean.NODE_COMPILE_CACHE;
  return clean;
}

function model() {
  return {
    provider: "prompt-rules-test",
    id: "fake-model",
    name: "Offline prompt rules fixture",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:9/v1",
    reasoning: false,
    input: ["text", "image"],
    contextWindow: 100_000,
    maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function assistant(content, stopReason = "stop") {
  return {
    role: "assistant",
    content: typeof content === "string" ? [{ type: "text", text: content }] : content,
    api: "openai-completions",
    provider: "prompt-rules-test",
    model: "fake-model",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

function complete(message) {
  const stream = new AssistantMessageEventStream();
  stream.push({ type: "start", partial: { ...message, content: [], stopReason: "pending" } });
  stream.push({ type: "done", reason: "SED", message });
  return stream;
}

function textOf(message) {
  if (typeof message?.content === "string") return message.content;
  return (message?.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

async function createFixture({ cwd, agentDir, homeDir, sessionManager, flags = new Map(), tools = ["read", "todo"], extraFactories = [], env: extraEnv = {}, noSkills = true }) {
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "prompt-rules-test": {
        baseUrl: "http://127.0.0.1:9/v1",
        api: "openai-completions",
        apiKey: "offline-fixture-key",
        models: [{
          id: "fake-model",
          name: "Offline prompt rules fixture",
          input: ["text", "image"],
          contextWindow: 100_000,
          maxTokens: 4096,
        }],
      },
    },
  }));
  const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: true });
  const services = await sdk.createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager,
    extensionFlagValues: flags,
    modelRuntimeSignal: AbortSignal.timeout(5_000),
    createExtensionFactories: ({ settingsManager: canonicalSettings }) => [
      ...promptRules.createPromptRulesExtensionFactories({
        settingsManager: canonicalSettings,
        env: { HOME: homeDir, ...extraEnv },
      }),
      ...extraFactories,
    ],
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills,
      noPromptTemplates: true,
      noThemes: true,
    },
  });
  const result = await sdk.createAgentSessionFromServices({
    services,
    sessionManager,
    model: model(),
    tools,
  });
  const errors = [];
  const notices = [];
  await result.session.bindExtensions({
    mode: "rpc",
    uiContext: {
      notify(message, level) { notices.push({ message, level }); },
      setStatus() {},
      setWidget() {},
    },
    onError(error) { errors.push(error); },
  });
  assert.deepEqual(result.extensionsResult.errors, []);
  return { ...result, services, settingsManager, errors, notices };
}

function createInstructionProject(name) {
  const cwd = join(scratch, name);
  const agentDir = join(scratch, `${name}-agent`);
  const homeDir = join(scratch, `${name}-home`);
  const targetDir = join(cwd, "packages/app/src");
  mkdirSync(join(cwd, ".claude/rules"), { recursive: true });
  mkdirSync(join(cwd, ".cursor/rules"), { recursive: true });
  mkdirSync(join(cwd, "packages/app"), { recursive: true });
  mkdirSync(targetDir, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(join(cwd, "package.json"), "{}\n");
  writeFileSync(join(cwd, "AGENTS.md"), "ROOT_AGENT_ONLY\n");
  writeFileSync(join(cwd, "packages/app/AGENTS.md"), "NESTED_AGENT_ONLY\n");
  writeFileSync(join(cwd, ".claude/rules/static.md"), "---\nalwaysApply: true\n---\nSTATIC_RULE_ONLY\n");
  writeFileSync(join(cwd, ".cursor/rules/typescript.mdc"), "---\nglobs: ['**/*.ts']\n---\nDYNAMIC_RULE_ONLY\n");
  const target = join(targetDir, "thing.ts");
  writeFileSync(target, "export const value = 1;\n");
  return { cwd, agentDir, homeDir, target };
}

test("feature is additive-only, stock-version locked, and stages a complete owned closure", () => {
  assert.equal(promptRulesFeature.id, "prompt-rules");
  assert.deepEqual(patches, []);
  assert.deepEqual(files.map((entry) => entry.path), [
    "rubato-features/prompt-rules/index.mjs",
    "rubato-features/prompt-rules/instructions.mjs",
    "rubato-features/prompt-rules/todo.mjs",
    "rubato-features/prompt-rules/role-prompt.mjs",
    "rubato-features/prompt-rules/elapsed-time.mjs",
    "rubato-features/prompt-rules/plain-reply.mjs",
    "rubato-features/prompt-rules/handoff-return.mjs",
    "rubato-features/prompt-rules/broken-env.mjs",
    "rubato-features/prompt-rules/THIRD_PARTY_NOTICES.md",
  ]);
  assert.ok(files.every((entry) => entry.target === "runtime" && entry.version === PI_VERSION));
  assert.ok(files.every((entry) => existsSync(entry.sourcePath)));
  assert.equal(staged.receipt.addedFiles.filter((entry) => entry.feature === "prompt-rules").length, files.length);
  for (const entry of files.filter((candidate) => candidate.path.endsWith(".mjs"))) {
    const syntax = spawnSync(process.execPath, ["--check", join(staged.root, entry.path)], {
      encoding: "utf8",
      env: withoutNodeOptions(process.env),
    });
    assert.equal(syntax.status, 0, `${entry.path}: ${syntax.stderr}`);
  }
  assert.match(readFileSync(join(staged.root, "rubato-features/prompt-rules/THIRD_PARTY_NOTICES.md"), "utf8"), /MIT/);
});

for (const role of ["lead", "companion"]) for (const agy of [false, true]) {
  test(`staged ${agy ? "AGY ACP" : "native"} ${role} ${role === "lead" ? "gets one hidden plain-language follow-up" : "skips plain-language follow-up on private monologue"}`, async t => {
    const project = createInstructionProject(`rewrite-${role}-${agy}`);
    const sessionManager = sdk.SessionManager.inMemory(project.cwd);
    const { session, errors } = await createFixture({ ...project, sessionManager, env: { RUBATO_PI_ROLE: role } });
    t.after(() => session.dispose());
    const requests = [];
    const reply = input => {
      requests.push(input);
      return requests.length > 2 ? "unexpected third request" : "src/index.mjs에서 readConfig가 retry_count와 --quiet를 읽어.";
    };
    if (agy) {
      const route = createCompanionAgyProvider({
        companionId: "segno", ordinary: role === "lead", account: { model: HYDROGEN },
        sessionManager, getCurrentSystemPrompt, speedStateDir: project.agentDir,
        createAssistantMessageEventStream: () => new AssistantMessageEventStream(),
        open: async () => ({
          sessionId: "offline", close() {},
          async prompt({ prompt, onUpdate }) {
            const text = reply(prompt.map(part => part.text).join("\n"));
            onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
          },
        }),
      });
      t.after(() => route.close());
      session.agent.streamFunction = (_, context, options) => route.config.streamSimple(route.config.models[0], context, {
        ...options, providerExecCwd: project.cwd, providerExecuteTool: async () => assert.fail("unexpected tool"),
        providerOpenSessionMcp: async () => ({ url: "http://localhost/test", headers: [{ value: "test" }], close() {} }),
      });
    } else {
      session.agent.streamFunction = (_, context) => complete(assistant(reply(textOf(context.messages.at(-1)))));
    }
    await session.prompt("뭐가 바뀌었어?");
    assert.deepEqual(errors, []);
    const followUps = session.messages.filter(message => message.customType === "rubato-plain-reply");
    if (role === "lead") {
      assert.equal(requests.length, 2, JSON.stringify(session.messages));
      assert.match(requests[1], /Restate just your previous answer/);
      assert.match(requests[1], /readConfig/);
      assert.equal(followUps.length, 1);
      assert.equal(followUps[0].display, false);
    } else {
      assert.equal(requests.length, 1, JSON.stringify(session.messages));
      assert.equal(followUps.length, 0);
    }
  });
}

test("a wake-started run carries the same session prompt as a prompted run", async (t) => {
  // A background notification or child completion starts its run through
  // sendCustomMessage(triggerTurn), which never emits before_agent_start. The session
  // prompt must not depend on that event: a wake request that loses it rewrites the
  // cached prefix twice and runs the model without its instructions (audit 2026-09-23).
  const project = createInstructionProject("wake-prompt");
  const fixture = await createFixture({
    ...project,
    sessionManager: sdk.SessionManager.inMemory(project.cwd),
  });
  t.after(() => fixture.session.dispose());
  const prompts = [];
  fixture.session.agent.streamFunction = (_model, context) => {
    prompts.push(getCurrentSystemPrompt(context.messages));
    return complete(assistant("ok"));
  };

  await fixture.session.prompt("hello");
  await fixture.session.sendCustomMessage(
    { customType: "wake-fixture", content: "background job finished", display: false },
    { triggerTurn: true },
  );

  assert.deepEqual(fixture.errors, []);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /<Task_Management>/);
  assert.equal(prompts[1], prompts[0]);
});

test("the role prompt keeps the rules and todo sections composed before it", async (t) => {
  // In production the role prompt is active and rebuilds the prompt; sections contributed by
  // handlers registered before it were dropped from every real request until 2026-09-23.
  const project = createInstructionProject("role-keeps-sections");
  const rubatoPi = resolve(sourceRoot, "../rubato-pi/src");
  const fixture = await createFixture({
    ...project,
    sessionManager: sdk.SessionManager.inMemory(project.cwd),
    env: {
      RUBATO_PI_ROLE: "lead",
      RUBATO_PROMPTS_DIR: promptsDir,
      RUBATO_ROLE_PROMPT_MODULE: pathToFileURL(join(rubatoPi, "system-prompt.mjs")).href,
      RUBATO_ROLE_CONTRACT_MODULE: pathToFileURL(join(rubatoPi, "role-contract.mjs")).href,
    },
  });
  t.after(() => fixture.session.dispose());
  const prompts = [];
  fixture.session.agent.streamFunction = (_model, context) => {
    prompts.push(getCurrentSystemPrompt(context.messages));
    return complete(assistant("ok"));
  };
  await fixture.session.prompt("hello");
  assert.deepEqual(fixture.errors, []);
  const basePrompt = readFileSync(join(promptsDir, "base.pi.md"), "utf8").trim();
  assert.ok(prompts[0].includes(basePrompt));
  assert.match(prompts[0], /<Task_Management>/);
  assert.match(prompts[0], /STATIC_RULE_ONLY/);
});

for (const role of ["lead", "companion"]) {
  test(`${role}: the provider gets the current project files once per window or compaction`, async (t) => {
    const project = createInstructionProject(`project-refresh-${role}`);
    const manager = sdk.SessionManager.inMemory(project.cwd);
    const rubatoPi = resolve(sourceRoot, "../rubato-pi/src");
    const skills = join(project.agentDir, "skills");
    const skill = (name, description) => {
      const dir = join(skills, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nbody`);
    };
    skill("window-probe", "FIRST_DESCRIPTION");
    skill("removed-probe", "REMOVED_DESCRIPTION");
    const fixture = await createFixture({
      ...project, sessionManager: manager, noSkills: false,
      env: {
        RUBATO_PI_ROLE: role,
        RUBATO_PROMPTS_DIR: promptsDir,
        RUBATO_COMPANION_HOME: project.homeDir,
        RUBATO_COMPANION_SKILL_DIRS: JSON.stringify([skills]),
        RUBATO_ROLE_PROMPT_MODULE: pathToFileURL(join(rubatoPi, "system-prompt.mjs")).href,
        RUBATO_ROLE_CONTRACT_MODULE: pathToFileURL(join(rubatoPi, "role-contract.mjs")).href,
      },
    });
    t.after(() => fixture.session.dispose());
    const prompts = [];
    fixture.session.agent.streamFunction = (_model, context) => {
      prompts.push(getCurrentSystemPrompt(context.messages));
      return complete(assistant("ok"));
    };
    const ask = async () => {
      await fixture.session.prompt("지금 지침은?");
      assert.deepEqual(fixture.errors, []);
      return prompts.at(-1);
    };
    const agents = join(project.cwd, "AGENTS.md");
    const rule = join(project.cwd, ".claude/rules/static.md");
    const first = await ask();
    assert.match(first, /ROOT_AGENT_ONLY/);
    assert.match(first, /STATIC_RULE_ONLY/);
    assert.match(first, /FIRST_DESCRIPTION/);
    assert.match(first, /REMOVED_DESCRIPTION/);
    skill("window-probe", "SECOND_DESCRIPTION");
    skill("added-probe", "ADDED_DESCRIPTION");
    rmSync(join(skills, "removed-probe"), { recursive: true });
    writeFileSync(agents, "새 창의 지침");
    writeFileSync(rule, "---\nalwaysApply: true\n---\n새 창의 규칙");
    assert.equal(await ask(), first);
    manager.appendCompaction("window", manager.getLeafId(), 100, { source: WINDOW_SOURCE });
    const next = await ask();
    assert.match(next, /새 창의 지침/);
    assert.match(next, /새 창의 규칙/);
    assert.match(next, /SECOND_DESCRIPTION/);
    assert.match(next, /ADDED_DESCRIPTION/);
    assert.doesNotMatch(next, /FIRST_DESCRIPTION|REMOVED_DESCRIPTION/);
    assert.doesNotMatch(next, /ROOT_AGENT_ONLY|STATIC_RULE_ONLY/);

    rmSync(agents);
    rmSync(rule);
    rmSync(skills, { recursive: true });
    assert.equal(await ask(), next, "removing a section cannot change the warm prefix");
    manager.appendCompaction("summary", manager.getLeafId(), 100);
    const compacted = await ask();
    assert.doesNotMatch(compacted, /새 창의 지침|새 창의 규칙|SECOND_DESCRIPTION|ADDED_DESCRIPTION/);
    skill("after-summary", "SERVER_DESCRIPTION");
    writeFileSync(join(project.cwd, "CLAUDE.md"), "새로 추가한 지침");
    manager.appendMessage(assistant([{ ...SERVER_COMPACTION_BLOCK, raw: { content: null } }]));
    assert.equal(await ask(), compacted, "an unsuccessful server compaction is not a boundary");
    manager.appendMessage(assistant([{ ...SERVER_COMPACTION_BLOCK, raw: { content: "summary" } }]));
    const afterServer = await ask();
    assert.equal(afterServer.split("새로 추가한 지침").length, 2, "new context is not duplicated in static rules");
    assert.match(afterServer, /SERVER_DESCRIPTION/);
  });
}

test("a registered whole prompt refreshes only from its chosen file and stays standalone", async (t) => {
  const project = createInstructionProject("registered-prompt");
  const manager = sdk.SessionManager.inMemory(project.cwd);
  const file = join(project.homeDir, "custom.md");
  writeFileSync(file, "Original");
  await registerSessionPrompt(file, sessionPromptPlaces({ home: project.homeDir }));
  manager.appendCustomEntry(SYSTEM_PROMPT_REPLACEMENT_ENTRY_TYPE, { value: "Original", source: file });
  const fixture = await createFixture({
    ...project, sessionManager: manager, env: {
      RUBATO_PI_ROLE: "lead",
      RUBATO_ROLE_PROMPT_MODULE: new URL("../../../rubato-pi/src/system-prompt.mjs", import.meta.url).href,
      RUBATO_ROLE_CONTRACT_MODULE: new URL("../../../rubato-pi/src/role-contract.mjs", import.meta.url).href,
    },
  });
  t.after(() => fixture.session.dispose());
  const prompts = [];
  fixture.session.agent.streamFunction = (_model, context) => {
    prompts.push(getCurrentSystemPrompt(context.messages));
    return complete(assistant("ok"));
  };
  const ask = () => fixture.session.prompt("hello");
  await ask();
  writeFileSync(file, "---\nname: test\n---\nChanged");
  await ask();
  manager.appendCompaction("window", manager.getLeafId(), 100, { source: WINDOW_SOURCE });
  await ask();
  writeFileSync(file, "Later");
  await ask();
  manager.appendCompaction("summary", manager.getLeafId(), 100);
  await ask();
  rmSync(file);
  manager.appendCompaction("missing", manager.getLeafId(), 100);
  await ask();
  assert.deepEqual(fixture.errors, []);
  assert.deepEqual(prompts, ["Original", "Original", "Changed", "Changed", "Later", "Later"]);
});

test("a wake-started first run waits for before_run readiness before declaring its tools", async (t) => {
  // MCP attaches in the background after session_start and used to be awaited only on
  // before_agent_start. A reopened session whose first run was a wake sent its first
  // request without those tools, then added them one request later: two full misses.
  let release;
  const attached = new Promise((resolve) => { release = resolve; });
  const lateTool = {
    name: "late_tool",
    label: "Late tool",
    description: "Registered after an async attach.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  };
  const lateAttach = (pi) => {
    let attach = Promise.resolve();
    pi.on("session_start", () => {
      attach = attached.then(() => {
        pi.registerTool(lateTool);
        if (!pi.getActiveTools().includes("late_tool")) pi.setActiveTools([...pi.getActiveTools(), "late_tool"]);
      });
    });
    pi.on("before_run", async () => { await attach; });
  };
  const project = createInstructionProject("wake-tools");
  const fixture = await createFixture({
    ...project,
    sessionManager: sdk.SessionManager.inMemory(project.cwd),
    extraFactories: [{ name: "late-attach", factory: lateAttach }],
    tools: ["read", "todo", "late_tool"],
  });
  t.after(() => fixture.session.dispose());
  const toolLists = [];
  fixture.session.agent.streamFunction = (_model, context) => {
    toolLists.push(getCurrentTools(context.messages).map((tool) => tool.name));
    return complete(assistant("ok"));
  };

  setTimeout(() => release(), 20);
  await fixture.session.sendCustomMessage(
    { customType: "wake-fixture", content: "background job finished", display: false },
    { triggerTurn: true },
  );

  assert.deepEqual(fixture.errors, []);
  assert.equal(toolLists.length, 1);
  assert.ok(toolLists[0].includes("late_tool"), JSON.stringify(toolLists[0]));
});

test("a tool activated mid-session is declared after the history, not in the leading tool list", async (t) => {
  // The leading system message is the cached prefix. The composed-prompt projection used to
  // fold every later tool declaration into it, so one tool_search activation rewrote the
  // prefix ahead of the whole history even on lanes that load late tools natively.
  let api;
  const lateTool = {
    name: "late_tool",
    label: "Late tool",
    description: "Activated partway through the session.",
    // Stock renders snippets and guidelines of the selected tools into its base prompt.
    promptSnippet: "late_tool: LATE_SNIPPET_ONLY",
    promptGuidelines: ["LATE_GUIDELINE_ONLY"],
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  };
  const capture = (pi) => {
    api = pi;
    pi.registerTool(lateTool);
    pi.on("session_start", () => pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "late_tool")));
  };
  const project = createInstructionProject("late-tool-history");
  const rubatoPi = resolve(sourceRoot, "../rubato-pi/src");
  const fixture = await createFixture({
    ...project,
    sessionManager: sdk.SessionManager.inMemory(project.cwd),
    extraFactories: [{ name: "late-tool", factory: capture }],
    tools: ["read", "todo", "late_tool"],
    env: {
      RUBATO_PI_ROLE: "lead",
      RUBATO_PROMPTS_DIR: promptsDir,
      RUBATO_ROLE_PROMPT_MODULE: pathToFileURL(join(rubatoPi, "system-prompt.mjs")).href,
      RUBATO_ROLE_CONTRACT_MODULE: pathToFileURL(join(rubatoPi, "role-contract.mjs")).href,
    },
  });
  t.after(() => fixture.session.dispose());
  const requests = [];
  fixture.session.agent.streamFunction = (_model, context) => {
    requests.push(context.messages);
    return complete(assistant("ok"));
  };

  await fixture.session.prompt("hello");
  api.setActiveTools([...api.getActiveTools(), "late_tool"]);
  await fixture.session.prompt("again");

  assert.deepEqual(fixture.errors, []);
  assert.equal(requests.length, 2);
  const [first, second] = requests;
  const headTools = (messages) => (messages[0].toolsAdded ?? []).map((tool) => tool.name);
  assert.equal(first[0].role, "system");
  assert.ok(!headTools(first).includes("late_tool"), JSON.stringify(headTools(first)));
  assert.deepEqual(headTools(second), headTools(first));
  assert.equal(second[0].content, first[0].content);
  assert.ok(getCurrentTools(second).some((tool) => tool.name === "late_tool"));
  const declaration = second.findIndex((message, index) => index > 0
    && message.role === "system"
    && message.toolsAdded?.some((tool) => tool.name === "late_tool"));
  const againIndex = second.findIndex((message) => message.role === "user" && textOf(message).includes("again"));
  assert.ok(declaration > 0 && declaration < againIndex, `declaration ${declaration}, prompt ${againIndex}`);
  assert.equal(second[declaration].content, "");
});

test("freshly staged stock SDK consumes native root, static rule, nested AGENTS, and matching dynamic rule", async (t) => {
  const project = createInstructionProject("instructions-on");
  const fixture = await createFixture({
    ...project,
    sessionManager: sdk.SessionManager.inMemory(project.cwd),
  });
  t.after(() => fixture.session.dispose());
  const contexts = [];
  let call = 0;
  fixture.session.agent.streamFunction = (_model, context) => {
    contexts.push({
      systemPrompt: getCurrentSystemPrompt(context.messages),
      messages: structuredClone(context.messages),
      tools: getCurrentTools(context.messages).map((tool) => tool.name),
    });
    const response = call === 0
      ? assistant([{ type: "toolCall", id: "read-nested", name: "read", arguments: { path: project.target } }], "toolUse")
      : assistant("done");
    call += 1;
    return complete(response);
  };

  await fixture.session.prompt("Read the nested TypeScript file");
  assert.deepEqual(fixture.errors, []);
  assert.equal(contexts.length, 2);
  assert.match(contexts[0].systemPrompt, /ROOT_AGENT_ONLY/);
  assert.match(contexts[0].systemPrompt, /STATIC_RULE_ONLY/);
  assert.match(contexts[0].systemPrompt, /<Task_Management>/);
  assert.equal(contexts[0].systemPrompt.match(/ROOT_AGENT_ONLY/g)?.length, 1, "native root context is not re-added as a rule");
  assert.ok(contexts[0].tools.includes("todo"));

  const readResult = contexts[1].messages.find((message) => message.role === "toolResult" && message.toolCallId === "read-nested");
  assert.ok(readResult, JSON.stringify(contexts[1].messages));
  const readText = textOf(readResult);
  assert.match(readText, /export const value = 1/);
  assert.match(readText, /\[Directory Context: .*packages\/app\/AGENTS\.md\]/);
  assert.match(readText, /NESTED_AGENT_ONLY/);
  assert.match(readText, /DYNAMIC_RULE_ONLY/);
  assert.doesNotMatch(readText, /STATIC_RULE_ONLY/, "static rules are not duplicated in tool results");
  assert.doesNotMatch(readText, /ROOT_AGENT_ONLY/, "root AGENTS remains native prompt context only");

  writeFileSync(join(project.cwd, "packages/app/AGENTS.md"), "NESTED_AGENT_RELOADED\n");
  writeFileSync(join(project.cwd, ".cursor/rules/typescript.mdc"), "---\nglobs: ['**/*.ts']\n---\nDYNAMIC_RULE_RELOADED\n");
  await fixture.session.reload();
  const reloadedContexts = [];
  call = 0;
  fixture.session.agent.streamFunction = (_model, context) => {
    reloadedContexts.push({ systemPrompt: getCurrentSystemPrompt(context.messages), messages: structuredClone(context.messages) });
    const response = call === 0
      ? assistant([{ type: "toolCall", id: "read-reloaded", name: "read", arguments: { path: project.target } }], "toolUse")
      : assistant("reloaded done");
    call += 1;
    return complete(response);
  };
  await fixture.session.prompt("Read again after reload");
  const reloadedResult = reloadedContexts[1].messages.find((message) => message.role === "toolResult" && message.toolCallId === "read-reloaded");
  assert.match(textOf(reloadedResult), /NESTED_AGENT_RELOADED/);
  assert.match(textOf(reloadedResult), /DYNAMIC_RULE_RELOADED/);
});

test("a CLAUDE.md already in the system prompt, or an empty one, is never attached to a tool result", async (t) => {
  const project = createInstructionProject("native-claude");
  rmSync(join(project.cwd, "AGENTS.md"));
  writeFileSync(join(project.cwd, "CLAUDE.md"), "ROOT_CLAUDE_ONLY\n");
  mkdirSync(join(project.homeDir, ".claude"), { recursive: true });
  writeFileSync(join(project.homeDir, ".claude/CLAUDE.md"), "");
  const fixture = await createFixture({ ...project, sessionManager: sdk.SessionManager.inMemory(project.cwd) });
  t.after(() => fixture.session.dispose());
  const contexts = [];
  let call = 0;
  fixture.session.agent.streamFunction = (_model, context) => {
    contexts.push({ systemPrompt: getCurrentSystemPrompt(context.messages), messages: structuredClone(context.messages) });
    const response = call === 0
      ? assistant([{ type: "toolCall", id: "read-root", name: "read", arguments: { path: project.target } }], "toolUse")
      : assistant("done");
    call += 1;
    return complete(response);
  };

  await fixture.session.prompt("Read the file");
  assert.deepEqual(fixture.errors, []);
  assert.equal(contexts[0].systemPrompt.match(/ROOT_CLAUDE_ONLY/g)?.length, 1);
  const readText = textOf(contexts[1].messages.find((message) => message.toolCallId === "read-root"));
  assert.match(readText, /export const value = 1/);
  assert.doesNotMatch(readText, /ROOT_CLAUDE_ONLY/, "native CLAUDE.md stays in the system prompt only");
  assert.doesNotMatch(readText, /\.claude\/CLAUDE\.md/, "an empty file adds nothing");
});

test("stock extension flags turn nested and rule injection off without disabling native context or todo", async (t) => {
  const project = createInstructionProject("instructions-off");
  const fixture = await createFixture({
    ...project,
    flags: new Map([
      ["no-nested-agents", true],
      ["pi-rules-mode", "off"],
    ]),
    sessionManager: sdk.SessionManager.inMemory(project.cwd),
  });
  t.after(() => fixture.session.dispose());
  const contexts = [];
  let call = 0;
  fixture.session.agent.streamFunction = (_model, context) => {
    contexts.push({ systemPrompt: getCurrentSystemPrompt(context.messages), messages: structuredClone(context.messages) });
    const response = call === 0
      ? assistant([{ type: "toolCall", id: "read-disabled", name: "read", arguments: { path: project.target } }], "toolUse")
      : assistant("done");
    call += 1;
    return complete(response);
  };
  await fixture.session.prompt("Read with optional instruction features disabled");
  assert.match(contexts[0].systemPrompt, /ROOT_AGENT_ONLY/);
  assert.match(contexts[0].systemPrompt, /<Task_Management>/);
  assert.doesNotMatch(contexts[0].systemPrompt, /STATIC_RULE_ONLY/);
  const result = contexts[1].messages.find((message) => message.role === "toolResult" && message.toolCallId === "read-disabled");
  assert.doesNotMatch(textOf(result), /NESTED_AGENT_ONLY|DYNAMIC_RULE_ONLY/);
});

test("todo tool persists senpi.todo-state and restores exact phase state after stock reload", async (t) => {
  const cwd = join(scratch, "todo-project");
  const agentDir = join(scratch, "todo-agent");
  const homeDir = join(scratch, "todo-home");
  const sessionDir = join(scratch, "todo-sessions");
  for (const path of [cwd, agentDir, homeDir, sessionDir]) mkdirSync(path, { recursive: true });
  writeFileSync(join(cwd, "package.json"), "{}\n");
  const manager = sdk.SessionManager.create(cwd, sessionDir, { id: "prompt-rules-todo" });
  const fixture = await createFixture({ cwd, agentDir, homeDir, sessionManager: manager, tools: ["todo"] });
  t.after(() => fixture.session.dispose());
  const contexts = [];
  let call = 0;
  fixture.session.agent.streamFunction = (_model, context) => {
    contexts.push({ systemPrompt: getCurrentSystemPrompt(context.messages), messages: structuredClone(context.messages) });
    const responses = [
      assistant([{ type: "toolCall", id: "todo-init", name: "todo", arguments: {
        op: "init",
        list: [{ phase: "Build", items: ["Inspect contract", "Verify runtime"] }],
      } }], "toolUse"),
      assistant([{ type: "toolCall", id: "todo-done", name: "todo", arguments: {
        op: "done",
        task: "Inspect contract",
      } }], "toolUse"),
      assistant("todo complete"),
    ];
    const response = responses[call];
    call += 1;
    return complete(response);
  };
  await fixture.session.prompt("Track and perform two steps");
  assert.equal(contexts.length, 3);
  assert.match(contexts[0].systemPrompt, /<Task_Management>/);
  const stateEntries = manager.getBranch().filter((entry) => entry.type === "custom" && entry.customType === "senpi.todo-state");
  assert.equal(stateEntries.length, 2);
  assert.deepEqual(stateEntries.at(-1).data.phases, [{
    name: "Build",
    tasks: [
      { content: "Inspect contract", status: "completed" },
      { content: "Verify runtime", status: "in_progress" },
    ],
  }]);
  assert.ok(manager.getSessionFile() && existsSync(manager.getSessionFile()), "completed provider turn persisted the session file");

  const entriesBeforeView = manager.getBranch().length;
  await fixture.session.reload();
  const todoTool = fixture.session.agent.state.tools.find((tool) => tool.name === "todo");
  assert.ok(todoTool, "todo remains active after stock extension reload");
  const view = await todoTool.execute("todo-view-after-reload", { op: "view" });
  assert.deepEqual(view.details.phases, stateEntries.at(-1).data.phases);
  assert.match(textOf(view), /Verify runtime \[in_progress\]/);
  assert.equal(manager.getBranch().length, entriesBeforeView, "view is read-only and appends no state entry");
});

test("a restart does not attach a folder's AGENTS.md or a dynamic rule again while its text is still in this window", async () => {
  const { createInstructionExtension } = await import("./instructions.mjs");
  const project = createInstructionProject("restart-dedupe");
  let branch = [];
  const handlers = () => {
    const found = {};
    createInstructionExtension({ settingsManager: {}, env: { HOME: project.cwd } })({
      on: (name, handler) => { found[name] = handler; }, registerFlag() {}, registerCommand() {}, getFlag: () => undefined,
    });
    return found;
  };
  const ctx = { cwd: project.cwd, sessionManager: { getSessionId: () => "s", getBranch: () => branch } };
  const read = (id) => ({ toolCallId: id, toolName: "read", input: { path: project.target }, content: [{ type: "text", text: "export const value = 1;" }] });
  const recordRead = async (live, id) => {
    const result = await live.tool_result(read(id), ctx);
    branch.push({ type: "message", message: { role: "toolResult", toolCallId: id, toolName: "read", isError: false, content: result?.content ?? read(id).content } });
    return textOf({ content: result?.content ?? [] });
  };

  const first = await recordRead(handlers(), "r1");
  assert.match(first, /NESTED_AGENT_ONLY/);
  assert.match(first, /DYNAMIC_RULE_ONLY/);

  const restarted = handlers();
  restarted.session_start({}, ctx);
  assert.equal(await restarted.tool_result(read("r2"), ctx), undefined, "already in this window: nothing attached again");

  writeFileSync(join(project.cwd, "packages/app/AGENTS.md"), "NESTED_AGENT_EDITED\n");
  const edited = handlers();
  edited.session_start({}, ctx);
  const again = textOf({ content: (await edited.tool_result(read("r3"), ctx))?.content ?? [] });
  assert.match(again, /NESTED_AGENT_EDITED/, "an edited AGENTS.md is attached again");
  assert.doesNotMatch(again, /DYNAMIC_RULE_ONLY/, "the unchanged rule is not");

  branch = [...branch, { type: "compaction", id: "cut" }];
  const compacted = handlers();
  compacted.session_start({}, ctx);
  assert.match(textOf({ content: (await compacted.tool_result(read("r4"), ctx))?.content ?? [] }), /DYNAMIC_RULE_ONLY/, "after a compaction the text is gone, so it is attached again");
});

test("companion role skips global coding-agent user rules and todo injection while lead keeps them", async () => {
  const { createPromptRulesExtensionFactories } = await import("./index.mjs");
  const project = createInstructionProject("companion-hygiene");
  mkdirSync(join(project.homeDir, ".claude"), { recursive: true });
  writeFileSync(join(project.homeDir, ".claude/CLAUDE.md"), "USER_CLAUDE_CODING_RULE\n");
  mkdirSync(join(project.homeDir, ".config/opencode"), { recursive: true });
  writeFileSync(join(project.homeDir, ".config/opencode/AGENTS.md"), "USER_OPENCODE_CODING_RULE\n");
  mkdirSync(join(project.homeDir, ".claude/rules"), { recursive: true });
  writeFileSync(join(project.homeDir, ".claude/rules/ts.md"), "---\nglobs: \"**/*.ts\"\n---\nUSER_DYNAMIC_TS_RULE\n");

  const runRole = async (role) => {
    const handlers = { system_prompt: [], tool_result: [] };
    const tools = [];
    const env = { HOME: project.homeDir, ...(role ? { RUBATO_PI_ROLE: role } : {}) };
    const factories = createPromptRulesExtensionFactories({
      settingsManager: {},
      env,
      includeElapsedTime: false,
      includeBrokenEnv: false,
    }).filter((entry) => entry.name === "rubato-prompt-rules" || entry.name === "rubato-todo");
    for (const entry of factories) {
      entry.factory({
        on(name, fn) { if (handlers[name]) handlers[name].push(fn); },
        registerTool(tool) { tools.push(tool.name); },
        registerFlag() {},
        registerCommand() {},
        getFlag: () => undefined,
        appendEntry() {},
      });
    }
    const ctx = { cwd: project.cwd, sessionManager: { getSessionId: () => `s-${role ?? "lead"}`, getBranch: () => [] } };
    let systemPrompt = "BASE_PROMPT";
    for (const fn of handlers.system_prompt) {
      const res = await fn({ systemPrompt }, ctx);
      if (res?.systemPrompt) systemPrompt = res.systemPrompt;
    }
    let readText = "";
    for (const fn of handlers.tool_result) {
      const res = await fn({
        toolCallId: "read-1",
        toolName: "read",
        input: { path: project.target },
        content: [{ type: "text", text: "export const x = 1;" }],
      }, ctx);
      if (res?.content) readText += textOf(res);
    }
    return { tools, systemPrompt, readText };
  };

  const companion = await runRole("companion");
  assert.deepEqual(companion.tools, [], "companion does not register todo tool");
  assert.doesNotMatch(companion.systemPrompt, /<Task_Management>/, "companion does not receive <Task_Management>");
  assert.doesNotMatch(companion.systemPrompt, /USER_CLAUDE_CODING_RULE|USER_OPENCODE_CODING_RULE/, "companion skips global user rules in system prompt");
  assert.doesNotMatch(companion.readText, /USER_DYNAMIC_TS_RULE|USER_CLAUDE_CODING_RULE|USER_OPENCODE_CODING_RULE/, "companion skips global user rules in tool results");

  const lead = await runRole("lead");
  assert.deepEqual(lead.tools, ["todo"], "lead keeps todo tool");
  assert.match(lead.systemPrompt, /<Task_Management>/, "lead keeps <Task_Management>");
  assert.match(lead.systemPrompt, /USER_CLAUDE_CODING_RULE/, "lead keeps ~/.claude/CLAUDE.md");
  assert.match(lead.systemPrompt, /USER_OPENCODE_CODING_RULE/, "lead keeps ~/.config/opencode/AGENTS.md");
  assert.match(lead.readText, /USER_DYNAMIC_TS_RULE/, "lead keeps dynamic user rules");
});
