// @effect-diagnostics globalTimers:off globalDate:off -- Uses native setTimeout/Date.now for a pre-startup Electron proxy probe.
// Guards Electron's defaultSession against hung OS PAC scripts (macOS & Windows) that
// otherwise stall Chromium's first loopback fetch to 127.0.0.1 for 30 seconds
// (Chromium PacFileFetcherImpl::kMaxTimeToWait) on every launch, while keeping working
// and slow-to-warm corporate proxies intact.
import * as Effect from "effect/Effect";
import * as Electron from "electron";

export const DEFAULT_PROXY_PROBE_TIMEOUT_MS = 1_500;
export const DEFAULT_PROXY_RECOVERY_TIMEOUT_MS = 25_000;
export const LOOPBACK_PROXY_PROBE_URL = "http://127.0.0.1:1/";
const RECOVERY_PARTITION = "rubato-proxy-recovery";

export interface ProxyGuardSession {
  readonly resolveProxy: (url: string) => Promise<string>;
  readonly setProxy: (config: Electron.ProxyConfig) => Promise<void>;
}

export type ProxyRecoveryResult =
  | { readonly restored: true; readonly proxy: string; readonly elapsedMs: number }
  | {
      readonly restored: false;
      readonly reason: "aborted" | "no-recovery-session" | "timeout" | "non-direct" | "error";
      readonly proxy?: string;
      readonly message?: string;
    };

export type ProxyGuardResult =
  | { readonly status: "disabled" }
  | { readonly status: "skipped" }
  | { readonly status: "ok"; readonly proxy: string; readonly elapsedMs: number }
  | {
      readonly status: "loopback-proxied-untouched";
      readonly proxy: string;
      readonly elapsedMs: number;
    }
  | {
      readonly status: "direct-fallback";
      readonly reason: "timeout";
      readonly elapsedMs: number;
      readonly recover: (signal?: AbortSignal) => Promise<ProxyRecoveryResult>;
    }
  | { readonly status: "error"; readonly message: string };

export interface ProxyGuardOptions {
  readonly session?: ProxyGuardSession | null;
  readonly createRecoverySession?: () => ProxyGuardSession | null;
  readonly timeoutMs?: number;
  readonly recoveryTimeoutMs?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
}

/**
 * Returns true when Chromium's `session.resolveProxy()` result selects DIRECT first
 * (e.g. "" or "DIRECT" or "DIRECT; PROXY ...").
 */
export function isDirectProxyResult(raw: string): boolean {
  const entries = raw
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (entries.length === 0) return true;
  return entries[0]!.toUpperCase() === "DIRECT";
}

function defaultElectronSession(): ProxyGuardSession | null {
  if (typeof process.versions.electron !== "string") return null;
  const session = Electron.session?.defaultSession;
  if (!session || typeof session.resolveProxy !== "function" || typeof session.setProxy !== "function") {
    return null;
  }
  return session;
}

function defaultRecoverySession(): ProxyGuardSession | null {
  if (typeof process.versions.electron !== "string") return null;
  const fromPartition = Electron.session?.fromPartition;
  if (typeof fromPartition !== "function") return null;
  const session = fromPartition(RECOVERY_PARTITION, { cache: false });
  if (!session || typeof session.resolveProxy !== "function" || typeof session.setProxy !== "function") {
    return null;
  }
  return session;
}

async function resolveProxyWithDeadline(
  session: ProxyGuardSession,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ readonly kind: "ok"; readonly proxy: string } | { readonly kind: "timeout" } | { readonly kind: "aborted" }> {
  if (signal?.aborted) return { kind: "aborted" };
  const TIMEOUT_SENTINEL = Symbol("proxy-probe-timeout");
  const ABORT_SENTINEL = Symbol("proxy-probe-abort");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  try {
    const probePromise = session.resolveProxy(LOOPBACK_PROXY_PROBE_URL);
    // Avoid unhandled rejection if resolveProxy settles after timeout or abort wins the race.
    probePromise.catch(() => undefined);

    const racePromises: Array<Promise<string | typeof TIMEOUT_SENTINEL | typeof ABORT_SENTINEL>> = [
      probePromise,
      new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), timeoutMs);
        timer.unref?.();
      }),
    ];

    if (signal) {
      racePromises.push(
        new Promise<typeof ABORT_SENTINEL>((resolve) => {
          onAbort = () => resolve(ABORT_SENTINEL);
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      );
    }

    const settled = await Promise.race(racePromises);
    if (settled === ABORT_SENTINEL) return { kind: "aborted" };
    if (settled === TIMEOUT_SENTINEL) return { kind: "timeout" };
    return { kind: "ok", proxy: settled };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Probes `session.resolveProxy("http://127.0.0.1:1/")` with a short deadline.
 * - Healthy machines and fast corporate/split-routing PACs answer in milliseconds ->
 *   `defaultSession` is left completely untouched so external proxy policies never change.
 * - Slow or hung PAC scripts (which would stall Chromium's first loopback fetch for 30s) ->
 *   switch `defaultSession` to `direct` immediately before the main window opens, and return
 *   a background `recover()` probe on an isolated ephemeral `system`-mode session. If the
 *   corporate PAC warms up and answers `DIRECT` for loopback, `defaultSession` restores
 *   `mode: "system"` so external corporate routing stays intact.
 */
export async function guardDefaultSessionProxy(
  options: ProxyGuardOptions = {},
): Promise<ProxyGuardResult> {
  const env = options.env ?? process.env;
  if (env.RUBATO_DISABLE_PROXY_GUARD === "1" || env.RUBATO_DISABLE_PROXY_GUARD === "true") {
    return { status: "disabled" };
  }

  const session = options.session !== undefined ? options.session : defaultElectronSession();
  if (!session) return { status: "skipped" };

  const timeoutMs = options.timeoutMs ?? DEFAULT_PROXY_PROBE_TIMEOUT_MS;
  const recoveryTimeoutMs = options.recoveryTimeoutMs ?? DEFAULT_PROXY_RECOVERY_TIMEOUT_MS;
  const createRecoverySession = options.createRecoverySession ?? defaultRecoverySession;
  const now = options.now ?? Date.now;
  const startedAt = now();

  try {
    const outcome = await resolveProxyWithDeadline(session, timeoutMs);
    const elapsedMs = Math.max(0, now() - startedAt);

    if (outcome.kind === "timeout") {
      await session.setProxy({ mode: "direct" });
      const recover = async (signal?: AbortSignal): Promise<ProxyRecoveryResult> => {
        if (signal?.aborted) return { restored: false, reason: "aborted" };
        try {
          const recoverySession = createRecoverySession();
          if (!recoverySession) return { restored: false, reason: "no-recovery-session" };
          const recoveryStarted = now();
          const recoveryOutcome = await resolveProxyWithDeadline(
            recoverySession,
            recoveryTimeoutMs,
            signal,
          );
          if (recoveryOutcome.kind === "aborted") {
            return { restored: false, reason: "aborted" };
          }
          if (recoveryOutcome.kind === "timeout") {
            return { restored: false, reason: "timeout" };
          }
          if (!isDirectProxyResult(recoveryOutcome.proxy)) {
            return { restored: false, reason: "non-direct", proxy: recoveryOutcome.proxy };
          }
          if (signal?.aborted) return { restored: false, reason: "aborted" };
          await session.setProxy({ mode: "system" });
          return {
            restored: true,
            proxy: recoveryOutcome.proxy,
            elapsedMs: Math.max(0, now() - recoveryStarted),
          };
        } catch (error) {
          return {
            restored: false,
            reason: "error",
            message: error instanceof Error ? error.message : String(error),
          };
        }
      };
      return {
        status: "direct-fallback",
        reason: "timeout",
        elapsedMs,
        recover,
      };
    }

    const proxy = outcome.kind === "ok" ? outcome.proxy : "";
    if (isDirectProxyResult(proxy)) {
      return { status: "ok", proxy, elapsedMs };
    }

    // Never overwrite defaultSession with fixed_servers on a fast non-DIRECT answer:
    // doing so would clobber split-routing PAC rules and DIRECT fallbacks for external hosts.
    return {
      status: "loopback-proxied-untouched",
      proxy,
      elapsedMs,
    };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export const guardDefaultSessionProxyEffect = Effect.fn("desktop.rubato.proxyGuard")(
  function* (options: ProxyGuardOptions = {}) {
    const result = yield* Effect.promise(() => guardDefaultSessionProxy(options));
    if (result.status === "direct-fallback") {
      yield* Effect.logWarning(
        "rubato desktop proxy guard temporarily switched to direct after PAC timeout",
        { reason: result.reason, elapsedMs: result.elapsedMs },
      );
      // Background recovery on an isolated ephemeral session so a valid-but-slow corporate
      // PAC restores system routing automatically without blocking startup.
      yield* Effect.promise((signal) => result.recover(signal)).pipe(
        Effect.tap((recovery) =>
          recovery.restored
            ? Effect.logInfo("rubato desktop proxy guard restored system proxy after PAC warmed up", {
                proxy: recovery.proxy,
                elapsedMs: recovery.elapsedMs,
              })
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      return;
    }
    if (result.status === "loopback-proxied-untouched") {
      yield* Effect.logWarning(
        "rubato desktop proxy guard observed non-direct loopback proxy; leaving system policy untouched",
        result,
      );
      return;
    }
    if (result.status === "error") {
      yield* Effect.logWarning("rubato desktop proxy guard probe failed", result);
    }
  },
);
