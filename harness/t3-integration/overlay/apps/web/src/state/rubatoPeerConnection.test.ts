import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { connectDesktopPeer } from "./rubatoPeerConnection";

const primary = EnvironmentId.make("primary");
const peer = EnvironmentId.make("peer");
const state = vi.hoisted(() => ({
  allowed: true, saved: false, removed: false, disabled: false, online: false,
  grant: vi.fn(), prepare: vi.fn(), register: vi.fn(), reaches: vi.fn(),
}));
vi.mock("./environments", () => ({
  readPrimaryEnvironmentId: () => primary,
  readEnvironment: (id: string) => id === primary || state.saved
    ? { connection: { phase: id === primary || state.online ? "connected" : "disconnected" } }
    : null,
}));
vi.mock("./peerLinks", async () => {
  const { Atom } = await import("effect/reactivity");
  return { peerLinkEnvironment: { pairClient: {
    permissionAtom: () => Atom.make(state.allowed), run: state.grant,
  } } };
});
vi.mock("../rpc/atomRegistry", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return { appAtomRegistry: AtomRegistry.make() };
});
vi.mock("@t3tools/client-runtime/connection", async (original) => {
  const actual = await original<typeof import("@t3tools/client-runtime/connection")>();
  return { ...actual, ConnectionOnboarding: {
    ...actual.ConnectionOnboarding, preparePairingRegistration: state.prepare,
  } };
});
vi.mock("../connection/runtime", async () => {
  const { Atom } = await import("effect/reactivity");
  const Layer = await import("effect/Layer");
  const Ref = await import("effect/SubscriptionRef");
  const E = await import("effect/Effect");
  const { ConnectionOnboarding, EnvironmentRegistry } = await import("@t3tools/client-runtime/connection");
  const { Persistence } = await import("@t3tools/client-runtime/platform");
  const entries = await E.runPromise(Ref.make(new Map()));
  return { connectionAtomRuntime: Atom.runtime(Layer.mergeAll(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
      entries, relayGeneration: E.succeed(7), register: state.register,
    } as never),
    Layer.succeed(ConnectionOnboarding.ConnectionOnboarding, { reaches: state.reaches } as never),
    Layer.succeed(Persistence.ConnectionTargetStore, {
      listRemoved: E.sync(() => state.removed ? [peer] : []),
      listDisabled: E.sync(() => state.disabled ? [peer] : []),
    } as never),
  )) };
});

beforeEach(() => {
  vi.stubGlobal("window", { desktopBridge: { getConnectionCatalog: vi.fn() } });
  Object.assign(state, { allowed: true, saved: false, removed: false, disabled: false, online: false });
  state.grant.mockReturnValue(Effect.succeed({
    type: "credential", environmentId: peer, urls: ["wrong", "right"], credential: "one-use",
  }));
  state.reaches.mockImplementation(({ host }) => Effect.succeed(host === "right"));
  state.prepare.mockReturnValue(Effect.succeed("registration"));
  state.register.mockReturnValue(Effect.succeed(true));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("redeems only at a verified host and registers without replacing an existing route", async () => {
  expect(await connectDesktopPeer(primary, peer)).toBe("registered");
  expect(state.grant).toHaveBeenCalledWith(expect.anything(), {
    environmentId: primary, input: { environmentId: peer },
  });
  expect(state.prepare).toHaveBeenCalledWith({
    expectedEnvironmentId: peer, host: "right", pairingCode: "one-use",
  });
  expect(state.register).toHaveBeenCalledWith("registration", { adopt: 7 });
});
it("never grants from web, another machine, a self-link or a session without access", async () => {
  expect(await connectDesktopPeer(peer, primary)).toBe("denied");
  expect(await connectDesktopPeer(primary, primary)).toBe("denied");
  state.allowed = false;
  expect(await connectDesktopPeer(primary, peer)).toBe("denied");
  state.allowed = true;
  vi.stubGlobal("window", {});
  expect(await connectDesktopPeer(primary, peer)).toBe("denied");
  expect(state.grant).not.toHaveBeenCalled();
});
it.each(["removed", "disabled", "saved"] as const)("preserves a %s environment", async (field) => {
  state[field] = true;
  expect(await connectDesktopPeer(primary, peer)).toBe("preserved");
  expect(state.grant).not.toHaveBeenCalled();
});
it("leaves an online environment alone", async () => {
  state.saved = state.online = true;
  expect(await connectDesktopPeer(primary, peer)).toBe("connected");
  expect(state.grant).not.toHaveBeenCalled();
});
it("does not redeem a refused or mismatched grant", async () => {
  for (const grant of [
    { type: "unsupported", environmentId: peer, reason: "link_access" },
    { type: "credential", environmentId: primary },
  ]) {
    state.grant.mockReturnValue(Effect.succeed(grant));
    expect(await connectDesktopPeer(primary, peer)).toBe("denied");
  }
  expect(state.prepare).not.toHaveBeenCalled();
});
it("stops if removed while verifying the address", async () => {
  state.reaches.mockImplementation(() => Effect.sync(() => (state.removed = true)));
  expect(await connectDesktopPeer(primary, peer)).toBe("preserved");
  expect(state.prepare).not.toHaveBeenCalled();
});
it("does not spend a grant when none of the addresses match", async () => {
  state.reaches.mockReturnValue(Effect.succeed(false));
  expect(await connectDesktopPeer(primary, peer)).toBe("unreachable");
  expect(state.prepare).not.toHaveBeenCalled();
});
it("does not return private error details or undo a peer link on failure", async () => {
  state.prepare.mockReturnValue(Effect.fail(new Error("private details")));
  expect(await connectDesktopPeer(primary, peer)).toBe("failed");
  expect(state.register).not.toHaveBeenCalled();
});
it("does not claim a successful registration if another writer won", async () => {
  state.register.mockReturnValue(Effect.succeed(false));
  expect(await connectDesktopPeer(primary, peer)).toBe("preserved");
});
