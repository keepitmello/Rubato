// @effect-diagnostics globalTimers:off -- Plain unit tests for RubatoProxyGuard.
import { describe, expect, it, vi } from "vite-plus/test";
import {
  guardDefaultSessionProxy,
  isDirectProxyResult,
  type ProxyGuardSession,
} from "./RubatoProxyGuard.ts";

describe("RubatoProxyGuard", () => {
  it("leaves healthy DIRECT sessions untouched", async () => {
    const setProxy = vi.fn(async () => undefined);
    const session: ProxyGuardSession = {
      resolveProxy: async () => "DIRECT",
      setProxy,
    };

    const result = await guardDefaultSessionProxy({ session, timeoutMs: 100 });
    expect(result.status).toBe("ok");
    expect(setProxy).not.toHaveBeenCalled();
  });

  it("switches to direct on hung PAC and keeps direct when recovery also times out", async () => {
    const setProxy = vi.fn(async () => undefined);
    const session: ProxyGuardSession = {
      resolveProxy: () => new Promise<string>(() => {}),
      setProxy,
    };
    const deadRecoverySession: ProxyGuardSession = {
      resolveProxy: () => new Promise<string>(() => {}),
      setProxy: vi.fn(async () => undefined),
    };

    const result = await guardDefaultSessionProxy({
      session,
      createRecoverySession: () => deadRecoverySession,
      timeoutMs: 25,
      recoveryTimeoutMs: 25,
    });
    expect(result).toMatchObject({
      status: "direct-fallback",
      reason: "timeout",
    });
    if (result.status === "direct-fallback") {
      expect(await result.recover()).toEqual({ restored: false, reason: "timeout" });
    }
    expect(setProxy).toHaveBeenCalledTimes(1);
    expect(setProxy).toHaveBeenCalledWith({ mode: "direct" });
  });

  it("restores system proxy automatically when a valid but slow corporate PAC warms up", async () => {
    const setProxy = vi.fn(async () => undefined);
    const session: ProxyGuardSession = {
      resolveProxy: () => new Promise<string>(() => {}),
      setProxy,
    };
    const slowHealthyRecoverySession: ProxyGuardSession = {
      resolveProxy: () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve("DIRECT"), 20);
        }),
      setProxy: vi.fn(async () => undefined),
    };

    const result = await guardDefaultSessionProxy({
      session,
      createRecoverySession: () => slowHealthyRecoverySession,
      timeoutMs: 15,
      recoveryTimeoutMs: 200,
    });
    expect(result.status).toBe("direct-fallback");
    expect(setProxy).toHaveBeenNthCalledWith(1, { mode: "direct" });
    if (result.status === "direct-fallback") {
      const recovery = await result.recover();
      expect(recovery.restored).toBe(true);
    }
    expect(setProxy).toHaveBeenNthCalledWith(2, { mode: "system" });
  });

  it("leaves defaultSession untouched on a fast split-routing PAC response", async () => {
    const setProxy = vi.fn(async () => undefined);
    const session: ProxyGuardSession = {
      resolveProxy: async () => "PROXY corp-proxy.local:8080; DIRECT",
      setProxy,
    };

    const result = await guardDefaultSessionProxy({ session, timeoutMs: 100 });
    expect(result.status).toBe("loopback-proxied-untouched");
    expect(setProxy).not.toHaveBeenCalled();
  });

  it("cancels background recovery cleanly without mutating session after abort", async () => {
    const setProxy = vi.fn(async () => undefined);
    const session: ProxyGuardSession = {
      resolveProxy: () => new Promise<string>(() => {}),
      setProxy,
    };
    const recoverySession: ProxyGuardSession = {
      resolveProxy: () => new Promise<string>(() => {}),
      setProxy: vi.fn(async () => undefined),
    };
    const result = await guardDefaultSessionProxy({
      session,
      createRecoverySession: () => recoverySession,
      timeoutMs: 15,
      recoveryTimeoutMs: 500,
    });
    expect(result.status).toBe("direct-fallback");
    if (result.status === "direct-fallback") {
      const controller = new AbortController();
      const pending = result.recover(controller.signal);
      controller.abort();
      expect(await pending).toEqual({ restored: false, reason: "aborted" });
    }
    expect(setProxy).toHaveBeenCalledTimes(1);
  });

  it("respects RUBATO_DISABLE_PROXY_GUARD=1 opt-out", async () => {
    const resolveProxy = vi.fn(async () => "DIRECT");
    const setProxy = vi.fn(async () => undefined);
    const result = await guardDefaultSessionProxy({
      session: { resolveProxy, setProxy },
      env: { RUBATO_DISABLE_PROXY_GUARD: "1" },
    });
    expect(result).toEqual({ status: "disabled" });
    expect(resolveProxy).not.toHaveBeenCalled();
    expect(setProxy).not.toHaveBeenCalled();
  });

  it("classifies SOCKS5 and empty proxy responses accurately", () => {
    expect(isDirectProxyResult("")).toBe(true);
    expect(isDirectProxyResult("DIRECT")).toBe(true);
    expect(isDirectProxyResult("direct; PROXY 10.0.0.1:8080")).toBe(true);
    expect(isDirectProxyResult("SOCKS5 127.0.0.1:1080")).toBe(false);
  });
});
