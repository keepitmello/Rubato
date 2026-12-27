import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildBackendPollScript,
	buildSubmitPrompt,
	extractConversationId,
	extractConversationUrl,
	extractProjectGizmoId,
	loadProjectConfig,
	parseCliArgs,
	parsePollOutput,
	runDeepResearch,
} from "./src/research/deep-research-run.mjs";

test("buildSubmitPrompt targets GPT-6.3 Astra Pro and Max cleanly", () => {
	const proPrompt = buildSubmitPrompt({
		targetUrl: "https://chatgpt.com/g/g-p-6817528b20f4819199f283406b4fa74c-work/project",
		quality: "pro",
		runId: "abc123def456",
		packetPath: "/tmp/run/packet.md",
		attachments: ["/tmp/run/evidence.zip"],
	});
	assert.match(proPrompt, /GPT-6\.3 Astra/);
	assert.match(proPrompt, /6\.3 Astra Pro/);
	assert.match(proPrompt, /ID: abc123def456/);
	assert.match(proPrompt, /\/tmp\/run\/packet\.md/);
	assert.match(proPrompt, /\/tmp\/run\/evidence\.zip/);
	assert.match(proPrompt, /Do NOT wait for the reply to finish/);

	const maxPrompt = buildSubmitPrompt({
		targetUrl: "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555",
		quality: "xhigh",
		runId: "xyz789",
		packetPath: "/tmp/run/packet.md",
		isContinuation: true,
	});
	assert.match(maxPrompt, /6\.3 Astra Max/);
	assert.match(maxPrompt, /후속 질문/);
});

test("URL and ID extraction handles both project and plain ChatGPT conversation URLs", () => {
	const projConv = "https://chatgpt.com/g/g-p-6817528b20f4819199f283406b4fa74c-work/c/69123456-abcd-4ef0-9123-456789abcdef";
	assert.equal(extractConversationUrl(`{"submitted": true, "conversationUrl": "${projConv}"}`), projConv);
	assert.equal(extractConversationId(projConv), "69123456-abcd-4ef0-9123-456789abcdef");
	assert.equal(extractProjectGizmoId(projConv), "g-p-6817528b20f4819199f283406b4fa74c");

	const plain = "Done: https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
	assert.equal(extractConversationUrl(plain), "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
	assert.equal(extractConversationId(plain), "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
});

test("buildBackendPollScript generates valid Aside and ego scripts and parsePollOutput parses marker", () => {
	const asideScript = buildBackendPollScript({
		conversationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		projectGizmoId: "g-p-12345678",
		runId: "run12345678",
		backend: "aside",
	});
	assert.match(asideScript, /openTab\('https:\/\/chatgpt\.com\/'\)/);
	assert.match(asideScript, /\/backend-api\/conversation\//);

	const egoScript = buildBackendPollScript({
		conversationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		projectGizmoId: "g-p-12345678",
		runId: "run12345678",
		backend: "ego",
		space: "Rubato-test",
	});
	assert.match(egoScript, /taskSpace\("Rubato-test"\)/);
	assert.match(egoScript, /task\.finish\(\{ keep: \[\] \}\)/);

	const parsed = parsePollOutput(
		'noise\nDEEP_RESEARCH_POLL_RESULT {"found":true,"finished":true,"modelSlug":"gpt-6.3-astra-wm","responseText":"Hello"}\n',
	);
	assert.deepEqual(parsed, {
		found: true,
		finished: true,
		modelSlug: "gpt-6.3-astra-wm",
		responseText: "Hello",
	});
});

test("Deep Research polls in its assigned Ego space and releases the lease on success or write failure", async t => {
	const dir = mkdtempSync(join(tmpdir(), "deep-research-lease-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const receipt = join(dir, "result.json");
	writeFileSync(receipt, JSON.stringify({ backend: "ego", id: "test", projectUrl: "https://example.test/" }));
	const events = [];
	const run = () => runDeepResearch({
		argv: ["--recover", receipt, "--timeout-ms=1000"],
		acquireApp: async () => ({
			space: "Rubato-poll",
			release: async () => { events.push("release"); },
		}),
		pollOnce: async ({ space }) => {
			events.push(space);
			return { finished: true, responseText: "answer" };
		},
	});
	await run();
	assert.equal(readFileSync(join(dir, "response.md"), "utf8"), "answer\n");
	rmSync(join(dir, "response.md"));
	mkdirSync(join(dir, "response.md"));
	await assert.rejects(run(), { code: /^(EISDIR|EPERM|EACCES)$/ });
	assert.deepEqual(events, ["Rubato-poll", "release", "Rubato-poll", "release"]);
});

test("loadProjectConfig reads CONSULT_CHATGPT_URL from env file and parseCliArgs handles flags", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "deep-research-cfg-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const envFile = join(dir, "outpost.env");
	writeFileSync(envFile, 'CONSULT_CHATGPT_URL="https://chatgpt.com/g/g-p-deadbeef-work/project"\nCONSULT_PROJECT_NAME=Work\n');

	const cfg = loadProjectConfig({}, envFile);
	assert.equal(cfg.projectUrl, "https://chatgpt.com/g/g-p-deadbeef-work/project");
	assert.equal(cfg.projectName, "Work");

	const opts = parseCliArgs([
		"--run=/tmp/r",
		"--packet=/tmp/r/packet.md",
		"--quality=xhigh",
		"--backend=ego",
		"--attach=/tmp/r/a.zip",
		"--attach=/tmp/r/b.zip",
	]);
	assert.equal(opts.run, "/tmp/r");
	assert.equal(opts.quality, "xhigh");
	assert.equal(opts.backend, "ego");
	assert.deepEqual(opts.attachments, ["/tmp/r/a.zip", "/tmp/r/b.zip"]);
});
