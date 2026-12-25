import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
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

test("roles share only the intended source fragments and split user-facing vs worker voice", () => {
  const voice = source("voice.md").trim();
  const workerVoice = source("worker-voice.md").trim();
  const cases = [
    ["lead", ["base.pi.md", "brief-exchange.pi.md", "core-lead.pi.md"]],
    ["owner", ["base.pi.md", "brief-exchange.pi.md", "core-teammate.pi.md"]],
    ["verifier", ["base.pi.md", "brief-exchange.pi.md", "core-teammate.pi.md"]],
    ["agent", ["base.pi.md", "brief-exchange.pi.md", "core-agent.pi.md"]],
  ];
  for (const [role, fragments] of cases) {
    for (const fragment of fragments) assert.ok(built(role).includes(source(fragment).trim()));
    assert.equal(built(role).includes(source("delivery.pi.md").trim()), role === "lead");
    assert.ok(built(role).startsWith(source("preamble.pi.md").trim()), "the preamble is the first thing read");
    const roleCore = fragments.find((fragment) => fragment.startsWith("core-"));
    assert.ok(
      built(role).indexOf(source(roleCore).trim()) < built(role).indexOf(source("base.pi.md").trim()),
      `${role}: ${roleCore} must precede base.pi.md so role identity leads before shared rules`,
    );
    const expectedVoice = role === "lead" ? voice : workerVoice;
    const excludedVoice = role === "lead" ? workerVoice : voice;
    assert.ok(built(role).trim().endsWith(`${source("calm.pi.md").trim()}\n\n${expectedVoice}`), `${role}: calm sits right before its voice`);
    assert.equal(built(role).includes(excludedVoice), false, `${role}: must not include the other role's voice`);
  }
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

test('Pi filters shared skills during discovery and from stock XML and compact listings', () => {
  const names = ['work-intent', 'interview', 'model-guide', 'agent-taskforce', 'dispatched', 'return', 'dispatching', 'visual-delivery', 'wy-server'];
  const listing = rows => `The following skills provide specialized instructions.\n<available_skills>\n${rows.join('\n')}\n</available_skills>`;
  const json = name => JSON.stringify([name, 'demo']);
  const xml = name => `<skill><name>${name}</name><description>demo</description></skill>`;
  for (const role of allRoles) {
    const expected = names.filter(name => {
      if (['work-intent', 'interview'].includes(name)) return role === 'lead';
      if (['agent-taskforce', 'model-guide'].includes(name)) return role !== 'agent';
      return true;
    });
    for (const render of [null, json, xml]) {
      const out = replaceSystemPrompt(render ? listing(names.map(render)) : '', role, {
        env: fixture.env, argv: ['--mode', 'rpc'],
        skillsSection: (_, { filter }) => {
          assert.equal(render, null);
          const kept = names.filter(name => filter({ name }));
          assert.deepEqual(kept, expected);
          return listing(kept.map(json));
        },
      });
      for (const name of names) assert.equal(out.includes((render ?? json)(name)), expected.includes(name), `${role}: ${name}`);
      const expectedVoice = role === 'lead' ? source('voice.md').trim() : source('worker-voice.md').trim();
      assert.ok(out.endsWith(`${source('calm.pi.md').trim()}\n\n${expectedVoice}`));
    }
  }
});

test("older bundles move only a matching coda from the same build", t => {
  const old = createPromptFixture();
  t.after(() => old.dispose());
  const file = join(old.dir, ".build", "lead.pi.md");
  writeFileSync(file, old.read("lead.pi.md").replace(/ coda=\d+/, ""));
  const compose = () => replaceSystemPrompt("", "lead", { env: old.env, skillsSection: () => "END" });
  assert.ok(compose().endsWith(source("voice.md").trim()));
  writeFileSync(join(old.dir, "voice.md"), "a later revision");
  assert.ok(compose().endsWith("END"));
  assert.doesNotMatch(compose(), /a later revision/);
  // Current worker builds record coda=<tail> in the header so worker-voice.md moves last too.
  const agentOut = replaceSystemPrompt("", "agent", { env: old.env, skillsSection: () => "END" });
  assert.ok(agentOut.endsWith(`${source("calm.pi.md").trim()}\n\n${source("worker-voice.md").trim()}`));
});
