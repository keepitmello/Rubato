import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { appTraffic } from "./RubatoCompanionApps.ts";

it.live("proxies HTTP and WebSocket frames on the same listener, releasing the app on close", () =>
  Effect.gen(function* () {
    const { address } = yield* HttpServer.HttpServer;
    if (address._tag === "UnixPathAddress") throw new Error("Expected a TCP listener");
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    const origin = `${host}:${address.port}`;
    const released = Promise.withResolvers<void>();
    const echo = HttpRouter.add("GET", "/echo", Effect.gen(function* () {
      const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
      const { pull } = yield* socket.reader;
      const writer = yield* socket.writer;
      yield* writer.writeAll(yield* pull);
      return HttpServerResponse.empty();
    }).pipe(Effect.scoped));
    const apps = HttpRouter.add("*", "/rubato/companion-apps/*", appTraffic(async request =>
      request.headers.get("upgrade") === "websocket"
        ? { socket: `ws://${origin}/echo`, headers: {}, release: released.resolve }
        : new Response("ready")));
    yield* Layer.build(HttpRouter.serve(Layer.merge(echo, apps), { disableLogger: true, disableListenLog: true }));
    yield* Effect.promise(async () => {
      const url = `${origin}/rubato/companion-apps/segno/test/`;
      expect(await (await fetch(`http://${url}`)).text()).toBe("ready");
      const socket = new WebSocket(`ws://${url}`);
      try {
        const answer = await new Promise((resolve, reject) => {
          socket.onopen = () => socket.send("hello");
          socket.onerror = reject;
          socket.onmessage = event => resolve(event.data);
        });
        expect(answer).toBe("hello");
      } finally { socket.close(); }
      await released.promise;
    });
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)));
