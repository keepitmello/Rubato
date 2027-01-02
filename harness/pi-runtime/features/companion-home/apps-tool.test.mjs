import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { wrapRegisteredTool } from "@earendil-works/pi-coding-agent";
import { COMPANION_ALWAYS_LOAD, SESSION_ALWAYS_LOAD } from "../../../pi-server/src/companion-agy.mjs";
import { buildRubatoCandidate } from "../../build-candidate.mjs";
import { openSessionMcpEndpoint } from "../provider-execution/session-mcp.mjs";
import { COMPANION_APPS_TOOL, COMPANION_APP_ACTIONS, createCompanionAppsTool } from "./apps-tool.mjs";

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("the staged tool sends authenticated app actions in all four session paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "rubato-apps-tool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests = [];
  const url = await listen(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body });
    const failure = body.appId === "missing";
    response.writeHead(failure ? 404 : 200, { "content-type": "application/json" });
    const payload = failure
      ? { error: { code: "not-found", message: "App not found." } }
      : body.action === "open"
        ? { receipt: body, url: `/rubato/companion-apps/${body.companionId}/${body.appId}/?__rubato_ticket=t1` }
        : { receipt: body };
    response.end(JSON.stringify(payload));
  });
  const bridgePath = join(root, "bridge.json");
  await writeFile(bridgePath, JSON.stringify({ url, token: "fixture" }));
  const staged = await buildRubatoCandidate({ outputRoot: join(root, "candidate") });
  const bootstrap = pathToFileURL(join(staged.root, "rubato-features/rubato-components/bootstrap.mjs"));
  const { createRubatoExtensionFactories, createRubatoChildExtensionFactories } = await import(bootstrap.href);

  // Subagents/children also receive companion_apps.
  const childFactories = createRubatoChildExtensionFactories({ cwd: root, agentDir: root, env: { HOME: root, RUBATO_T3_BRIDGE_PATH: bridgePath } });
  assert.ok(childFactories.some(({ name }) => name === "companion-apps"));

  for (const [route, role] of [
    ["native", "lead"], ["ACP", "lead"], ["native", "companion"], ["ACP", "companion"], ["external ACP", "lead"],
  ]) {
    await t.test(`${route} ${role}`, async t => {
      const env = { HOME: root, RUBATO_PI_ROLE: role, RUBATO_T3_BRIDGE_PATH: bridgePath };
      const companionId = "garden";
      if (role === "companion") env.RUBATO_COMPANION_ID = companionId;
      const { extensionFactories } = createRubatoExtensionFactories({
        env, cwd: root, agentDir: root, modelRuntime: { streamSimple() {} }, externalBridge: route === "external ACP",
      });
      const factory = extensionFactories.find(({ name }) => name === "companion-apps");
      const tools = [];
      factory.factory({ registerTool: definition => {
        assert.equal(definition.exposure, "direct");
        tools.push(wrapRegisteredTool({ definition }, { createToolContext: () => ({}) }));
      } });
      const invoke = (_name, args, { signal } = {}) => tools[0].execute("test", args, signal);
      let call = args => invoke(COMPANION_APPS_TOOL, args);
      if (route !== "native") {
        const mcp = await openSessionMcpEndpoint({
          listTools: () => tools,
          executeTool: invoke,
          deferredInvoker: true,
          alwaysLoad: route === "external ACP" ? tools.map(tool => tool.name)
            : role === "companion" ? COMPANION_ALWAYS_LOAD : SESSION_ALWAYS_LOAD,
        });
        t.after(() => mcp.close());
        const rpc = async (method, params) => {
          const response = await fetch(mcp.url, {
            method: "POST",
            headers: { ...Object.fromEntries(mcp.headers.map(({ name, value }) => [name, value])), "content-type": "application/json" },
            body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
          });
          assert.equal(response.status, 200);
          return (await response.json()).result;
        };
        const entries = (await rpc("tools/list")).tools;
        assert.ok(entries.some(({ name }) => name === COMPANION_APPS_TOOL));
        call = arguments_ => rpc("tools/call", { name: COMPANION_APPS_TOOL, arguments: arguments_ });
      }
      for (const action of COMPANION_APP_ACTIONS) {
        const fields = {
          action,
          ...(action === "list" || action === "set_tabs" || action === "set_room" || action === "undo_shell" ? {} : { appId: "map" }),
          ...(action === "pin" ? { pinned: false } : {}),
          ...(action === "logs" ? { tail: 25 } : {}),
          ...(action === "set_room" ? {
            dock: ["map"],
            items: [
              { id: "b-clock", kind: "builtin", builtin: "clock", x: 0, y: 0, w: 3, h: 2 },
              { id: "w-map", kind: "widget", appId: "map", x: 3, y: 0, w: 6, h: 4, title: "Map" },
            ],
            shellAppId: "map",
            defaultView: "room",
            wallpaper: "assets/bg.webp",
            customCss: ".room-dock { bottom: 24px; }",
            portal: {
              title: "My Room",
              subtitle: "Apps & widgets",
              icon: "assets/home.svg",
              background: "assets/portal.webp",
              showPreview: false,
              customCss: ".room-portal { border-radius: 20px; }",
            },
            chatTheme: {
              wallpaper: "assets/chat.webp",
              sentBubble: "#2563eb",
              sentBubbleText: "#ffffff",
              receivedBubble: "#f4f4f5",
              receivedBubbleText: "#18181b",
              accent: "#0ea5e9",
            },
          } : {}),
          ...(action === "undo_shell" ? { reset: true } : {}),
          ...(action === "set_tabs" ? {
            tabs: [
              { id: "chat", kind: "chat", label: "Chat" },
              { id: "map", kind: "app", label: "Map", appId: "map", icon: "📍" },
            ],
            defaultTab: "map",
          } : {}),
        };
        const expected = { companionId, ...fields };
        const receipt = await call(role === "companion" ? fields : expected);
        const parsed = JSON.parse(receipt.content[0].text);
        assert.deepEqual(parsed.receipt, expected);
        if (action === "open") {
          assert.equal(parsed.path, `/rubato/companion-apps/${companionId}/map/?__rubato_ticket=t1`);
          assert.equal(parsed.url, `${url}/rubato/companion-apps/${companionId}/map/?__rubato_ticket=t1`);
        }
        assert.deepEqual(requests.at(-1), {
          method: "POST", path: "/rubato/companion/apps", authorization: "Bearer fixture", body: expected,
        });
      }
      const denied = /App not found/;
      if (route === "native") {
        const clearShell = JSON.parse((await call({
          action: "set_room",
          ...(role === "companion" ? {} : { companionId }),
          shellAppId: "",
          wallpaper: "",
          customCss: "",
        })).content[0].text);
        assert.equal(clearShell.receipt.shellAppId, null);
        assert.equal(clearShell.receipt.wallpaper, null);
        assert.equal(clearShell.receipt.customCss, null);
        await assert.rejects(call({ action: "get", appId: "missing" }), denied);
        await assert.rejects(call({ action: "set_tabs" }), /set_tabs requires/);
        await assert.rejects(call({ action: "set_room" }), /set_room requires/);
        await assert.rejects(call({ action: "set_room", shellAppId: "../bad" }), /shellAppId/);
        await assert.rejects(call({ action: "set_room", customCss: "x".repeat(64 * 1024 + 1) }), /64 KB/);
        await assert.rejects(call({ action: "set_room", items: [{ id: "b1", kind: "builtin", builtin: "bad", x: 0, y: 0, w: 2, h: 2 }] }), /builtin/);
        await assert.rejects(call({ action: "set_room", portal: { customCss: "x".repeat(16 * 1024 + 1) } }), /16 KB/);
        await assert.rejects(call({ action: "set_room", portal: { icon: "🏠" } }), /emoji/i);
        await assert.rejects(call({ action: "set_room", chatTheme: { sentBubble: 123 } }), /chatTheme\.sentBubble/);
        if (role === "companion") await assert.rejects(call({ action: "list", companionId: "another" }), /only its own/);
      } else {
        const result = await call({ action: "get", appId: "missing" });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, denied);
        const badTabs = await call({ action: "set_tabs" });
        assert.equal(badTabs.isError, true);
        const badRoom = await call({ action: "set_room" });
        assert.equal(badRoom.isError, true);
        if (role === "companion") assert.equal((await call({ action: "list", companionId: "another" })).isError, true);
      }
    });
  }
});

test("the bridge never follows a redirect with a local capability or accepts an empty receipt", async t => {
  const root = await mkdtemp(join(tmpdir(), "rubato-apps-bridge-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let followed = 0;
  const sink = await listen(t, (_request, response) => { followed++; response.end("{}"); });
  const redirector = await listen(t, (_request, response) => {
    response.writeHead(307, { location: `${sink}/rubato/companion/apps` });
    response.end();
  });
  const bridgePath = join(root, "bridge.json");
  const { execute } = createCompanionAppsTool({ env: { HOME: root, RUBATO_T3_BRIDGE_PATH: bridgePath } });
  await writeFile(bridgePath, JSON.stringify({ url: redirector, token: "fixture" }));
  await assert.rejects(execute("test", { action: "list" }), /failed/);
  assert.equal(followed, 0);
  await writeFile(bridgePath, JSON.stringify({ url: "https://example.invalid:1010", token: "fixture" }));
  await assert.rejects(execute("test", { action: "list" }), /Invalid Rubato local bridge/);
  await writeFile(bridgePath, JSON.stringify({ url: sink, token: "fixture" }));
  await assert.rejects(execute("test", { action: "list" }), /no app receipt/);
});

test("companion_apps tool description frames Room first and forwards canonical local-bridge Room paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "rubato-apps-meta-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const canonical = {
    companionId: "segno",
    companionHome: join(root, "home"),
    appsRoot: join(root, "home", "apps"),
    skillPath: join(root, "skills", "companion-apps", "SKILL.md"),
    apps: [],
    room: { dock: [], items: [], shellAppId: null, defaultView: "chat", canUndo: false },
  };
  const url = await listen(t, (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(canonical));
  });
  const bridgePath = join(root, "bridge.json");
  await writeFile(bridgePath, JSON.stringify({ url, token: "fixture" }));
  const tool = createCompanionAppsTool({ env: { HOME: root, RUBATO_T3_BRIDGE_PATH: bridgePath } });
  assert.match(tool.description, /^Inspect and manage a companion's Room OS space and the Room apps/);
  assert.match(tool.description, /companionHome, appsRoot, and skillPath/);
  assert.match(tool.description, /appDir/);
  const res = await tool.execute("meta", { action: "list" });
  const parsed = JSON.parse(res.content[0].text);
  assert.deepEqual(parsed, canonical);
});
