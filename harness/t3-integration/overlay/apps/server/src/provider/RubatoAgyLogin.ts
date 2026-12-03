// @effect-diagnostics nodeBuiltinImport:off -- the kept sign-in is one small file copied with plain file calls before agy starts.
// Rubato: the agy instances on one isolated Google login (RUBATO_LOCAL_AGY_LOGIN) share one
// profile and the sign-in stored in it, but T3 keeps a sign-in state per instance. Without this,
// one instance could say signed out while another on the same login says signed in, and signing
// in again on one left the other signed out. So checks of one login run one at a time, a passing
// check or a sign-in has the login's signed-out instances check again, and the stored sign-in that
// lapses after an idle hour (only a running agy renews it) is renewed once for the whole login.
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

export interface AgyLoginMember {
  /** The instance's own login check (its model refresh): true when it ended signed in. */
  readonly check: Effect.Effect<boolean>;
  /** Whether the instance last found the login signed out. */
  readonly signedOut: Effect.Effect<boolean>;
}

interface Login {
  readonly checks: Semaphore.Semaphore;
  readonly renewals: Semaphore.Semaphore;
  readonly members: Map<string, AgyLoginMember>;
  renewedAt: number;
}

/** A failed renewal (no network, a revoked sign-in) waits this long before the next one. */
export const AGY_LOGIN_RENEW_INTERVAL_MS = 10 * 60_000;

const logins = new Map<string, Login>();
// Serializes background startup login/model probes across all Antigravity profiles so
// multiple 1GB PyInstaller agy bundles do not unpack simultaneously during server boot.
const startupProbeGate = Semaphore.makeUnsafe(1);

const TOKEN_FILE = "antigravity-oauth-token";
const KEPT_TOKEN_FILE = ".rubato-kept-oauth-token";

function hasRefreshToken(content: Buffer | undefined): content is Buffer {
  if (content === undefined) return false;
  try {
    const refresh = JSON.parse(content.toString("utf8"))?.token?.refresh_token;
    return typeof refresh === "string" && refresh.length > 0;
  } catch {
    return false;
  }
}

const readOptional = (file: string) => readFile(file).catch((): undefined => undefined);

/**
 * The profile's sign-in lives in one file that any agy started on the profile without its file
 * storage switches can lose (an outside script did on 2026-12-01 and logged the account out).
 * Each launch keeps a copy of a usable sign-in and puts it back when the file is gone; only a
 * sign-out through Rubato drops the copy (forgetAgyProfileToken).
 */
export async function keepAgyProfileToken(acpDirectory: string): Promise<"kept" | "restored" | "none"> {
  const token = path.join(acpDirectory, TOKEN_FILE);
  const kept = path.join(acpDirectory, KEPT_TOKEN_FILE);
  const current = await readOptional(token);
  if (current !== undefined) {
    if (!hasRefreshToken(current)) return "none";
    const previous = await readOptional(kept);
    if (previous === undefined || !previous.equals(current)) {
      const staged = `${kept}.${process.pid}.tmp`;
      await writeFile(staged, current, { mode: 0o600 });
      await rename(staged, kept);
    }
    return "kept";
  }
  const saved = await readOptional(kept);
  if (!hasRefreshToken(saved)) return "none";
  // `wx` leaves a sign-in written meanwhile in place.
  return writeFile(token, saved, { mode: 0o600, flag: "wx" }).then(
    () => "restored" as const,
    () => "none" as const,
  );
}

/** A sign-out through Rubato ends the sign-in for good, so its kept copy goes with it. */
export async function forgetAgyProfileToken(acpDirectory: string): Promise<void> {
  await rm(path.join(acpDirectory, KEPT_TOKEN_FILE), { force: true });
}

/** Adds the instance to its login's profile until the scope closes. */
export const joinAgyLogin = (profileDirectory: string, instanceId: string, member: AgyLoginMember) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      let login = logins.get(profileDirectory);
      if (!login) {
        login = {
          checks: Semaphore.makeUnsafe(1),
          renewals: Semaphore.makeUnsafe(1),
          members: new Map(),
          renewedAt: Number.NEGATIVE_INFINITY,
        };
        logins.set(profileDirectory, login);
      }
      login.members.set(instanceId, member);
    }),
    () =>
      Effect.sync(() => {
        const login = logins.get(profileDirectory);
        if (login?.members.get(instanceId) !== member) return;
        login.members.delete(instanceId);
        if (login.members.size === 0) logins.delete(profileDirectory);
      }),
  );

/** The login's other instances that found it signed out check again, one at a time. */
export const recheckAgyLoginSiblings = Effect.fn("recheckAgyLoginSiblings")(function* (
  profileDirectory: string,
  instanceId: string,
) {
  const login = logins.get(profileDirectory);
  if (!login) return;
  for (const [id, member] of [...login.members]) {
    if (id === instanceId || !(yield* member.signedOut)) continue;
    yield* login.checks.withPermits(1)(member.check);
  }
});

/** One instance's login check, after any other check of the login; a pass rechecks signed-out siblings. */
export const checkAgyLogin = Effect.fn("checkAgyLogin")(function* (
  profileDirectory: string,
  instanceId: string,
) {
  const login = logins.get(profileDirectory);
  const member = login?.members.get(instanceId);
  if (!login || !member) return false;
  const signedIn = yield* login.checks.withPermits(1)(member.check);
  if (signedIn) yield* recheckAgyLoginSiblings(profileDirectory, instanceId);
  return signedIn;
});

/** Startup variant of checkAgyLogin: serialized globally across all profiles so boot stays calm. */
export const checkAgyLoginAtStartup = (profileDirectory: string, instanceId: string) =>
  startupProbeGate.withPermits(1)(checkAgyLogin(profileDirectory, instanceId));

/** Serializes an existing-login startup model refresh behind the same global startup probe gate. */
export const gateAgyStartupRefresh = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  startupProbeGate.withPermits(1)(effect);

/**
 * Renews the login's stored sign-in through this instance's check. Callers that arrive during a
 * renewal wait for it, and the login renews at most once per interval.
 */
export const renewAgyLogin = Effect.fn("renewAgyLogin")(function* (
  profileDirectory: string,
  instanceId: string,
) {
  const login = logins.get(profileDirectory);
  if (!login) return;
  yield* login.renewals.withPermits(1)(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (now - login.renewedAt < AGY_LOGIN_RENEW_INTERVAL_MS) return;
      login.renewedAt = now;
      yield* checkAgyLogin(profileDirectory, instanceId);
    }),
  );
});
