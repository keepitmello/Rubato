import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { createLinkedPairing } from "./linkedPairing";

const now = DateTime.nowUnsafe();
const peer: PeerLinkSummary = {
  environmentId: EnvironmentId.make("oci"), label: "OCI", urls: [], access: "full-access",
  status: "reachable", linkedAt: now, expiresAt: DateTime.add(now, { days: 1 }),
  lastReachedAt: now, lastError: null,
};
function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItemSync: (key: string) => values.get(key) ?? null,
    setItemSync: (key: string, value: string) => { values.set(key, value); },
  };
  const start = vi.fn(async () => ({ type: "connected" } as const));
  return { pairing: createLinkedPairing(storage), start, storage };
}

it("shares a single pairing between hosts, repeated renders and a concurrent tap", async () => {
  const { pairing, start } = setup();
  const work = pairing.connect(peer, false, false, start);
  expect(pairing.connect(peer, false, true, start)).toBe(work);
  expect(await work).toEqual({ type: "connected" });
  pairing.connect(peer, false, false, start);
  expect(start).toHaveBeenCalledTimes(1);
});
it("skips saved, limited, unreachable, failing and expired peers", () => {
  const { pairing, start } = setup();
  pairing.connect(peer, true, false, start);
  pairing.connect({ ...peer, access: "read-only" }, false, false, start);
  pairing.connect({ ...peer, status: "unreachable" }, false, false, start);
  pairing.connect({ ...peer, lastError: "revoked" }, false, false, start);
  pairing.connect({ ...peer, expiresAt: now }, false, false, start);
  expect(start).not.toHaveBeenCalled();
});
it("preserves removal across restarts but allows explicit reconnection", async () => {
  const { pairing, start, storage } = setup();
  pairing.removed(peer.environmentId);
  const next = createLinkedPairing(storage);
  next.connect(peer, false, false, start);
  expect(start).not.toHaveBeenCalled();
  expect(await next.connect(peer, false, true, start)).toEqual({ type: "connected" });
});
it("does not spin on failures; foreground and manual actions can retry", async () => {
  const { pairing, start } = setup();
  start.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
  await pairing.connect(peer, false, false, start);
  pairing.connect(peer, false, false, start);
  expect(start).toHaveBeenCalledTimes(1);
  pairing.foreground();
  await pairing.connect(peer, false, false, start);
  expect(await pairing.connect(peer, false, true, start)).toEqual({ type: "connected" });
  expect(start).toHaveBeenCalledTimes(3);
});
it("does not auto-pair when local dismissal storage is unavailable", () => {
  const { storage, start } = setup();
  const pairing = createLinkedPairing({ ...storage, getItemSync() { throw new Error("storage unavailable"); } });
  pairing.connect(peer, false, false, start);
  expect(start).not.toHaveBeenCalled();
});
