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
import { canHostWorker, forwardWorker, rubatoPeerWorkerLayer } from "./RubatoPeerWorker.ts";

describe("Rubato peer workers", () => {
  it("separates the local forwarder from the authenticated peer worker", async () => {
    const router = HttpRouter.toWebHandler(rubatoPeerWorkerLayer.pipe(Layer.provideMerge(Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(EnvironmentAuth, {
        authenticateMcpClient: (req: HttpServerRequest.HttpServerRequest) => {
          const token = req.headers.authorization;
          return token === "Bearer peer" || token === "Bearer limited"
            ? Effect.succeed({ sessionId: "link", peerLink: true, access: token === "Bearer peer" ? "full-access" : "read-only" })
            : Effect.fail("no session");
        },
      } as never),
      Layer.succeed(PeerLinks, { names: Effect.succeed([]) } as never),
      Layer.succeed(ServerConfig, {} as never),
      Layer.succeed(ServerSettingsService, { getSettings: Effect.succeed({}) } as never),
    ))), { disableLogger: true });
    const post = async (side: string, token: string, remoteAddress = "127.0.0.1") => (await router.handler(Object.assign(new Request(`http://fixture/rubato/peer-worker/${side}`, {
      method: "POST", body: JSON.stringify({ action: "discover" }), headers: { authorization: `Bearer ${token}` },
    }), { remoteAddress }))).status;
    try {
      expect(await post("forward", "peer")).toBe(403);
      expect(await post("forward", rubatoLocalBridgeToken(), "10.1.2.3")).toBe(403);
      expect(await post("forward", rubatoLocalBridgeToken(), "::1")).toBe(200);
      expect(await post("forward", rubatoLocalBridgeToken())).toBe(200);
      expect(await post("worker", rubatoLocalBridgeToken())).toBe(401);
      expect(await post("worker", "limited")).toBe(403);
      expect(await post("worker", "peer")).toBe(503); // Authorized, no worker module configured.
    } finally { await router.dispose(); }
  });
  it.skipIf(!process.env.RUBATO_WORKER_FIXTURE)("rejects forged file paths and unknown job IDs through the authenticated route", async () => {
    const bridgeModule = process.env.RUBATO_WORKER_FIXTURE;
    const router = HttpRouter.toWebHandler(rubatoPeerWorkerLayer.pipe(Layer.provideMerge(Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(EnvironmentAuth, { authenticateMcpClient: () => Effect.succeed({ sessionId: "link", peerLink: true, access: "full-access" }) } as never),
      Layer.succeed(PeerLinks, {} as never),
      Layer.succeed(ServerConfig, { stateDir: process.cwd() } as never),
      Layer.succeed(ServerSettingsService, { getSettings: Effect.succeed({ providerInstances: {
        instance: { driver: "rubato-pi", config: { bridgeModule } },
      } }) } as never),
    ))), { disableLogger: true });
    const scope = crypto.randomUUID();
    const post = (body: object) => router.handler(new Request("http://fixture/rubato/peer-worker/worker", {
      method: "POST", body: JSON.stringify({ scope, ...body }),
    }));
    try {
      const probe = await post({ action: "probe" });
      const { capabilities } = await probe.json() as { capabilities: Record<string, string> };
      expect(capabilities.deep_research).toBeTruthy();
      const response = await post({ action: "start", name: "deep_research", backend: capabilities.deep_research,
        params: { question: "review", attachments: [{ name: "../escape", data: "YQ==" }] } });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Invalid worker attachment");
      expect(await (await post({ action: "status", id: crypto.randomUUID() })).text()).toContain("not found");
    } finally { await router.dispose(); }
  });
  it("requires a full-access peer session, not a regular MCP client or limited link", () => {
    expect(canHostWorker({ peerLink: false, access: "full-access" })).toBe(false);
    expect(canHostWorker({ peerLink: true, access: "auto" })).toBe(false);
    expect(canHostWorker({ peerLink: true, access: "full-access" })).toBe(true);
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
      return Response.json({ capabilities: { browser_agent: "aside" } });
    }) as typeof fetch;
    const run = (action: string, environmentId?: string) => Effect.runPromise(forwardWorker(links, {
      action, environmentId, url: "https://unpaired",
    }, send));
    await expect(run("discover")).resolves.toMatchObject({ peers: [{ capabilities: { browser_agent: "aside" } }, { capabilities: null }] });
    await expect(run("start", "read")).rejects.toThrow();
    await expect(run("start", "unknown")).rejects.toThrow();
    await run("start", "mac");
    expect(sent).toEqual(Array(2).fill("https://paired/rubato/peer-worker/worker"));
  });
});
