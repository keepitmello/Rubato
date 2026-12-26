// @effect-diagnostics nodeBuiltinImport:off -- unit test uses local temp dir and loopback HTTP server.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_AGY_IDLE_TIMEOUT_MS,
  defaultAgyStateDir,
  hasRubatoAgyPendingWork,
  resolveAgyIdleTimeoutMs,
} from "./RubatoAgyIdle.ts";

describe("RubatoAgyIdle", () => {
  it("defaults to 10 minutes and honors valid RUBATO_AGY_IDLE_TIMEOUT_MS overrides", () => {
    expect(DEFAULT_AGY_IDLE_TIMEOUT_MS).toBe(10 * 60 * 1000);
    expect(resolveAgyIdleTimeoutMs({})).toBe(DEFAULT_AGY_IDLE_TIMEOUT_MS);
    expect(resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "" })).toBe(DEFAULT_AGY_IDLE_TIMEOUT_MS);
    expect(resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "0" })).toBe(DEFAULT_AGY_IDLE_TIMEOUT_MS);
    expect(resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "-50" })).toBe(DEFAULT_AGY_IDLE_TIMEOUT_MS);
    expect(resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "abc" })).toBe(DEFAULT_AGY_IDLE_TIMEOUT_MS);
    expect(resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "1500" })).toBe(1500);
  });

  it("returns false when no live control endpoint exists for the thread", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rubato-agy-idle-"));
    try {
      expect(await hasRubatoAgyPendingWork("thread-missing", { stateDir: dir })).toBe(false);
      writeFileSync(
        path.join(dir, "agy-control-thread-dead.json"),
        JSON.stringify({ url: "http://127.0.0.1:9", token: "Bearer dead", pid: 999999 }),
      );
      expect(
        await hasRubatoAgyPendingWork("thread-dead", {
          stateDir: dir,
          pidIsAlive: () => false,
        }),
      ).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("queries /pending-work with auth and reflects active background work", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rubato-agy-idle-live-"));
    const token = "Bearer test-idle-token";
    let payload = { pending: true, active: 1, undelivered: 0, items: [{ id: "bg-1", description: "bash" }] };
    const server = createServer((req, res) => {
      if (req.url !== "/pending-work" || req.headers.authorization !== token) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server failed to bind");
    try {
      writeFileSync(
        path.join(dir, "agy-control-thread-1.json"),
        JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token, pid: process.pid }),
      );
      expect(await hasRubatoAgyPendingWork("thread-1", { stateDir: dir })).toBe(true);
      payload = { pending: false, active: 0, undelivered: 0, items: [] };
      expect(await hasRubatoAgyPendingWork("thread-1", { stateDir: dir })).toBe(false);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails safe (returns true) when a live control process fails to answer", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rubato-agy-idle-fail-"));
    try {
      writeFileSync(
        path.join(dir, "agy-control-thread-err.json"),
        JSON.stringify({ url: "http://127.0.0.1:1", token: "Bearer tok", pid: process.pid }),
      );
      expect(
        await hasRubatoAgyPendingWork("thread-err", {
          stateDir: dir,
          pidIsAlive: () => true,
          fetchImpl: () => Promise.reject(new Error("transient")),
        }),
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves default userdata/rubato-session-state path without explicit stateDir", async () => {
    const fakeHome = mkdtempSync(path.join(tmpdir(), "rubato-agy-idle-home-"));
    const stateDir = path.join(fakeHome, ".rubato", "t3-home", "userdata", "rubato-session-state");
    mkdirSync(stateDir, { recursive: true });
    const token = "Bearer default-path-token";
    const server = createServer((req, res) => {
      if (req.url !== "/pending-work" || req.headers.authorization !== token) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ pending: true, active: 1, undelivered: 0, items: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server failed to bind");
    try {
      expect(defaultAgyStateDir({ HOME: fakeHome })).toBe(stateDir);
      writeFileSync(
        path.join(stateDir, "agy-control-thread-default.json"),
        JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token, pid: process.pid }),
      );
      // No explicit stateDir passed: must discover the control file via default HOME layout.
      expect(await hasRubatoAgyPendingWork("thread-default", { env: { HOME: fakeHome } })).toBe(true);
    } finally {
      server.close();
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("treats HTTP 403/404 from a live shared daemon as no pending work (stale session token)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rubato-agy-idle-stale-"));
    try {
      writeFileSync(
        path.join(dir, "agy-control-thread-stale.json"),
        JSON.stringify({ url: "http://127.0.0.1:41234", token: "Bearer stale", pid: process.pid }),
      );
      for (const status of [403, 404]) {
        expect(
          await hasRubatoAgyPendingWork("thread-stale", {
            stateDir: dir,
            pidIsAlive: () => true,
            fetchImpl: async () => new Response("", { status }),
          }),
        ).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
