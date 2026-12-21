import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assignedRoleSection, loadOpeningTurn, loadRolePrompt, promptNameForRole, replaceSystemPrompt,
} from "../../src/system-prompt.mjs";
import { createPromptFixture, promptSourceRoot } from "../helpers/prompt-fixture.mjs";

const fixture = createPromptFixture();
after(() => fixture.dispose());
const source = (file) => readFileSync(join(promptSourceRoot, file), "utf8");
const built = (role) => loadRolePrompt(role, { env: fixture.env });
const composed = (role, existing = "") => replaceSystemPrompt(existing, role, {
  env: fixture.env, argv: [], skillsSection: () => "",
});
const allRoles = ["lead", "owner", "verifier", "agent"];

// Assembly contracts only: which fragments reach which role, and that the
// runtime role section is stable. Prompt wording is not pinned here.

test("roles share only the intended source fragments and preserve voice", () => {
  const voice = source("voice.md").trim();
  const cases = [
    ["lead", ["base.pi.md", "brief-exchange.pi.md", "core-lead.pi.md", "delivery.pi.md"]],
    ["owner", ["base.pi.md", "brief-exchange.pi.md", "core-teammate.pi.md", "delivery.pi.md"]],
    ["verifier", ["base.pi.md", "brief-exchange.pi.md", "core-teammate.pi.md", "delivery.pi.md"]],
    ["agent", ["base.pi.md", "brief-exchange.pi.md", "core-agent.pi.md"]],
  ];
  for (const [role, fragments] of cases) {
    for (const fragment of fragments) assert.ok(built(role).includes(source(fragment).trim()));
    assert.ok(built(role).startsWith(source("preamble.pi.md").trim()), "the preamble is the first thing read");
    const roleCore = fragments.find((fragment) => fragment.startsWith("core-"));
    assert.ok(
      built(role).indexOf(source(roleCore).trim()) < built(role).indexOf(source("base.pi.md").trim()),
      `${role}: ${roleCore} must precede base.pi.md so role identity leads before shared rules`,
    );
    assert.ok(built(role).trim().endsWith(`${source("calm.pi.md").trim()}\n\n${voice}`), "calm sits right before voice");
  }
  // How to hand over information reaches the roles that answer a person; an agent answers its lead.
  assert.ok(!built("agent").includes(source("delivery.pi.md").trim()));
  assert.equal(promptNameForRole("owner"), promptNameForRole("verifier"));
  assert.equal(built("owner"), built("verifier"));
  assert.notEqual(composed("owner"), composed("verifier"));
});

test("no role build imports another runtime's rails", () => {
  for (const role of allRoles) {
    assert.doesNotMatch(built(role), /FX_SUBAGENT_SYSTEM_PROMPT_FILE|## Rails — fx|\.fx\//);
  }
});

test("runtime assignment is stable, specific, idempotent and independent of model tier", () => {
  for (const role of allRoles) {
    const first = composed(role, "<project_context>keep</project_context>\nCurrent working directory: /tmp/work");
    assert.match(first, new RegExp(`Role: ${role}\\b`));
    assert.match(first, /<project_context>keep/);
    assert.equal((first.match(/## Runtime-assigned role/g) ?? []).length, 1);
    assert.equal(composed(role, first), first);
  }
  assert.equal(assignedRoleSection("unknown"), "");
  assert.equal(assignedRoleSection("__proto__"), "");
  assert.equal(assignedRoleSection(undefined), "");
});

test("the opening turn is read as written, and a custom prompt file has none", () => {
  assert.equal(loadOpeningTurn({ env: fixture.env }), source("opening-turn.pi.md").trim());
  assert.equal(loadOpeningTurn({ env: { ...fixture.env, RUBATO_SYSTEM_PROMPT_FILE: "/tmp/own.md" } }), "");
});
