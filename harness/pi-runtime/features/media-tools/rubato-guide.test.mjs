import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { RUBATO_GUIDE, registerRubatoGuideTool } from "./src/guide/index.mjs";
import {
	DEFAULT_GUIDE_TIMEOUT_MS,
	GUIDE_DOC_PATH,
	buildGuideSystemPrompt,
	resolveDefaultGuideModel,
	runRubatoGuide,
} from "./src/guide/rubato-guide-run.mjs";
import { providerToolIds } from "../../../t3-integration/src/auth/provider-tools.mjs";
import { inspectGuide } from "./src/guide/diagnostics.mjs";
import { writeGuideSettings } from "./src/guide/guide-config.mjs";
import { allocationPath, defaultAllocation } from "../session-link/agent-allocation.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { loadPiFeatures } from "../../feature-catalog.mjs";
import { CANDIDATE_FEATURE_NAMES } from "../rubato-components/candidate-main.mjs";
import { catalog as installedCatalog, control } from "../../../scripts/control/index.mjs";

const fixture = (t) => {
	const HOME = mkdtempSync(join(tmpdir(), "rubato-guide-auth-"));
	t.after(() => rmSync(HOME, { recursive: true, force: true }));
	const agent = join(HOME, ".rubato-pi", "agent");
	mkdirSync(agent, { recursive: true });
	mkdirSync(join(HOME, ".rubato"));
	return { HOME, PI_CODING_AGENT_DIR: agent, PATH: process.env.PATH, PI_OFFLINE: "1", RUBATO_SPEED_INDEX: "0" };
};

const catalog = () => ({
	skills: { description: "Installed skills", operations: {} },
	fixture: { description: "Fixture status", operations: { enable: "Enable the fixture" } },
});

test("canonical rubato-guide.md exists and is embedded in the guide system prompt", () => {
	assert.ok(existsSync(GUIDE_DOC_PATH), "rubato-guide.md must exist");
	const prompt = buildGuideSystemPrompt({ platform: "win32", catalog: catalog() });
	assert.match(prompt, /Browser agent/);
	assert.match(prompt, /Getting started/);
	assert.match(prompt, /Never print or echo secrets/);
	assert.match(prompt, /OS: win32/);
	assert.match(prompt, /Enable the fixture/);
	assert.doesNotMatch(prompt, /grep|Harness root|5-item|Aside on Windows/);
});

test("uses the connected Primary pool, skipping disabled and stale providers, then connected defaults", (t) => {
	const env = fixture(t);
	assert.equal(resolveDefaultGuideModel(env), null);
	writeFileSync(join(env.PI_CODING_AGENT_DIR, "auth.json"), JSON.stringify({
		"openai-codex": { accounts: [{ type: "oauth", access: "fixture" }] },
		xai: { access: "fixture" },
	}));
	const primary = defaultAllocation(new Set(["openai-codex"])).seats.leadMain.models[0].model;
	assert.equal(resolveDefaultGuideModel(env), primary);
	writeFileSync(allocationPath(env), JSON.stringify({
		seats: { leadMain: { models: ["missing/custom", "xai/custom"] }, leadLight: { models: ["xai/light"] } },
	}));
	assert.equal(resolveDefaultGuideModel(env), "xai/custom");
	writeFileSync(join(env.HOME, ".rubato/rubato.jsonc"), '{"providers":{"disabled":["xai"]}}');
	assert.equal(resolveDefaultGuideModel(env), primary);
});

test("dispatcher fails closed on mutations, hidden input, paths, noncatalog domains and credential-bearing errors", async () => {
	const calls = [];
	const api = { catalog, control: async (query) => { calls.push(query); throw new Error("private-canary"); } };
	for (const query of [
		{ action: "change", domain: "fixture", operation: "enable" },
		{ action: "show", domain: "fixture", input: { $file: "auth.json" } },
		{ action: "show", domain: "skills", name: "../auth" },
		{ action: "show", domain: "__proto__" },
		{ action: "doctor", path: "/rubato/auth" },
	]) assert.ok((await inspectGuide(query, api)).error);
	assert.equal(calls.length, 0);
	const status = await inspectGuide({ action: "doctor" }, api);
	assert.doesNotMatch(status.error, /private-canary/);
	assert.deepEqual(calls, [{ action: "doctor" }]);
});

test("Guide allows status views only within their domain and never forwards arbitrary memory inputs", async (t) => {
	const routes = [];
	const api = { catalog: installedCatalog, control };
	const opts = { env: fixture(t), request: async (path) => {
		routes.push(path);
		return { ready: true };
	} };
	const show = (domain, view, extra) => inspectGuide({ action: "show", domain, view, ...extra }, api, opts);
	assert.equal((await show("memory", "status")).values.ready, true);
	assert.equal((await show("app", "update-status")).values.ready, true);
	for (const query of [
		["memory", "self"], ["memory", "user-view"], ["app", "restart-now"],
		["memory", "update-status"], ["app", "status"], ["skills", "version"],
		["memory", "status", { name: "skill" }], ["memory", "status", { input: { path: "/private" } }],
	]) assert.ok((await show(...query)).error);
	assert.ok((await inspectGuide({ action: "doctor", view: "status" }, api, opts)).error);
	assert.deepEqual(routes, ["/rubato/memory/status", "/rubato/app/update-status"]);
});

test("Guide checks each first-run tool through the read-only auth route", async (t) => {
	const routes = [];
	const opts = { env: fixture(t), request: async (path) => { routes.push(path); return { ready: true }; } };
	const show = (view) => inspectGuide({ action: "show", domain: "auth", view }, { catalog: installedCatalog, control }, opts);
	for (const provider of providerToolIds) assert.equal((await show(provider)).values.ready, true);
	assert.ok((await show("install-provider")).error);
	assert.deepEqual(routes, providerToolIds.map((id) => "/rubato/auth/provider-status?provider=" + id));
});

test("only selects a resolvable AGY account and redacts questions, replies and failures", async (t) => {
	const env = fixture(t);
	env.RUBATO_T3_STATE_DIR = env.HOME;
	const settings = join(env.HOME, "settings.json");
	const account = { enabled: true, driver: "antigravity", config: { binaryPath: process.execPath } };
	writeFileSync(settings, JSON.stringify({ providerInstances: { main: account } }));
	assert.equal(resolveDefaultGuideModel(env), null);
	account.environment = [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }];
	writeFileSync(settings, JSON.stringify({ providerInstances: { main: account } }));
	assert.equal(resolveDefaultGuideModel(env), defaultAllocation(new Set(["agy"])).seats.leadMain.models[0].model);
	const question = "토큰이 등록됐어? botToken=fixture-canary";
	let received;
	const result = await runRubatoGuide(question, { env, turn: async ({ message }) => {
		received = message;
		return { code: 0, stdout: "Bearer fixture-canary" };
	} });
	assert.equal(result.ok, true);
	assert.doesNotMatch(received, /fixture-canary/);
	assert.doesNotMatch(JSON.stringify(result), /fixture-canary/);
	const failed = await runRubatoGuide(question, { env, turn: async () => { throw new Error("fixture-canary"); } });
	assert.equal(failed.ok, false);
	assert.doesNotMatch(JSON.stringify(failed), /fixture-canary/);
});

test("AGY consults doctor and a named skill without file access; Guide and per-call overrides win", async (t) => {
	const env = fixture(t);
	writeGuideSettings({ model: "agy/custom" }, { env });
	const calls = [];
	const api = { catalog, control: async (query) => {
		calls.push(query);
		return query.action === "doctor" ? { missing: ["browser"] } : { values: { disableModelInvocation: false, text: "브라우저를 연결해." } };
	} };
	assert.ok(DEFAULT_GUIDE_TIMEOUT_MS >= 300_000);
	const turn = async ({ systemPrompt, message, tools, thinking, cwd, model, timeoutMs }) => {
		assert.equal(tools, false);
		assert.equal(thinking, "medium");
		assert.equal(timeoutMs, DEFAULT_GUIDE_TIMEOUT_MS);
		assert.notEqual(cwd, env.HOME);
		assert.match(systemPrompt, /Enable the fixture/);
		assert.match(systemPrompt, /rubato-onboard status/);
		const { observations } = JSON.parse(message);
		if (model === "agy/explicit") return { code: 0, stdout: "설정" };
		assert.equal(model, "agy/custom");
		if (!observations.length) return { code: 0, stdout: '{"rubato_control":{"action":"doctor"}}' };
		assert.deepEqual(observations[0].result.missing, ["browser"]);
		if (observations.length === 1) return { code: 0, stdout: '{"rubato_control":{"action":"show","domain":"skills","name":"rubato-onboarding"}}' };
		return { code: 0, stdout: observations[1].result.text };
	};
	const result = await runRubatoGuide("어떤 설정이 남았어?", { env, api, turn });
	assert.equal(result.answer, "브라우저를 연결해.");
	assert.deepEqual(calls, [{ action: "doctor" }, { action: "show", domain: "skills", input: { name: "rubato-onboarding" } }]);
	assert.equal((await runRubatoGuide("질문", { env, api, turn, model: "agy/explicit" })).answer, "설정");
});

function plantPrivateSkills(env) {
	for (const [base, name] of [[env.PI_CODING_AGENT_DIR, "private"], [join(env.HOME, ".agents"), "personal"]]) {
		const dir = join(base, "skills", name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}-canary\ndisable-model-invocation: true\n---\nbody-canary`);
	}
	writeFileSync(join(env.PI_CODING_AGENT_DIR, "APPEND_SYSTEM.md"), "append-canary");
}

test("Guide skill discovery omits hidden skills and paths, including explicit lookups", async (t) => {
	const env = fixture(t);
	plantPrivateSkills(env);
	const api = { catalog: installedCatalog, control };
	const query = { action: "show", domain: "skills" };
	const list = await inspectGuide(query, api, { env });
	assert.ok(list.some(({ name }) => name === "rubato-onboarding"));
	assert.doesNotMatch(JSON.stringify(list), /canary|filePath/);
	for (const name of ["private", "personal"]) assert.ok((await inspectGuide({ ...query, name }, api, { env })).error);
});

test("real Pi loads bundled Guide skills, exposes only diagnostics, and cannot expand a question into a skill or file", async (t) => {
	const env = fixture(t);
	plantPrivateSkills(env);
	const probe = join(env.HOME, "probe.mjs");
	writeFileSync(probe, `
		import { writeFileSync } from "node:fs";
		if (process.argv.includes("--print")) writeFileSync(process.env.HOME + "/cli.json", JSON.stringify({
			disabled: process.argv.includes("--no-skills") || process.argv.includes("-ns"),
			skills: process.argv.filter((_, i, args) => args[i-1] === "--skill")
		}));
	`);
	env.NODE_OPTIONS = `--import=${pathToFileURL(probe).href}`;
	mkdirSync(join(env.HOME, "engine"));
	const { root } = await stagePiRuntime({
		sourceRoot: join(import.meta.dirname, "../.."),
		outputRoot: join(env.HOME, "engine/pi"),
		features: await loadPiFeatures(CANDIDATE_FEATURE_NAMES),
	});
	const { runRubatoGuide: runStaged } = await import(pathToFileURL(join(root, "rubato-features/media-tools/src/guide/rubato-guide-run.mjs")));
	symlinkSync(join(import.meta.dirname, "../../.."), join(env.HOME, "harness"), "junction");
	symlinkSync(join(env.HOME, "harness/skills/rubato-onboarding"), join(env.HOME, ".agents/skills/rubato-onboarding"), "junction");
	writeFileSync(join(env.PI_CODING_AGENT_DIR, "skills/other.md"), "---\nname: other\ndescription: default-canary\n---\nbody-canary");
	const requests = [];
	const server = createServer(async (req, res) => {
		let text = "";
		for await (const chunk of req) text += chunk;
		const body = JSON.parse(text);
		requests.push(body);
		const call = requests.length === 1;
		const content = body.messages[0].content.includes("rubato-onboard status --json") && text.includes("rubato-onboard.cmd") ? "rubato-onboard status --json" : "unknown";
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const delta = call ? { role: "assistant", tool_calls: [{ index: 0, id: "lookup", type: "function", function: { name: "rubato_control", arguments: '{"action":"show","domain":"skills","name":"rubato-onboarding"}' } }] } : { role: "assistant", content };
		const event = { id: "local", object: "chat.completion.chunk", model: "guide", created: 1, choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] };
		res.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	writeFileSync(join(env.PI_CODING_AGENT_DIR, "models.json"), JSON.stringify({ providers: {
		local: { api: "openai-completions", apiKey: "local", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, models: [{ id: "guide" }] },
	} }));
	const secretFile = join(env.HOME, "private");
	writeFileSync(secretFile, "private-canary");
	const question = `/skill:private @${secretFile}\n설정 상태 확인 명령은?`;
	const result = await runStaged(question, { env, model: "local/guide", timeoutMs: 30000 });
	assert.equal(result.answer, "rubato-onboard status --json", JSON.stringify(result));
	const cli = JSON.parse(readFileSync(join(env.HOME, "cli.json"), "utf8"));
	assert.equal(cli.disabled, false);
	assert.equal(cli.skills.length, 2);
	assert.equal(requests.length, 2);
	assert.deepEqual(requests[0].tools.map((item) => item.function.name), ["rubato_control"]);
	assert.deepEqual(requests[0].tools[0].function.parameters.properties.action.enum, ["show", "doctor"]);
	assert.ok(requests[0].messages[0].content.includes(JSON.stringify(installedCatalog())));
	const prompt = requests[0].messages[0].content;
	const loaded = JSON.parse(prompt.match(/<guide_skills>\s*(.*?)\s*<\/guide_skills>/s)[1]);
	assert.deepEqual(loaded.map((skill) => skill.name).sort(), ["rubato-guide", "rubato-onboarding"]);
	const user = requests[0].messages.find(({ role }) => role === "user").content;
	assert.equal(JSON.parse(Array.isArray(user) ? user[0].text : user).question, question);
	assert.doesNotMatch(JSON.stringify(requests), /(?:private|personal|body|append|default)-canary/);
});

test("rubato_guide registers as a search-exposed tool and forwards runner answers", async () => {
	const tools = new Map();
	const seen = [];
	registerRubatoGuideTool(
		{ registerTool: (tool) => tools.set(tool.name, tool) },
		{
			runner: async (question, opts) => {
				seen.push({ question, opts });
				return { ok: true, answer: "Settings > General > Browser agent", model: "xai/grok-4.7", turns: 1 };
			},
		},
	);

	const tool = tools.get(RUBATO_GUIDE);
	assert.ok(tool);
	assert.equal(tool.exposure, "search");

	const res = await tool.execute("call-g1", { question: "브라우저 설정 어디 있어?" });
	assert.equal(res.isError, undefined);
	assert.equal(res.content[0].text, "Settings > General > Browser agent");
	assert.equal(seen[0].question, "브라우저 설정 어디 있어?");
});
