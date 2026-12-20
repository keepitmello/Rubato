// @effect-diagnostics nodeBuiltinImport:off
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthFilesystemReadScope, AuthStandardClientScopes } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, type HttpServerRequest } from "effect/http";
import { expect, it } from "vite-plus/test";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { ServerConfig } from "./config.ts";
import { ServerEnvironment } from "./environment/ServerEnvironment.ts";
import { ProjectService } from "./project/ProjectService.ts";
import { rubatoProjectTransferRouteLayer } from "./RubatoProjectTransferRoute.ts";

it("checks the session, grant, server identity and registered folder before returning a project manifest", async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "transfer-route-")));
  const workspaceRoot = path.join(dir, "project");
  const dependencies = Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(EnvironmentAuth, {
      authenticateHttpRequest: (req: HttpServerRequest.HttpServerRequest) => req.headers.cookie
        ? Effect.succeed({ scopes: req.headers.cookie === "desktop" ? AuthStandardClientScopes : [AuthFilesystemReadScope] })
        : Effect.fail("missing"),
    } as never),
    Layer.succeed(ServerEnvironment, { getEnvironmentId: Effect.succeed("this-device") } as never),
    Layer.succeed(ServerConfig, { stateDir: path.join(dir, "state") } as never),
    Layer.succeed(ProjectService, { listShells: () => Effect.succeed([{ workspaceRoot }]) } as never),
  );
  const router = HttpRouter.toWebHandler(rubatoProjectTransferRouteLayer.pipe(Layer.provideMerge(dependencies)),
    { disableLogger: true });
  const scan = (cookie: string, override = {}) => router.handler(new Request("http://fixture/rubato/project-transfer/scan", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
      workspaceRoot, environmentId: "this-device", operation: "sync", peer: { environmentId: "other", workspaceRoot: "/other" },
      ...override,
    }),
  }));
  try {
    await fs.mkdir(workspaceRoot);
    await fs.writeFile(path.join(workspaceRoot, "sample"), "project");
    expect((await scan("")).status).toBe(401);
    expect((await scan("restricted")).status).toBe(403);
    expect((await scan("desktop", { environmentId: "other" })).status).toBe(409);
    expect((await scan("desktop", { workspaceRoot: path.join(dir, "unknown") })).status).toBe(409);
    expect(await (await scan("desktop")).json()).toMatchObject({ exists: true, files: { sample: expect.any(String) } });
  } finally {
    await router.dispose();
    await fs.rm(dir, { recursive: true });
  }
});
