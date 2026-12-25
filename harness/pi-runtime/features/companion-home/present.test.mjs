import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { SessionManager, wrapRegisteredTool } from "@earendil-works/pi-coding-agent";
import { buildRubatoCandidate } from "../../build-candidate.mjs";
import { COMPANION_ALWAYS_LOAD, SESSION_ALWAYS_LOAD } from "../../../pi-server/src/companion-agy.mjs";
import { createSessionMcpTools } from "../provider-execution/session-mcp.mjs";
import { PRESENT_TOOL, listPresentations, readPresence, readPresentation } from "./presentations.mjs";

test("the staged room tool and reminder across native and ACP sessions", async t => {
  const root = await mkdtemp(join(tmpdir(), "rubato-present-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const staged = await buildRubatoCandidate({ outputRoot: join(root, "engine") });
  const { createRubatoExtensionFactories } = await import(pathToFileURL(join(staged.root, "rubato-features/rubato-components/bootstrap.mjs")));
  for (const role of ["lead", "companion"]) for (const route of ["native", "ACP"]) {
    await t.test(`${route} ${role}`, async () => {
      const home = join(root, `${route}-${role}`);
      const env = { HOME: home, RUBATO_PI_ROLE: role };
      const sessionManager = SessionManager.inMemory(home);
      const { extensionFactories } = createRubatoExtensionFactories({ env, cwd: home, agentDir: home, modelRuntime: { streamSimple() {} } });
      const feature = extensionFactories.find(item => item.name === "companion-home");
      const tools = new Map(), hooks = new Map(), reminders = [];
      feature?.factory({
        on: (name, hook) => hooks.set(name, hook),
        sendMessage: message => reminders.push(message),
        registerTool(definition) {
          if (definition.exposure === "direct" && definition.defaultActive !== false)
            tools.set(definition.name, wrapRegisteredTool({ definition }, { createToolContext: () => ({ sessionManager }) }));
        },
      });
      const acp = createSessionMcpTools({
        listTools: () => [...tools.values()], deferredInvoker: true,
        alwaysLoad: role === "companion" ? COMPANION_ALWAYS_LOAD : SESSION_ALWAYS_LOAD,
        executeTool: (name, args) => tools.get(name).execute("acp", args),
      });
      const listed = route === "ACP" ? acp.list().map(tool => tool.name) : [...tools.keys()];
      assert.equal(listed.includes(PRESENT_TOOL), role === "companion");
      if (role === "lead") {
        assert.equal(feature, undefined);
        assert.equal((await acp.call("call_tool", { name: PRESENT_TOOL })).isError, true);
        return;
      }
      const execute = async (name, params) => {
        const result = route === "ACP" ? await acp.call(name, params) : await tools.get(name).execute("native", params);
        hooks.get("tool_execution_end")({ toolName: name, result, isError: result.isError === true });
        return result;
      };
      const ask = () => hooks.get("message_start")({ message: { role: "user", content: "어떻게 달라?" } });
      const input = { key: "options", title: "비교", takeaway: "기간만 달라.", html: "<div>one</div>" };
      ask();
      const receipt = await execute(PRESENT_TOOL, input);
      assert.notEqual(receipt.isError, true, JSON.stringify(receipt));
      hooks.get("agent_settled")();
      assert.equal(reminders.length, 0, "present alone satisfies delivery");
      const original = readPresentation(input.key, env);
      await execute(PRESENT_TOOL, { ...input, html: "<div>two</div>" });
      const updated = readPresentation(input.key, env);
      assert.equal(updated.createdAt, original.createdAt);
      assert.notEqual(updated.html, original.html);
      assert.equal(listPresentations(env).presentations.length, 1);
      // Markdown card works across both native and ACP routes, renders theme-tokenized HTML, and escapes raw HTML.
      const mdInput = { key: "options", title: "완료 요약", takeaway: "두 항목 모두 끝났어.", markdown: "## 요약\n\n- **결제 수정** 완료\n- <script>alert(1)</script>" };
      const mdReceipt = await execute(PRESENT_TOOL, mdInput);
      assert.notEqual(mdReceipt.isError, true, JSON.stringify(mdReceipt));
      const mdCard = readPresentation(input.key, env);
      assert.equal(mdCard.createdAt, original.createdAt);
      assert.match(mdCard.html, /<article class="rubato-md"><h2>요약<\/h2><ul><li><strong>결제 수정<\/strong> 완료<\/li>/);
      assert.ok(mdCard.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
      assert.doesNotMatch(mdCard.html, /<script\b/i);
      await execute("reply", { text: "하루 차이야." });
      assert.equal(readPresence(env).unreadCount, 2);
      hooks.get("message_start")({ message: { role: "user", rubatoOrigin: "restart", content: "restart" } });
      assert.equal(readPresence(env).unreadCount, 2);
      hooks.get("message_start")({ message: { role: "user", timestamp: original.createdAt, content: "earlier" } });
      assert.equal(readPresence(env).unreadCount, 2, "a queued input does not clear later deliveries");
      ask();
      assert.equal(readPresence(env).unreadCount, 0);
      for (const bad of [
        { key: "options", title: "비교", takeaway: "없음" },
        { key: "options", title: "비교", takeaway: "둘 다", markdown: "a", html: "<p>a</p>" },
        { key: "options", title: "비교", takeaway: "빈 값", markdown: "   " },
      ]) {
        if (route === "ACP") assert.equal((await execute(PRESENT_TOOL, bad)).isError, true);
        else await assert.rejects(execute(PRESENT_TOOL, bad));
      }
      const invalid = { ...input, actions: [{ kind: "open", id: "x", label: "x", target: "file:///tmp" }] };
      if (route === "ACP") assert.equal((await execute(PRESENT_TOOL, invalid)).isError, true);
      else await assert.rejects(execute(PRESENT_TOOL, invalid), /HTTPS/);
      hooks.get("agent_settled")();
      assert.equal(reminders.length, 1);
      assert.deepEqual(readPresentation(input.key, env), mdCard);
    });
  }
});
