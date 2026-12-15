import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { desktopEffort, runRestrictedPi } from "./src/research/cua-worker-run.mjs";
import { resolveComputerUseCandidates } from "./src/research/computer-use-config.mjs";
import { createControllerClient } from "./src/research/cua-v2/extension.mjs";
import { EventEmitter } from "node:events";

const capabilities = { reasoning: true, thinkingLevelMap: { medium: null, low: "low", high: "high" } };
const eco = "opengateway/deepseek/deepseek-v4.1-flash-eco";
test("CUA rejects explicit and last-mile Agy; Eco avoids the unsupported medium clamp", async () => {
	assert.throws(() => resolveComputerUseCandidates({ explicitModel: "agy/main/one" }), /Agy/);
	await assert.rejects(runRestrictedPi({ model: "AGY/main/one" }), /Pi provider/);
	assert.equal(desktopEffort(eco, "medium", capabilities), "low");
	assert.equal(desktopEffort(eco, "high", capabilities), "high");
});

test("real Pi: stdin is data, stable restricted prefix, inherited IPC, no session", { timeout: 30000 }, async (t) => {
	const home = mkdtempSync(join(tmpdir(), "cua-wire-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const { stagePiRuntime } = await import("../../stage-runtime.mjs");
	const { loadPiFeatures } = await import("../../feature-catalog.mjs");
	const { CANDIDATE_FEATURE_NAMES } = await import("../rubato-components/candidate-main.mjs");
	const { root: runtimeRoot } = await stagePiRuntime({ sourceRoot: join(import.meta.dirname, "../.."),
		outputRoot: join(home, "runtime"), features: await loadPiFeatures(CANDIDATE_FEATURE_NAMES) });
	const requests = [];
	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		requests.push(body);
		const initial = requests.length > 4 ? requests.length < 7 : requests.length % 2;
		const delta = initial ? { tool_calls: [{ index: 0, id: "call_" + requests.length, type: "function", function: { name: "observe", arguments: "{}" } }] } : { content: "ok" };
		res.writeHead(200, { "content-type": "text/event-stream" });
		for (const choice of [{ delta: { role: "assistant", ...delta } }, { delta: {}, finish_reason: initial ? "tool_calls" : "stop" }]) {
			res.write("data: " + JSON.stringify({ id: "chatcmpl-a", model: body.model, choices: [{ index: 0, ...choice }] }) + "\n\n");
		}
		res.end("data: [DONE]\n\n");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	writeFileSync(join(home, "AGENTS.md"), "forbidden-workspace-marker");
	writeFileSync(join(home, "models.json"), JSON.stringify({ providers: { fixture: {
		baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", api: "openai-completions", apiKey: "dummy",
		models: [{ id: "eco", name: "eco", reasoning: true, input: ["text"], contextWindow: 64000, maxTokens: 2048,
			thinkingLevelMap: { low: "low", high: "high", medium: null }, compat: { thinkingFormat: "deepseek", requiresReasoningContentOnAssistantMessages: true, supportsReasoningEffort: true } }],
	} } }));
	for (const effort of ["low", "high"]) {
		const task = "@file --help /command " + effort;
		const result = await runRestrictedPi({ runtimeRoot, model: "fixture/eco", effort, task, signal: AbortSignal.timeout(12000),
			env: { HOME: home, PATH: process.env.PATH, PI_CODING_AGENT_DIR: home },
			controller: { handleRequest: () => ({ marker: "observed" }), cancel() {} } });
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(result.toolCalls, 1);
		assert.equal(requests.at(-1).reasoning_effort, effort);
		assert.ok(JSON.stringify(requests.at(-1).messages).includes(task));
		assert.match(JSON.stringify(requests.at(-1).messages), /observed/);
	}
	assert.equal(requests.length, 4);
	let count = 0;
	const adaptive = await runRestrictedPi({ runtimeRoot, model: "fixture/eco", effort: "low", task: "adapt", signal: AbortSignal.timeout(12000),
		env: { HOME: home, PATH: process.env.PATH, PI_CODING_AGENT_DIR: home },
		controller: { handleRequest: () => ++count === 1 ? { signal: "surface_sparse" } : { marker: "resolved" }, cancel() {} } });
	assert.equal(adaptive.ok, true, JSON.stringify(adaptive));
	assert.deepEqual(requests.slice(4).map(r => r.reasoning_effort), ["low", "high", "low"]);
	for (const i of [1, 3, 5, 6]) assert.deepEqual(requests[i].messages.slice(0, requests[i-1].messages.length), requests[i-1].messages);
	for (const { tools, messages } of requests) {
		assert.deepEqual(tools.map((tool) => tool.function.name), ["observe", "act", "inspect", "finish"]);
		for (const tool of tools) assert.equal(tool.function.parameters?.type, "object", tool.function.name);
		assert.equal(JSON.stringify([messages[0], tools]), JSON.stringify([requests[0].messages[0], requests[0].tools]));
		assert.doesNotMatch(JSON.stringify(messages), /forbidden-workspace-marker/);
	}
	assert.ok(!readdirSync(home, { recursive: true }).some((name) => name.endsWith(".jsonl")));
});

test("createControllerClient serializes parallel tool calls from the model over IPC", async () => {
	const channel = new EventEmitter();
	channel.connected = true;
	const seen = [];
	channel.send = (msg, cb) => {
		seen.push(msg.id);
		cb?.();
		setTimeout(() => channel.emit("message", { v: 1, kind: "response", id: msg.id, ok: true, content: { id: msg.id } }), 10);
	};
	const request = createControllerClient(channel);
	const [a, b] = await Promise.all([request("inspect", { observation: "o1", ref: "e1" }), request("inspect", { observation: "o1", ref: "e2" })]);
	assert.deepEqual(seen, [1, 2]);
	assert.match(a.content[0].text, /"id":1/);
	assert.match(b.content[0].text, /"id":2/);
});

test("capabilities and provider environment do not depend on model names", async () => {
	const { providerEnvironment } = await import("./src/research/worker-models.mjs");
	assert.equal(desktopEffort("fixture/alt", "medium", capabilities), "low");
	assert.equal(desktopEffort("fixture/plain", "high", { reasoning: false }), "off");
	const allowed = { ANTHROPIC_OAUTH_TOKEN: "a", HTTPS_PROXY: "b", NODE_EXTRA_CA_CERTS: "c", OPENAI_BASE_URL: "d" };
	assert.deepEqual(providerEnvironment({ ...allowed, SECRET: "bad", NODE_OPTIONS: "bad" }), allowed);
});

test("only settled artifacts expire, checkpoints survive", async t => {
	const { sweepDesktopArtifacts } = await import("./src/research/worker-control.mjs");
	const home = mkdtempSync(join(tmpdir(), "retention-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	for (const unresolved of [true, false]) {
		const dir = join(home, crypto.randomUUID());
		const { mkdirSync } = await import("node:fs");
		mkdirSync(dir);
		writeFileSync(join(dir, "worker-result.json"), JSON.stringify({ backend: "cua" }));
		writeFileSync(join(dir, "cua-state.json"), JSON.stringify({ version: 1, unresolved }));
		writeFileSync(join(dir, "prompt.md"), "private");
		sweepDesktopArtifacts(join(home, crypto.randomUUID()), Date.now() + 90000000);
		assert.equal(readdirSync(dir).includes("prompt.md"), unresolved);
		assert.ok(readdirSync(dir).includes("cua-state.json"));
	}
});
