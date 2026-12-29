import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type ProviderInstanceId, type ThreadId } from "@t3tools/contracts";
import {
  PEER_BRIDGE_ACTIONS,
  buildPeerInvocationScope,
  createClientCommandRelay,
  isPeerBridgeAction,
} from "./RubatoPeerRoute.ts";

describe("RubatoPeerRoute", () => {
  it("recognizes supported peer bridge actions and rejects unknown ones", () => {
    expect([...PEER_BRIDGE_ACTIONS]).toEqual([
      "links",
      "capabilities",
      "delegate",
      "status",
      "cancel",
      "read_thread",
      "send_thread",
      "projects",
      "local_project_paths",
      "bootstrap_local_project",
      "create_project",
      "work_location",
      "schedule",
      "client_poll",
      "client_reply",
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

  it("relays work-location commands to a polling desktop client and returns replies or errors", async () => {
    const relay = createClientCommandRelay({ pollTimeoutMs: 500, waitForClientMs: 50 });
    expect(relay.hasActiveClient()).toBe(false);
    await expect(relay.dispatch({ kind: "list_work_locations" }, 500)).rejects.toThrow(
      /No open Rubato desktop window/,
    );

    const pollPromise = relay.poll(500);
    expect(relay.hasActiveClient()).toBe(true);
    const dispatchPromise = relay.dispatch(
      { kind: "link_work_location", targetEnvironmentId: "WY-DESKTOP", targetWorkspaceRoot: "/home/keepi/code/app" },
      500,
    );
    const polled = await pollPromise;
    expect(polled.request?.command.kind).toBe("link_work_location");
    const delivered = relay.reply({
      id: polled.request!.id,
      ok: true,
      data: { memorySynced: true, createdRemoteProject: true },
    });
    expect(delivered).toEqual({ delivered: true });
    await expect(dispatchPromise).resolves.toEqual({ memorySynced: true, createdRemoteProject: true });

    const pollErr = relay.poll(500);
    const dispatchErr = relay.dispatch({ kind: "reset_work_location" }, 500);
    const polledErr = await pollErr;
    relay.reply({ id: polledErr.request!.id, ok: false, error: "Target device is offline." });
    await expect(dispatchErr).rejects.toThrow(/Target device is offline/);
  });
});
