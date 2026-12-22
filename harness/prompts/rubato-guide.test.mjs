import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaceSystemPrompt } from "../rubato-pi/src/system-prompt.mjs";
import { openCompanionAgy } from "../pi-server/src/companion-agy.mjs";
import { renderLeadAgent } from "../t3-integration/agy-lead.mjs";

function checkPointer(prompt) {
	const lines = prompt.split("\n").filter((line) => /`rubato_(guide|control)`/.test(line));
	assert.equal(lines.length, 1);
	assert.match(lines[0], /library.*`rubato_guide`.*user's language.*live state.*`rubato_control`/i);
}

test("one Guide and control pointer survives the native prompt and ACP agent files for leads and companions", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "rubato-guide-prompts-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const prompts = join(home, "prompts");
	cpSync(import.meta.dirname, prompts, { recursive: true, filter: (file) => !file.endsWith("/.build") });
	const env = { HOME: home, PATH: process.env.PATH, RUBATO_HOME: join(home, ".rubato"),
		RUBATO_PROMPTS_DIR: prompts, RUBATO_COMPANION_HOME: join(home, "companion") };
	execFileSync("bash", [join(prompts, "build.sh")], { env });
	checkPointer(readFileSync(join(prompts, ".build/lead.pi.md"), "utf8"));
	checkPointer(await renderLeadAgent(prompts, { home }));
	for (const role of ["lead", "companion"]) {
		const systemPrompt = replaceSystemPrompt("", role, { env, skillsSection: () => "" });
		checkPointer(systemPrompt);
		// Inspect the actual ACP --agent file at the process boundary without launching AGY.
		const captured = new Error("captured");
		await assert.rejects(openCompanionAgy({
			account: { home, profile: home, command: "agy" }, cwd: home, ordinary: role === "lead",
			systemPrompt, speedStore: null,
			spawnProcess(_command, args) {
				const dir = args[args.indexOf("--gemini-dir") + 1];
				const name = args[args.indexOf("--agent") + 1];
				checkPointer(readFileSync(join(dir, "config/agents", `${name}.md`), "utf8"));
				throw captured;
			},
		}), (error) => error === captured);
	}
});
