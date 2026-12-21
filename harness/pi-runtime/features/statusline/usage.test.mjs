import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createAgentSession, DefaultResourceLoader, FooterComponent, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { renderRubatoStatusline } from "./footer.mjs";

const model = {
  provider: "fixture", id: "offline", api: "openai-completions", name: "Offline",
  baseUrl: "http://127.0.0.1:9", input: ["text"], reasoning: false,
  contextWindow: 100000, maxTokens: 256, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

function usage(cost) {
  return { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, totalTokens: 100,
    cost: { input: 0, output: cost, cacheRead: 0, cacheWrite: 0, total: cost } };
}

test("pi.appendUsage updates Rubato's cached session cost without changing the parent context or cache", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rubato-usage-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let pi;
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: cwd, settingsManager, noExtensions: true, noContextFiles: true,
    noSkills: true, noThemes: true, noPromptTemplates: true,
    extensionFactories: [(api) => { pi = api; }],
  });
  await resourceLoader.reload();
  const sessionManager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSession({ cwd, agentDir: cwd, model, settingsManager, resourceLoader, sessionManager });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "print" });
  const footer = new FooterComponent(session, {});
  const render = () => renderRubatoStatusline(footer, 120).join("\n");
  sessionManager.appendMessage({ role: "assistant", content: [], ...model, model: model.id,
    timestamp: Date.now(), stopReason: "stop", usage: usage(0.25) });
  const before = session.getSessionStats();
  assert.match(render(), /\$0\.250/);
  pi.appendUsage({ kind: "subagent", provider: "fixture", model: "child", usage: usage(0.125) });
  const after = session.getSessionStats();
  assert.equal(after.cost, 0.375);
  assert.deepEqual(after.tokens, { input: 20, output: 40, cacheRead: 60, cacheWrite: 80, total: 200 });
  assert.deepEqual(after.contextUsage, before.contextUsage);
  assert.equal(after.assistantMessages, 1);
  assert.match(render(), /\$0\.375/);
  // A cached render array is read-only; a later paint must not append to it or recount its cost.
  const lines = Object.freeze(renderRubatoStatusline(footer, 120));
  assert.deepEqual(renderRubatoStatusline(footer, 120), lines);
  sessionManager.resetLeaf();
  assert.match(render(), /\$0\.375/);
  assert.equal(session.getSessionStats().cost, after.cost);
});
