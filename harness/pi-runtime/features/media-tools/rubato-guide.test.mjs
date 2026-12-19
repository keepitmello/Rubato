import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { RUBATO_GUIDE, registerRubatoGuideTool } from "./src/guide/index.mjs";
import { buildLibrary, createSearch, readArticles, searchLibrary } from "../../../scripts/library.mjs";

const root = join(import.meta.dirname, "../../../..");
const cli = join(root, "harness/scripts/library.mjs");

test("Guide returns local evidence, never a model answer, caller data or an unsupported verdict", async t => {
	const home = mkdtempSync(join(tmpdir(), "rb-guide-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	mkdirSync(join(home, ".rubato"));
	writeFileSync(join(home, ".rubato/guide.json"), '{"model":"private-canary"}');
	let tool;
	registerRubatoGuideTool({ registerTool(value) { tool = value; } }, { env: { HOME: home, PATH: "" } });
	assert.equal(tool.name, RUBATO_GUIDE);
	assert.equal(tool.exposure, "search");
	assert.deepEqual(Object.keys(tool.parameters.properties), ["question"]);
	const query = "Dream doesn't learn dictation corrections, right? /skill:private @secret private-canary";
	const result = await tool.execute("test", { question: query });
	const { results } = JSON.parse(result.content[0].text);
	assert.equal(results[0].id, "dictation-dream");
	assert.ok(results[0].controls.includes("memory"));
	assert.match(results[0].text, /dictionary/i);
	assert.doesNotMatch(JSON.stringify(result), /private-canary|@secret|\/skill:|turns":|usage":/);
	const missing = await tool.execute("test", { question: "루바토에서 오늘 서울 날씨에 맞는 점심 메뉴 알려줘" });
	assert.equal(missing.details.status, "no-match");
	assert.deepEqual(JSON.parse(missing.content[0].text).results, []);
	await assert.rejects(tool.execute("test", { question: query }, AbortSignal.abort()), { name: "AbortError" });
	assert.throws(() => searchLibrary(" ".repeat(5)));
	assert.throws(() => searchLibrary("a".repeat(8001)));
});

test("broad discovery keeps the user's intent and ignores unrelated phrase fragments", () => {
	for (const [id, questions] of [
		["philosophy", ["How does Rubato work?", "루바토가 어떻게 돌아가?", "Why does Rubato exist?",
			"What is this app for?", "루바토 작업방식 좀 알려줘", "루바토 작업 방식 좀 알려줘"]],
		["capabilities", ["What can I do with Rubato?", "루바토에서 뭘 할 수 있니?"]],
		["dream-results", ["Where can I see what ran overnight?", "내가 자는 사이에 기억 정리가 잘 됐는지 어디서 봐?"]],
		["dictation-dream", ["Does Dream learn dictation corrections?", "드림이 내가 받아적은 내용을 기억하나?"]],
	]) {
		for (const question of questions) assert.equal(searchLibrary(question).results[0]?.id, id, question);
	}
	for (const question of ["내일 비 와?", "뜻밖의 오류 코드 XX8372", "My printer shows an error code.",
		"Can this app tell me the weather?", "Can I visit the museum overnight?"]) {
		assert.deepEqual(searchLibrary(question).results, [], question);
	}
});

test("common subjects do not hide the purpose of a product-use question or its specific topic", () => {
	for (const query of ["Why do people use Rubato?", "What do we use Rubato for?", "Why would anyone use Rubato?",
		"What do users use this app for?", "Why would a team use Rubato?"]) {
		assert.equal(searchLibrary(query).results[0]?.id, "philosophy", query);
	}
	assert.equal(searchLibrary("Why do people use Rubato for browser research?").results[0]?.id, "browser-agent");
	assert.equal(searchLibrary("Why do people use Rubato for dictation?").results[0]?.id, "dictation-dream");
	for (const query of ["Why do people use Rubato for weather forecasts?", "Why would people use a blender?"]) {
		assert.deepEqual(searchLibrary(query).results, [], query);
	}
});

test("the bilingual catalog covers current controls and every case finds its article", t => {
	const report = JSON.parse(execFileSync(process.execPath, [cli, "check"], { encoding: "utf8" }));
	t.diagnostic(JSON.stringify(report));
	assert.equal(report.articles, readArticles().length);
	assert.deepEqual([report.misses, report.unknown, report.uncovered], [[], [], []]);
});

test("search weights evidence, never test questions or source paths", () => {
	const article = { id: "sample", title: "A page", aliases: ["page", "쪽지"], cases: ["fictional"],
		sources: ["fictional.md"], text: "Read this page." };
	const search = createSearch({ articles: [article] });
	assert.deepEqual(search("fictional").results, []);
	assert.equal(search("쪽지를 찾아줘").results[0].id, article.id);
	assert.throws(() => searchLibrary(""));
});

test("stale and incomplete installations fail closed, even with another library in the workspace", async t => {
	const dir = mkdtempSync(join(tmpdir(), "rb-guide-skew-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const module = join(dir, "harness/scripts/library.mjs");
	mkdirSync(join(dir, "harness/scripts"), { recursive: true });
	cpSync(cli, module);
	const meta = { version: "test", commit: "fixture" };
	writeFileSync(join(dir, "bundle.json"), JSON.stringify(meta));
	const installed = await import(pathToFileURL(module));
	assert.throws(() => installed.searchLibrary("dictionary"));
	for (const mismatch of [{ version: "old" }, { commit: "other" }]) {
		writeFileSync(join(dir, "library.json"), JSON.stringify(buildLibrary(root, { ...meta, ...mismatch })));
		assert.throws(() => installed.searchLibrary("dictionary"), /version mismatch/);
	}
});
