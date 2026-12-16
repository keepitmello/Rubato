import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { browserMirrorAccess } from "./RubatoBrowserMirrorRoute.ts";

vi.mock("./RubatoDeviceRoute.ts", () => ({ isLocalBridgeAuthorized: (req: { bridge: boolean }) => req.bridge }));
vi.mock("./RubatoServiceRoute.ts", () => ({ authorized: () => Effect.succeed(true) }));
vi.mock("./RubatoMemory.ts", () => ({ bridgeModuleOf: vi.fn(), tryBridge: vi.fn() }));

it("even a bridge token accompanied by valid cookies cannot exercise desktop lifecycle authority", async () => {
  const allowed = (action: string, bridge: boolean) =>
    Effect.runPromise(browserMirrorAccess({} as never, { bridge } as never, action));
  for (const action of ["input", "worker-stop", "worker-end", "worker-approve", "worker-reject", "worker-confirm-complete", "worker-reconcile"]) {
    expect((await allowed(action, true))?.status).toBe(401);
    expect(await allowed(action, false)).toBeUndefined();
  }
  expect(await allowed("session-start", true)).toBeUndefined();
});
