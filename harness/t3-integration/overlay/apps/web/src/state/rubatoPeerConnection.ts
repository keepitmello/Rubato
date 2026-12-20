import { ConnectionOnboarding, EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment, readPrimaryEnvironmentId } from "./environments";
import { peerLinkEnvironment } from "./peerLinks";

type Target = { source: EnvironmentId; target: EnvironmentId };
type Status = "registered" | "connected" | "preserved" | "denied" | "unreachable" | "failed";

function authorized({ source, target }: Target) {
  return typeof window !== "undefined" &&
    typeof window.desktopBridge?.getConnectionCatalog === "function" &&
    source !== target && source === readPrimaryEnvironmentId() &&
    readEnvironment(source)?.connection.phase === "connected" &&
    appAtomRegistry.get(peerLinkEnvironment.pairClient.permissionAtom(source));
}

const attach = createRuntimeCommand(connectionAtomRuntime, {
  label: "rubato:connect-desktop-peer",
  concurrency: { mode: "singleFlight", key: ({ source, target }: Target) => JSON.stringify([source, target]) },
  execute: (input: Target) => Effect.gen(function* () {
    const { source, target } = input;
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const store = yield* Persistence.ConnectionTargetStore;
    const generation = yield* registry.relayGeneration;
    const mayAdd = Effect.gen(function* () {
      if (!authorized(input) || generation !== (yield* registry.relayGeneration)) return false;
      return !(yield* SubscriptionRef.get(registry.entries)).has(target) &&
        !(yield* store.listDisabled).includes(target) && !(yield* store.listRemoved).includes(target);
    });
    if (!(yield* mayAdd)) return "preserved" as const;

    // The server checks the *current* link's full access, policy and caller scopes.
    // Never ask another machine to pair on our behalf, or return the code to a tool.
    const grant = yield* peerLinkEnvironment.pairClient.run(appAtomRegistry, {
      environmentId: source, input: { environmentId: target },
    });
    if (grant.environmentId !== target) return "denied" as const;
    if (grant.type !== "credential") {
      return grant.reason === "unreachable" ? "unreachable" as const : "denied" as const;
    }
    const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
    for (const host of grant.urls) {
      if (!(yield* onboarding.reaches({ host, environmentId: target }))) continue;
      if (!(yield* mayAdd)) return "preserved" as const;
      const registration = yield* ConnectionOnboarding.preparePairingRegistration({
        host, expectedEnvironmentId: target, pairingCode: grant.credential,
      });
      if (!(yield* mayAdd)) return "preserved" as const;
      // Recheck absence/removal under the registry's lease. Unlike manual pairing,
      // never replace a route, renew an existing credential or re-enable a device.
      return (yield* registry.register(registration, { adopt: generation }))
        ? "registered" as const : "preserved" as const;
    }
    return "unreachable" as const;
  }),
});

/** Only after a desktop link or an explicit local request. Registered is not yet online. */
export async function connectDesktopPeer(source: EnvironmentId, target: EnvironmentId): Promise<Status> {
  try {
    if (!authorized({ source, target })) return "denied";
    const known = readEnvironment(target);
    if (known) return known.connection.phase === "connected" ? "connected" : "preserved";
    const result = await runAtomCommand(appAtomRegistry, attach, { source, target }, {
      reportFailure: false, reportDefect: false,
    });
    return result._tag === "Success" ? result.value : "failed";
  } catch {
    return "failed";
  }
}
