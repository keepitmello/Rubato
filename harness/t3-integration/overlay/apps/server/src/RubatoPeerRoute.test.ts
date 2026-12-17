import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type ProviderInstanceId, type ThreadId } from "@t3tools/contracts";
import {
  PEER_BRIDGE_ACTIONS,
  buildPeerInvocationScope,
  isPeerBridgeAction,
} from "./RubatoPeerRoute.ts";

describe("RubatoPeerRoute", () => {
  it("recognizes all 7 supported peer bridge actions and rejects unknown ones", () => {
    expect([...PEER_BRIDGE_ACTIONS]).toEqual([
      "links",
      "capabilities",
      "delegate",
      "status",
      "cancel",
      "read_thread",
      "send_thread",
    ]);
    for (const action of PEER_BRIDGE_ACTIONS) {
      expect(isPeerBridgeAction(action)).toBe(true);
    }
    expect(isPeerBridgeAction("unknown")).toBe(false);
    expect(isPeerBridgeAction("")).toBe(false);
  });

  it("builds a thread-scoped invocation scope when caller thread is present", () => {
    const scope = buildPeerInvocationScope({
      environmentId: EnvironmentId.make("env-mac"),
      thread: {
        threadId: "thread-1" as ThreadId,
        providerInstanceId: "rubato-pi:default" as ProviderInstanceId,
        providerSessionId: "run-1",
      },
      now: 1700000000000,
    });
    expect(scope.environmentId).toBe("env-mac");
    expect(scope.linkedEnvironments).toBe(true);
    expect(scope.capabilities.has("orchestration")).toBe(true);
    expect(scope.thread?.threadId).toBe("thread-1");
    expect(scope.client).toBeUndefined();
  });

  it("falls back to full-access local bridge client scope when no thread is active", () => {
    const scope = buildPeerInvocationScope({
      environmentId: EnvironmentId.make("env-mac"),
      now: 1700000000000,
    });
    expect(scope.thread).toBeUndefined();
    expect(scope.client).toEqual({
      sessionId: "rubato-local-bridge",
      label: "Rubato Peer Bridge",
      access: "full-access",
    });
  });
});
