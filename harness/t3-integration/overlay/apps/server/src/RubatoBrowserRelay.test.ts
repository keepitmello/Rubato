import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { HttpRouter, type HttpServerRequest } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { ServerConfig } from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { rubatoLocalBridgeToken } from "./RubatoServiceRoute.ts";
import { PeerLinks } from "./peer/PeerLinks.ts";
import { canHostBrowser, forwardBrowser, rubatoBrowserRelayLayer } from "./RubatoBrowserRelay.ts";

describe("Rubato browser relay", () => {
  it("separates the local forwarder from the authenticated peer worker", async () => {
    const router = HttpRouter.toWebHandler(rubatoBrowserRelayLayer.pipe(Layer.provideMerge(Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(EnvironmentAuth, {
        authenticateMcpClient: (req: HttpServerRequest.HttpServerRequest) => {
          const token = req.headers.authorization;
          return token === "Bearer peer" || token === "Bearer limited"
            ? Effect.succeed({ peerLink: true, access: token === "Bearer peer" ? "full-access" : "read-only" })
            : Effect.fail("no session");
        },
      } as never),
      Layer.succeed(PeerLinks, { names: Effect.succeed([]) } as never),
      Layer.succeed(ServerConfig, {} as never),
      Layer.succeed(ServerSettingsService, { getSettings: Effect.succeed({}) } as never),
    ))), { disableLogger: true });
    const post = async (side: string, token: string) => (await router.handler(new Request(`http://fixture/rubato/browser-relay/${side}`, {
      method: "POST", body: JSON.stringify({ action: "discover" }), headers: { authorization: `Bearer ${token}` },
    }))).status;
    try {
      expect(await post("forward", "peer")).toBe(403);
      expect(await post("forward", rubatoLocalBridgeToken())).toBe(200);
      expect(await post("worker", rubatoLocalBridgeToken())).toBe(401);
      expect(await post("worker", "limited")).toBe(403);
      expect(await post("worker", "peer")).toBe(503); // Authorized, no worker module configured.
    } finally { await router.dispose(); }
  });
  it("requires a full-access peer session, not a regular MCP client or limited link", () => {
    expect(canHostBrowser({ peerLink: false, access: "full-access" })).toBe(false);
    expect(canHostBrowser({ peerLink: true, access: "auto" })).toBe(false);
    expect(canHostBrowser({ peerLink: true, access: "full-access" })).toBe(true);
  });
  it("uses only the resolved peer address and credential and refuses redirects", async () => {
    const sent: string[] = [];
    const links = {
      names: Effect.succeed([{ environmentId: "mac" }, { environmentId: "read" }]),
      resolve: (id: string) => id === "unknown" ? Effect.fail(new Error("unknown")) : Effect.succeed({
        link: { access: id === "mac" ? "full-access" : "read-only" }, url: "https://paired", token: "secret",
      }),
    } as unknown as PeerLinks["Service"];
    const send = (async (url: string, init: RequestInit) => {
      sent.push(url);
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer secret");
      return Response.json({ backend: "aside" });
    }) as typeof fetch;
    const run = (action: string, environmentId?: string) => Effect.runPromise(forwardBrowser(links, {
      action, environmentId, url: "https://unpaired",
    }, send));
    await expect(run("discover")).resolves.toMatchObject({ peers: [{ backend: "aside" }, { backend: null }] });
    await expect(run("start", "read")).rejects.toThrow();
    await expect(run("start", "unknown")).rejects.toThrow();
    await run("start", "mac");
    expect(sent).toEqual(Array(2).fill("https://paired/rubato/browser-relay/worker"));
  });
});
