import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import * as Config from "./config.ts";
import * as Bindings from "./keybindings.ts";
import * as Settings from "./serverSettings.ts";
import { rubatoLocalBridgeToken } from "./RubatoServiceRoute.ts";
import { desktopSettingsHandler } from "./RubatoDesktopSettingsRoute.ts";

const fixture = Layer.mergeAll(
  Bindings.layer.pipe(Layer.provideMerge(Config.layerTest(process.cwd(), { prefix: "rubato-control-" }))),
  Settings.layerTest(),
  Layer.succeed(EnvironmentAuth, { authenticateHttpRequest: () => Effect.fail(null) } as unknown as EnvironmentAuth["Service"]),
).pipe(Layer.provideMerge(NodeServices.layer));

const call = Effect.fnUntraced(function* (name: string, input?: unknown, operation = "patch", authenticate = true) {
  const handle = yield* desktopSettingsHandler;
  const request = new Request(`http://localhost/rubato/desktop/${name}`, {
    headers: { authorization: authenticate ? `Bearer ${rubatoLocalBridgeToken()}` : "", "content-type": "application/json" },
    ...(input ? { method: "POST", body: JSON.stringify({ input, operation }) } : {}),
  });
  const response = HttpServerResponse.toWeb(yield* handle.pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
  ));
  const text = yield* Effect.promise(() => response.text());
  return { status: response.status, text, data: text ? JSON.parse(text) : null };
});

it.layer(fixture)("desktop control", (it) => {
  it.effect("rejects requests without credentials", () => Effect.gen(function* () {
    assert.equal((yield* call("client", undefined, "patch", false)).status, 401);
  }));
  it.effect("uses client schema, protects persisted values on errors and handles concurrent writes", () => Effect.gen(function* () {
    const original = yield* call("client");
    assert.equal(original.status, 200);
    assert.ok(original.data.choices.properties.sendShortcut);
    yield* Effect.all([call("client", { language: "ko" }), call("client", { wordWrap: false })], { concurrency: 2 });
    for (const input of [{ notASetting: true }, { language: "unsupported" }, { sendShortcut: "bad" }, { wordWrap: 1 }]) {
      assert.equal((yield* call("client", input)).status, 400);
    }
    const saved = yield* call("client");
    assert.equal(saved.data.values.language, "ko");
    assert.equal(saved.data.values.wordWrap, false);
  }));
  it.effect("uses the server patch schema and never echoes credentials", () => Effect.gen(function* () {
    const saved = yield* call("server", {
      defaultAutoPull: true, cloudSpeechCredentials: { openai: "private-test-value" },
      mcpServers: { fixture: { transport: {
        type: "stdio", command: "example", args: ["private-test-value"],
        env: [{ name: "TEST", value: "private-test-value" }],
      } } },
    });
    assert.equal(saved.status, 200);
    assert.notInclude(saved.text, "private-test-value");
    assert.ok(saved.data.choices.properties.defaultAutoPull);
    assert.equal((yield* call("server", { defaultAutoPull: "true" })).status, 400);
    const read = yield* call("server");
    assert.notInclude(read.text, "private-test-value");
    assert.equal(read.data.values.defaultAutoPull, true);
  }));
  it.effect("validates commands, key syntax and when expressions before writing, then removes the exact rule", () => Effect.gen(function* () {
    const rule = { key: "mod+shift+b", command: "sidebar.toggle" };
    for (const error of [{ command: "not.a.command" }, { key: "bad+key+sequence" }, { when: "!&&" }]) {
      assert.equal((yield* call("keybindings", { ...rule, ...error }, "upsert")).status, 400);
    }
    const result = yield* call("keybindings", rule, "upsert");
    assert.equal(result.status, 200);
    assert.include(JSON.stringify(result.data.choices), rule.command);
    assert.deepInclude(result.data.values.custom, rule);
    assert.equal((yield* call("keybindings", rule, "remove")).status, 200);
    assert.notDeepInclude((yield* call("keybindings")).data.values.custom, rule);
  }));
});
