// @effect-diagnostics nodeBuiltinImport:off -- tests create temporary skill directories on disk.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { expandAgySkillMentions, extractAgySkillMentions } from "./RubatoAgySkills.ts";

async function writeSkill(root: string, name: string, body: string) {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "SKILL.md");
  await writeFile(file, body, "utf8");
  return file;
}

describe("extractAgySkillMentions", () => {
  it("extracts $skill and /skill in order, deduplicating and ignoring paths and currency", () => {
    expect(
      extractAgySkillMentions(
        "Use /keep-simple on /Users/wy/project/foo.ts, pay $100, then $aside and $keep-simple.",
      ),
    ).toEqual(["keep-simple", "aside"]);
  });
});

describe("expandAgySkillMentions", () => {
  it("inlines matched $skill and /skill from ~/.gemini/config/skills and leaves /compact alone", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "rubato-agy-skills-"));
    try {
      const home = path.join(root, "home");
      const cwd = path.join(root, "workspace");
      const profile = path.join(root, "profile");
      await mkdir(cwd, { recursive: true });
      await mkdir(profile, { recursive: true });

      const keepSimplePath = await writeSkill(
        path.join(home, ".gemini", "config", "skills"),
        "keep-simple",
        "---\nname: keep-simple\ndescription: Smallest fix.\n---\nKeep it small.",
      );
      const agentsOnlyPath = await writeSkill(
        path.join(home, ".agents", "skills"),
        "fresh-skill",
        "---\nname: fresh-skill\ndescription: Added after install.\n---\nFresh instructions.",
      );
      const projectPath = await writeSkill(
        path.join(cwd, ".agents", "skills"),
        "local-check",
        "---\nname: local-check\ndescription: Project skill.\n---\nCheck locally.",
      );

      const run = (text: string, inlineContextLength?: number) =>
        Effect.runPromise(
          expandAgySkillMentions({
            text,
            ...(inlineContextLength === undefined ? {} : { inlineContextLength }),
            cwd,
            userHome: home,
            profileDirectory: profile,
          }).pipe(Effect.provide(NodeServices.layer)),
        );

      const dollarExpanded = await run("Please apply $keep-simple and $local-check here.");
      expect(dollarExpanded).toContain(`<skill name="keep-simple" location="${keepSimplePath}">`);
      expect(dollarExpanded).toContain("Keep it small.");
      expect(dollarExpanded).toContain(`<skill name="local-check" location="${projectPath}">`);
      expect(dollarExpanded).toContain("Check locally.");
      expect(dollarExpanded.endsWith("Please apply $keep-simple and $local-check here.")).toBe(
        true,
      );

      // Leading `/skill` must no longer start with `/` so ACP does not treat it as a native slash command.
      const slashExpanded = await run("/keep-simple fix this");
      expect(slashExpanded.startsWith("<skill ")).toBe(true);
      expect(slashExpanded).toContain("Keep it small.");
      expect(slashExpanded.endsWith("/keep-simple fix this")).toBe(true);

      // Unlinked skill added directly to ~/.agents/skills still resolves via fallback.
      const fallbackExpanded = await run("Run $fresh-skill now");
      expect(fallbackExpanded).toContain(`<skill name="fresh-skill" location="${agentsOnlyPath}">`);
      expect(fallbackExpanded).toContain("Fresh instructions.");

      // Native slash commands that are not skills stay untouched.
      expect(await run("/compact")).toBe("/compact");

      // Mentions inside inlineContextLength handoff prefix are ignored.
      const prefix = "Earlier summary mentioned $keep-simple.\n\n";
      expect(await run(`${prefix}Just answer normally.`, prefix.length)).toBe(
        `${prefix}Just answer normally.`,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
