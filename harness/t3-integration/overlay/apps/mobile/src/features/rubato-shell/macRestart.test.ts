import { describe, expect, it } from "vite-plus/test";

import { describeMacRestart, MAC_RESTART_RESULT_MS, MAC_RESTART_START_MS, macRestartLine, type MacRestartStatus } from "./macRestart";

const idle: MacRestartStatus = { busy: false, job: null, result: null, log: "/mac/update.log" };

describe("describeMacRestart", () => {
  it("follows one restart from rebuilding through the Mac's absence to its result", () => {
    expect(describeMacRestart(null, idle)).toEqual({ phase: "idle" });
    expect(describeMacRestart("t1", { ...idle, busy: true, job: { token: "t1", stage: "building", now: false } })).toEqual({ phase: "building" });
    expect(describeMacRestart("t1", null)).toEqual({ phase: "reconnecting" });
    expect(describeMacRestart("t1", { ...idle, result: { token: "t1", kind: "restart", status: "succeeded", message: null } })).toEqual({ phase: "succeeded" });
  });

  it("offers restarting now only while running work holds it", () => {
    expect(describeMacRestart("t1", { ...idle, busy: true, job: { token: "t1", stage: "draining", now: false } })).toEqual({ phase: "draining", now: false });
  });

  it("says where to look when it failed, and ignores another job's result", () => {
    const failed = describeMacRestart("t1", { ...idle, result: { token: "t1", kind: "restart", status: "failed", message: "build broke" } });
    expect(macRestartLine(failed)).toBe("The restart failed: build broke. The log on that computer is at /mac/update.log.");
    expect(describeMacRestart("t1", { ...idle, result: { token: "old", kind: "update", status: "failed", message: "x" } })).toEqual({ phase: "building" });
  });

  it("stops waiting when the Mac answers but never started this job", () => {
    expect(describeMacRestart("t1", idle, MAC_RESTART_START_MS - 1)).toEqual({ phase: "building" });
    expect(describeMacRestart("t1", idle, MAC_RESTART_START_MS)).toEqual({ phase: "unconfirmed" });
    const running = { ...idle, busy: true, job: { token: "t1", stage: "building" as const, now: false } };
    expect(describeMacRestart("t1", running, MAC_RESTART_START_MS)).toEqual({ phase: "building" });
  });

  it("does not wait forever when the Mac cannot be reached", () => {
    expect(describeMacRestart("t1", null, MAC_RESTART_RESULT_MS - 1)).toEqual({ phase: "reconnecting" });
    expect(describeMacRestart("t1", null, MAC_RESTART_RESULT_MS)).toEqual({ phase: "unconfirmed" });
  });

  it("follows a packaged app's restart, which has no job and no log", () => {
    const packaged: MacRestartStatus = { busy: true, job: null, result: null, log: null };
    expect(describeMacRestart("t1", packaged)).toEqual({ phase: "building" });
    const running = { ...packaged, result: { token: "t1", kind: "restart" as const, status: "running" as const, message: null } };
    expect(describeMacRestart("t1", running, MAC_RESTART_START_MS * 3)).toEqual({ phase: "building" });
    const failed = describeMacRestart("t1", { ...running, busy: false, result: { ...running.result, status: "failed", message: "A companion call is in progress" } });
    expect(macRestartLine(failed)).toBe("The restart failed: A companion call is in progress.");
  });
});
