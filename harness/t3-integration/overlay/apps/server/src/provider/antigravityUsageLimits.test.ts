import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { agyUsageAccountKey, type AgyUsage } from "./agyUsage.mjs";
import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

const CHECKED_AT = "2026-12-08T15:30:00.000Z";
const WEEKLY = {
  id: "gemini-weekly",
  label: "Gemini · Weekly",
  kind: "weekly",
  usedPercent: 55,
  resetsAt: "2026-12-13T05:06:08.000Z",
  windowDurationMins: 10080,
} as const;

const probeWith = (answer: AgyUsage | Error, profileDirectory?: string) => {
  const asked: unknown[] = [];
  const forgotten: unknown[] = [];
  const probe = makeAntigravityUsageProbe({
    executablePath: "/opt/agy",
    baseEnv: { PATH: "/bin" },
    ...(profileDirectory ? { profileDirectory } : {}),
    read: async (input) => {
      asked.push(input);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    forget: async (input) => {
      forgotten.push(input);
    },
  });
  return { probe, asked, forgotten };
};

it.effect("reads the profile's limits through agy usage and keys them by the login", () =>
  Effect.gen(function* () {
    const { probe, asked } = probeWith({ checkedAt: CHECKED_AT, windows: [WEEKLY] }, "/state/p");
    const limits = yield* (yield* probe).probe;
    expect(asked).toEqual([{ executable: "/opt/agy", env: { PATH: "/bin" }, profileDirectory: "/state/p" }]);
    expect(limits).toEqual({
      checkedAt: CHECKED_AT,
      windows: [WEEKLY],
      credentialFingerprint: agyUsageAccountKey("/state/p"),
    });
  }),
);

it.effect("the login agy already holds is read without a profile", () =>
  Effect.gen(function* () {
    const { probe, asked } = probeWith({ checkedAt: CHECKED_AT, windows: [WEEKLY] });
    yield* (yield* probe).probe;
    expect(asked).toEqual([{ executable: "/opt/agy", env: { PATH: "/bin" } }]);
  }),
);

it.effect("a signed-out profile says so instead of drawing bars", () =>
  Effect.gen(function* () {
    const message = "Sign in with Google to see Antigravity limits.";
    const { probe } = probeWith(
      { checkedAt: CHECKED_AT, windows: [], unavailable: { reason: "unsupported", message } },
      "/state/p",
    );
    expect(yield* (yield* probe).probe).toEqual({
      checkedAt: CHECKED_AT,
      windows: [],
      unavailable: { reason: "unsupported", message },
    });
  }),
);

it.effect("a reader that throws becomes a failed read, not a provider error", () =>
  Effect.gen(function* () {
    const { probe } = probeWith(new Error("spawn failed"), "/state/p");
    const limits = yield* (yield* probe).probe;
    expect(limits.windows).toEqual([]);
    expect(limits.unavailable?.reason).toBe("probeFailed");
  }),
);

it.effect("clearing forgets the profile's kept answer", () =>
  Effect.gen(function* () {
    const { probe, forgotten } = probeWith({ checkedAt: CHECKED_AT, windows: [] }, "/state/p");
    yield* (yield* probe).clear;
    expect(forgotten).toEqual([{ profileDirectory: "/state/p" }]);
  }),
);
