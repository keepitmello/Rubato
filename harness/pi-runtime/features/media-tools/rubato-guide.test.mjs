import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RUBATO_GUIDE, registerRubatoGuideTool } from "./src/guide/index.mjs";
import {
	GUIDE_DOC_PATH,
	buildGuideSystemPrompt,
	resolveDefaultGuideModel,
} from "./src/guide/rubato-guide-run.mjs";

test("canonical rubato-guide.md exists and is embedded in the guide system prompt", () => {
	assert.ok(existsSync(GUIDE_DOC_PATH), "rubato-guide.md must exist");
	const prompt = buildGuideSystemPrompt({ platform: "win32", home: "C:\\Users\\demo" });
	assert.match(prompt, /Browser agent/);
	assert.match(prompt, /Getting started/);
	assert.match(prompt, /Never print or echo secrets/);
	assert.match(prompt, /OS: win32/);
});

test("resolveDefaultGuideModel picks a connected fast model from auth.json", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rubato-guide-auth-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const agentDir = join(dir, ".rubato-pi", "agent");
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "auth.json"), JSON.stringify({
		"openai-codex": { access: "tok" },
		xai: { access: "tok2" },
	}));

	const model = resolveDefaultGuideModel({ HOME: dir, PI_CODING_AGENT_DIR: agentDir });
	assert.equal(model, "xai/grok-4.7");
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
