import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { catalogSlugs } from "../../../packages/model-core/src/product-model-catalog.mjs";
import { createMcpProducerRegistry } from "../../pi-runtime/features/mcp-producers/registry.mjs";
import { createMcpService } from "../../pi-runtime/features/mcp/service.mjs";
import { readAllocation, TOOL_SEATS } from "../../pi-runtime/features/session-link/agent-allocation.mjs";
import { createEffortSettings } from "../../t3-integration/src/auth/effort.mjs";
import { createAuthService } from "../../t3-integration/src/auth/service.mjs";
import { createMemoryService, handleMemoryRequest } from "../../t3-integration/src/memory/service.mjs";
import { hashContent } from "../../companion/proposal-store.mjs";
import { SKILL_PROPOSAL_VERSION } from "../../t3-integration/src/memory/skill-proposals.mjs";
import { createPromptsService, handlePromptsRequest } from "../../t3-integration/src/prompts/service.mjs";
import { createContext } from "./context.mjs";
import { catalog, control } from "./index.mjs";
import { domains } from "./workflow.mjs";
import { registerUserMcpServers } from "./workflow-mcp.mjs";

const [primary, fallback] = catalogSlugs();
const { models, prompts, presets, proposals, skills, mcp } = domains;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "rubato-workflow-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, ".rubato");
  const env = { HOME: root, USERPROFILE: root, PATH: process.env.PATH, RUBATO_HOME: home };
  mkdirSync(home);
  return createContext({ home, cwd: root, env });
}

test("control publishes the workflow catalog and keeps MCP credentials and skill text secrets out of responses", async t => {
  const { home, cwd, env } = fixture(t);
  const opts = { home, cwd, env: { ...env, FIXTURE_SECRET: "fixture-opaque-value" } };
  for (const [name, domain] of Object.entries(domains)) assert.deepEqual(catalog()[name].operations, domain.operations);
  const saved = await control({ action: "change", domain: "mcp", operation: "set", input: {
    name: "demo", config: { enabled: false, command: "example", env: { CUSTOM: { $env: "FIXTURE_SECRET" } } },
  } }, opts);
  const listed = await control({ action: "show", domain: "mcp" }, opts);
  assert.equal(listed.values[0].name, "demo");
  const folder = join(cwd, ".agents", "skills", "demo");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `---\nname: demo\ndescription: Demo\n---\napiKey=${opts.env.FIXTURE_SECRET}\n`);
  const skill = await control({ action: "show", domain: "skills", input: { name: "demo" } }, opts);
  assert.match(skill.values.text, /redacted/);
  assert.equal(JSON.stringify([saved, listed, skill]).includes(opts.env.FIXTURE_SECRET), false);
});

test("role patches keep notes and both legacy computer-use tiers edit only the desktop pool", async t => {
  const ctx = fixture(t);
  const { choices } = await models.show(ctx, { section: "allocation" });
  assert.ok(choices.models.includes(primary));
  const rules = [{ kind: "note", text: "Prefer local testing" }];
  await models.change(ctx, "allocation", { seats: { leadMain: { models: [primary] } }, rules, considerQuota: true });
  await models.change(ctx, "allocation", { seats: { workerMain: { models: [primary] } } });
  const [computerUsePool] = TOOL_SEATS.computer_use;
  for (const tier of [undefined, ...choices.workerTiers]) {
    await models.change(ctx, "computer-use", { ...(tier && { tier }), models: [{ model: fallback, effort: "high" }] });
    const { values } = await models.show(ctx, { section: "computerUse" });
    assert.deepEqual(values.resolved[computerUsePool].models, [{ model: fallback, effort: "high" }]);
    assert.equal(values.resolved.workerMain.models[0].model, primary);
    assert.equal(typeof values.computerUse.supported, "boolean");
  }
  const { stored } = readAllocation({ env: ctx.env });
  assert.deepEqual(stored.rules, rules);
  assert.equal(stored.considerQuota, true);
  assert.equal(stored.seats.leadMain.models[0].model, primary);
  assert.equal(stored.seats.leadLight, null);
  for (const seats of [{ unknown: null }, { owner: { models: [primary, primary] } },
    { leadMain: { models: [{ model: primary, effort: "impossible" }] } }]) {
    await assert.rejects(models.change(ctx, "allocation", { seats }));
  }
  assert.deepEqual(readAllocation({ env: ctx.env }).stored, stored);
  await models.change(ctx, "allocation", { reset: true });
  assert.equal(readAllocation({ env: ctx.env }).stored, null);
});

test("the local library has no role to configure and leaves legacy settings alone", async t => {
  const ctx = fixture(t);
  const legacy = join(ctx.home, "guide.json");
  writeFileSync(legacy, "legacy");
  assert.equal(Object.hasOwn(catalog().models.operations, "guide"), false);
  await assert.rejects(models.show(ctx, { section: "guide" }), /Choose/);
  await assert.rejects(control({ action: "change", domain: "models", operation: "guide" }, ctx), /supported operations/);
  assert.equal(readFileSync(legacy, "utf8"), "legacy");
});

test("thinking changes pass through the effort settings manager and clear individual overrides", async t => {
  const ctx = fixture(t);
  let level;
  const overrides = {};
  const effort = createEffortSettings({ env: ctx.env, settingsManager: async () => ({
    getDefaultThinkingLevel: () => level, getAllModelThinkingLevels: () => overrides,
    setDefaultThinkingLevel: value => { level = value; },
    setModelThinkingLevel: (provider, id, value) => { overrides[`${provider}/${id}`] = value; },
    removeModelThinkingLevel: (provider, id) => { delete overrides[`${provider}/${id}`]; },
    flush: async () => {},
  }) });
  const auth = createAuthService({ env: ctx.env, effort });
  ctx.request = (path, { body }) => auth.handle(path.split("/").at(-1), body);
  const read = async () => (await models.show(ctx, { section: "thinking" })).values.thinking;
  await models.change(ctx, "thinking", { defaultLevel: "medium" });
  await models.change(ctx, "thinking", { model: primary, level: "high" });
  assert.deepEqual(await read(), { defaultLevel: "medium", models: { [primary]: "high" } });
  await models.change(ctx, "thinking", { model: primary, level: null });
  assert.deepEqual((await read()).models, {});
  await assert.rejects(models.change(ctx, "thinking", { defaultLevel: "invalid" }));
});

test("titles and dream use distinct JSONC ladders and the live memory reader", async t => {
  const ctx = fixture(t);
  const title = [{ model: primary, reasoning: "low" }];
  const dream = [{ model: fallback, reasoning: "high" }];
  await models.change(ctx, "title", { models: title, language: "ko" });
  await models.change(ctx, "dream", { models: dream });
  const result = await models.show(ctx, { section: "title" });
  assert.deepEqual(result.values.title.models, title);
  assert.equal(result.values.title.language, "ko");
  assert.deepEqual((await models.show(ctx, { section: "dream" })).values.dream.models, dream);
  await models.change(ctx, "title", { models: null });
  assert.equal((await models.show(ctx, { section: "title" })).values.title.custom, false);
});

test("control and standalone CLI share the Dream switch and confirmed private-to-shared move", async t => {
  const { home, env, cwd } = fixture(t);
  env.RUBATO_MEMORY_HOME = join(cwd, "isolated-memory");
  const cli = fileURLToPath(new URL("../rubato-control.mjs", import.meta.url));
  const show = view => JSON.parse(execFileSync(process.execPath, [cli, "show", "memory", "--stdin"],
    { input: JSON.stringify({ view }), env, cwd, encoding: "utf8" })).values;
  const change = (operation, input, opts) => control({ action: "change", domain: "memory", operation, input },
    { home, env, cwd, ...opts });
  assert.equal(show("dream-center").selfImprovementEnabled, true);
  await change("config", { selfImprovementEnabled: false });
  assert.equal(show("dream-center").selfImprovementEnabled, false);
  await change("config", { selfImprovementEnabled: true });
  env.RUBATO_DISABLE_SKILL_PROPOSALS = "1";
  assert.equal(show("dream-center").selfImprovementEnabled, false);
  assert.equal(show("dream-center").selfImprovementDisabledByEnv, true);
  const dir = join(home, "companion", "memory", "areas");
  mkdirSync(dir, { recursive: true });
  const selection = "Ask before publishing.";
  writeFileSync(join(dir, "work.md"), `# Work\n${selection}\nPrivate: only for Segno.\n`);
  const target = () => {
    const { id, pages: [{ path, revision }] } = show("me-pages").companions[0];
    return { companionId: id, path, revision };
  };
  const input = { ...target(), selection };
  await assert.rejects(change("me-share", input));
  const scoped = { env: { ...env, RUBATO_PI_ROLE: "companion" } };
  await assert.rejects(change("me-share", { ...input, confirmed: true }, scoped), /Only the user/);
  await change("me-share", { ...input, confirmed: true }, { ...scoped,
    getBranch: () => [{ type: "message", message: { role: "user", content: "이 규칙을 모든 프로젝트에 적용해." } }] });
  const shared = show("user-view");
  assert.equal(shared.count, 1);
  assert.deepEqual(shared.topics[0].items[0].conclusion, [selection]);
  assert.doesNotMatch(JSON.stringify(shared), /only for Segno/);
  await change("me-edit", { ...target(), text: "# Work\nUpdated" });
  await change("me-edit", { ...target(), text: null });
  assert.equal(show("me-pages").companions[0].pages.length, 0);
  const calls = [];
  for (const kind of ["user", "companion", "docs"]) {
    const body = { kind, ...(kind === "user" ? {} : { companionId: "segno" }) };
    await change("dream-now", body, { request: (path, request) => { calls.push([path, request]); return { ok: true }; } });
    assert.deepEqual(calls.at(-1), ["/rubato/memory/dream-now", { method: "POST", body }]);
  }
});

test("prompt actions reach the real HTTP handler, sync edits and restore default lead text", async t => {
  const ctx = fixture(t);
  let synced = 0;
  const service = createPromptsService({ env: ctx.env, home: ctx.cwd, syncAgy: async () => { synced++; } });
  ctx.request = async (path, { method, body }) => {
    const response = await handlePromptsRequest(service, new Request(`http://localhost${path}`, { method, body: JSON.stringify(body) }));
    if (!response.ok) throw new Error("Invalid prompt");
    return response.json();
  };
  await prompts.change(ctx, "save-agents", { text: "Test first." });
  await prompts.change(ctx, "save-lead", { text: "Custom lead." });
  assert.equal((await prompts.show(ctx, { target: "agents" })).values.text, "Test first.");
  assert.equal((await prompts.show(ctx)).values.lead.text, "Custom lead.");
  await assert.rejects(prompts.change(ctx, "save-lead", { text: "" }));
  await prompts.change(ctx, "reset-lead", {});
  const { values } = await prompts.show(ctx, { target: "lead" });
  assert.equal(values.text, values.defaultText);
  assert.equal(synced, 3);
});

test("named presets round trip through the config schema and preserve sibling settings and comments", async t => {
  const ctx = fixture(t);
  const path = join(ctx.home, "rubato.jsonc");
  writeFileSync(path, '{\n // preserve\n "language":"ko"\n}');
  const definition = { description: "Review", model: primary, prompt: "Inspect the diff." };
  await presets.change(ctx, "set", { name: "review", definition });
  assert.deepEqual((await presets.show(ctx)).values.review, definition);
  await assert.rejects(presets.change(ctx, "set", { name: "bad", definition: { temperature: 42 } }));
  await presets.change(ctx, "remove", { name: "review" });
  assert.deepEqual((await presets.show(ctx)).values, {});
  assert.match(readFileSync(path, "utf8"), /preserve[\s\S]*language/);
});

test("proposal diff, approval, skill lookup and rejection use the same installed skill directory", async t => {
  const ctx = fixture(t);
  const folder = join(ctx.home, "memory", "skill-proposals");
  mkdirSync(folder, { recursive: true });
  const draftContent = "---\nname: fixture-skill\ndescription: User test\n---\n\nCheck first.\n";
  const seed = proposalFixture(ctx);
  for (const id of ["proposal-a", "proposal-b"]) seed(id, { details: { draft: draftContent } });
  const memory = createMemoryService({ env: ctx.env, skillProposals: {
    agentsSkillsDir: join(ctx.cwd, ".agents", "skills"), allowBundledProposals: false, syncAgySkills: async () => {},
  } });
  ctx.request = (path, { body }) => memory.handle(path.split("/").at(-1), body);
  assert.equal((await proposals.show(ctx)).values.pendingCount, 2);
  const id = "proposal-a";
  assert.equal((await proposals.show(ctx, { id })).values.draftContent, draftContent);
  const applied = await proposals.change(ctx, "approve", { id });
  assert.equal(applied.status, "approved");
  assert.equal(applied.decision.agySync, "synced");
  await assert.rejects(proposals.change(ctx, "approve", { id }), /no longer/);
  assert.equal((await proposals.change(ctx, "reject", { id: "proposal-b", reason: "duplicate" })).status, "rejected");
  assert.equal((await proposals.show(ctx, { status: "pending" })).values.pendingCount, 0);
  assert.ok((await skills.show(ctx)).choices.name.includes("fixture-skill"));
  assert.equal((await skills.show(ctx, { name: "fixture-skill" })).values.text, draftContent);
  await assert.rejects(skills.show(ctx, { name: "../../rubato" }), /Unknown skill/);
});

function proposalFixture(ctx) {
  const dir = join(ctx.env.RUBATO_MEMORY_HOME ?? join(ctx.home, 'memory'), 'skill-proposals');
  mkdirSync(dir, { recursive: true });
  ctx.env.RUBATO_ENVIRONMENT_ID = 'test';
  return (id, patch = {}) => {
    const value = {
      id, version: SKILL_PROPOSAL_VERSION, revision: 3, skillName: 'fixture-skill',
      state: 'ready_for_user', kind: 'skill', operation: 'create', fingerprint: id, createdAt: new Date().toISOString(),
      origin: { environment: ctx.env.RUBATO_ENVIRONMENT_ID, store: 'local', workspacePath: realpathSync(ctx.cwd), runIds: ['run'], evidenceRefs: ['one'] },
      target: { type: 'user-skill', owner: 'user', stableId: 'fixture-skill', baseRevision: null, relevantHashes: {}, checkSpec: 'Keep records.' },
      brief: { locale: 'en', action: 'Check for duplicates.', effect: 'No duplicate entries.', scope: 'Invoices.', problem: 'Duplicated bills.' },
      details: { change: 'Send once.', draft: 'A technical note.', guarantees: 'Keep records.', evidenceRefs: ['one'] },
      review: { reviewer: 'engine', verdict: 'ready_for_user' }, action: {}, decision: {}, publication: { revision: 1 },
      evidence: [{ sessionId: 'one', excerpt: 'Verified', kind: 'verifier_pass' }], ...patch,
    };
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(value));
    return value;
  };
}

test('published improvements round-trip through control, HTTP and standalone CLI without surfacing silent records', async t => {
  const ctx = fixture(t);
  ctx.env.RUBATO_MEMORY_HOME = join(ctx.cwd, 'isolated');
  const seed = proposalFixture(ctx);
  for (const state of ['drafted', 'reviewing', 'auto_resolved', 'auto_dismissed']) seed(state, { state, publication: {} });
  const relevantHashes = { 'invoice.js': hashContent('bill();') };
  writeFileSync(join(ctx.cwd, 'invoice.js'), 'bill();');
  const target = { type: 'workspace', owner: 'user', stableId: 'fixture-skill', checkSpec: 'One bill per order.',
    relevantHashes, baseRevision: hashContent(JSON.stringify(relevantHashes)) };
  const visible = seed('eligible', { kind: 'structural', operation: 'note', target });
  seed('internal', { kind: 'structural', operation: 'note', target: { ...target, type: 'rubato-internal', owner: 'author' } });
  ctx.env.RUBATO_SKILL_AUTHOR_MODE = '0';
  const calls = [];
  const memory = createMemoryService({ env: ctx.env, skillProposals: { lead: {
    stage: async cwd => { calls.push(cwd); return { sessionId: 'one-lead' }; },
    start: async (_, cwd, message) => { calls.push(message); assert.equal(cwd, visible.origin.workspacePath); },
  } } });
  const request = async (path, { body }) => {
    const res = await handleMemoryRequest(memory, new Request(`http://localhost${path}`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const answer = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${answer.error.code}`);
    return answer;
  };
  const change = (operation, input) => control({ action: 'change', domain: 'proposals', operation, input }, { ...ctx, request });
  const cli = (operation, input) => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(new URL('../rubato-control.mjs', import.meta.url)), ...operation.split(' '), '--stdin'],
    { env: ctx.env, cwd: ctx.cwd, input: JSON.stringify(input), encoding: 'utf8' }));
  const list = cli('show proposals', {}).values;
  assert.deepEqual(list.proposals.map(p => p.id), [visible.id]);
  for (const field of ['kind', 'origin', 'state', 'brief', 'review', 'action', 'evidence', 'target', 'details']) {
    assert.deepEqual(list.proposals[0][field], visible[field]);
  }
  for (const name of ['show', 'diff', 'reject', 'approve', 'dispatch', 'mark-fixed']) {
    await assert.rejects(request(`/rubato/memory/skill-proposal-${name}`, { body: { id: 'reviewing' } }), /404/);
  }
  await assert.rejects(change('dispatch', { id: 'internal' }), /403/);
  const input = { id: visible.id, revision: visible.revision, requestId: 'confirmed-1' };
  await assert.rejects(change('dispatch', { ...input, revision: 1 }), /409/);
  const { result } = await change('dispatch', input);
  assert.equal(result.state, 'in_progress');
  assert.equal(result.action.requestId, input.requestId);
  assert.equal(result.action.sessionId, 'one-lead');
  assert.equal(cli('change proposals dispatch', input).result.action.sessionId, 'one-lead');
  assert.equal(calls.length, 2);
  assert.equal(calls[0], visible.origin.workspacePath);
  assert.ok(calls[1].includes(visible.brief.action) && calls[1].includes(visible.target.checkSpec));
  assert.equal(cli('show proposals', { status: 'in_progress' }).values.proposals[0].id, visible.id);
  assert.equal(cli('change proposals mark-fixed', { id: visible.id, revision: result.revision }).result.decision.kind, 'fixed');
  assert.equal((await request('/rubato/memory/skill-proposal-show', { body: { id: visible.id } })).state, 'approved');
  seed('decline');
  assert.equal(cli('change proposals reject', { id: 'decline', reason: 'Already covered' }).result.decision.reason, 'Already covered');
  const draft = '---\nname: fixture-skill\ndescription: Check bills\n---\nCheck for an existing receipt before sending.\n';
  seed('apply', { details: { draft } });
  const applied = cli('change proposals approve', { id: 'apply', revision: 3 }).result;
  assert.equal(applied.state, 'approved');
  assert.equal(applied.decision.kind, 'applied');
  assert.equal(readFileSync(applied.appliedPath, 'utf8'), draft);
  assert.equal(applied.decision.agySync, applied.syncedAgy ? 'synced' : 'failed');
});

test("MCP declarations survive toggles, never echo private arguments or env, and launch a real fixture server", async t => {
  const ctx = fixture(t);
  const name = "fixture";
  const config = {
    command: process.execPath, args: [fileURLToPath(new URL("../../pi-runtime/features/mcp/fake-server.mjs", import.meta.url)), "private-arg"],
    env: { HOME: ctx.cwd, RUBATO_MCP_TEST_MARKER: join(ctx.cwd, "marker"), TEST: "private-value" },
  };
  const saved = await mcp.change(ctx, "set", { name, config });
  assert.doesNotMatch(JSON.stringify([saved, await mcp.show(ctx)]), /private-arg|private-value/);
  if (process.platform !== "win32") assert.equal(statSync(join(ctx.home, "mcp.json")).mode & 0o777, 0o600);
  await assert.rejects(mcp.change(ctx, "set", { name, config: { command: "a", args: [123] } }));
  await mcp.change(ctx, "enabled", { name, enabled: false });
  const registry = createMcpProducerRegistry({ registrationCwd: ctx.cwd });
  registerUserMcpServers(registry, ctx);
  assert.equal(registry.list().length, 0);
  await mcp.change(ctx, "enabled", { name, enabled: true });
  assert.deepEqual(registerUserMcpServers(registry, ctx).failed, []);
  const service = createMcpService({ servers: registry, agentDir: ctx.home });
  try { assert.ok((await service.start()).some(tool => tool.mcpServerName === name)); }
  finally { await service.close(); }
  await mcp.change(ctx, "remove", { name });
  assert.deepEqual((await mcp.show(ctx)).values, []);
});
