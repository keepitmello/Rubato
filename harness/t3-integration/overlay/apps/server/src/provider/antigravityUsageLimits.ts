// Antigravity limits on the Usage Limits page, read with agy's own `agy usage --json`
// (agyUsage.mjs). This file never touches agy's login or Google's internal quota API.
import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

import { agyUsageAccountKey, forgetAgyUsage, readAgyUsage } from "./agyUsage.mjs";

export interface AntigravityUsageProbeInput {
  readonly executablePath: string;
  /** The profile whose sign-in to read; omitted for the login agy already holds. */
  readonly profileDirectory?: string;
  readonly baseEnv: NodeJS.ProcessEnv;
  /** Test seam: the shared reader. */
  readonly read?: typeof readAgyUsage;
  readonly forget?: typeof forgetAgyUsage;
}

export const makeAntigravityUsageProbe = (input: AntigravityUsageProbeInput) =>
  Effect.sync(() => {
    const read = input.read ?? readAgyUsage;
    const forget = input.forget ?? forgetAgyUsage;
    const location = input.profileDirectory ? { profileDirectory: input.profileDirectory } : {};
    // Aliases on one login share a profile, so the page draws that account once.
    const credentialFingerprint = agyUsageAccountKey(input.profileDirectory);
    const probe: Effect.Effect<ServerProviderUsageLimits> = Effect.tryPromise({
      try: () => read({ executable: input.executablePath, env: input.baseEnv, ...location }),
      // Only the cache file or the copied sign-in can throw; every case reads as a failed read.
      catch: () => "agyUsageUnreadable" as const,
    }).pipe(
      Effect.map((usage) =>
        usage.unavailable
          ? makeUnavailableUsageLimits({
              checkedAt: usage.checkedAt,
              reason: usage.unavailable.reason,
              message: usage.unavailable.message,
            })
          : { ...makeUsageLimits({ checkedAt: usage.checkedAt, windows: usage.windows }), credentialFingerprint },
      ),
      Effect.timeout("45 seconds"),
      Effect.catch(() =>
        Effect.gen(function* () {
          return makeUnavailableUsageLimits({
            checkedAt: DateTime.formatIso(yield* DateTime.now),
            reason: "probeFailed",
            message: "Could not run agy usage. Refresh provider status to retry.",
          });
        }),
      ),
    );
    const clear: Effect.Effect<void> = Effect.promise(() => forget(location).catch(() => undefined));
    return { probe, clear };
  });
