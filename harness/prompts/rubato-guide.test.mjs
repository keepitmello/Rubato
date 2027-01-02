import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaceSystemPrompt } from "../rubato-pi/src/system-prompt.mjs";
import { openCompanionAgy } from "../pi-server/src/companion-agy.mjs";
import { installLeadSkills, renderLeadAgent } from "../t3-integration/agy-lead.mjs";

test("native and ACP prompts wire the common visual skill and separate delivery pieces by role", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "rubato-guide-prompts-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const prompts = join(home, "prompts");
	cpSync(import.meta.dirname, prompts, { recursive: true, filter: (file) => !file.endsWith("/.build") });
	const env = { HOME: home, PATH: process.env.PATH, RUBATO_HOME: join(home, ".rubato"),
		RUBATO_PROMPTS_DIR: prompts, RUBATO_COMPANION_HOME: join(home, "companion") };
	execFileSync("bash", [join(prompts, "build.sh")], { env });
	const skills = join(home, ".agents", "skills");
	const visual = join(import.meta.dirname, "../skills/visual-delivery");
	mkdirSync(skills, { recursive: true });
	symlinkSync(visual, join(skills, "visual-delivery"), "junction");
	const source = readFileSync(join(visual, "SKILL.md"), "utf8");
	const lead = readFileSync(join(prompts, "delivery.pi.md"), "utf8").trim();
	const companion = readFileSync(join(prompts, "companion/delivery.pi.md"), "utf8").trim();
	function checkRole(prompt, role) {
		assert.equal(prompt.includes(lead), role === "lead");
		assert.equal(prompt.includes(companion), role === "companion");
	}
	const agent = await renderLeadAgent(prompts, { home });
	checkRole(agent, "lead");
	await installLeadSkills(home, { skills: ["visual-delivery"] });
	assert.match(agent, /^- visual-delivery: .+/m);
	const link = agent.match(/Default path: `~\/([^`]+)`/);
	assert.ok(link);
	assert.equal(readFileSync(join(home, link[1].replace("<name>", "visual-delivery")), "utf8"), source);
	for (const role of ["lead", "companion"]) {
		const systemPrompt = replaceSystemPrompt("", role, { env, skillDirs: [{ dir: skills, source: "agents" }] });
		function checkPrompt(prompt) {
			checkRole(prompt, role);
			const entries = prompt.split("\n").filter(line => line.startsWith('["visual-delivery",'));
			assert.equal(entries.length, 1);
			assert.equal(readFileSync(JSON.parse(entries[0])[2], "utf8"), source);
		}
		checkPrompt(systemPrompt);
		// Inspect the actual ACP --agent file at the process boundary without launching AGY.
		const captured = new Error("captured");
		await assert.rejects(openCompanionAgy({
			account: { home, profile: home, command: "agy" }, cwd: home, ordinary: role === "lead",
			systemPrompt, speedStore: null,
			spawnProcess(_command, args) {
				const dir = args[args.indexOf("--gemini-dir") + 1];
				const name = args[args.indexOf("--agent") + 1];
				checkPrompt(readFileSync(join(dir, "config/agents", `${name}.md`), "utf8"));
				throw captured;
			},
		}), (error) => error === captured);
	}
});
