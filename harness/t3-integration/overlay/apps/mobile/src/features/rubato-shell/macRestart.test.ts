import { describe, expect, it } from "vite-plus/test";

import { describeMacRestart, MAC_RESTART_RESULT_MS, MAC_RESTART_START_MS, macRestartLine, macUpdaterLine, type MacRestartStatus } from "./macRestart";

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
    expect(failed).toEqual({ phase: "failed", message: "build broke", log: "/mac/update.log" });
    const line = macRestartLine(failed);
    expect(line).toContain("build broke");
    expect(line).not.toContain("/mac/update.log");
    expect(macRestartLine(failed, "restart", null, "ko")).toContain("build broke");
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
    expect(failed).toEqual({ phase: "failed", message: "A companion call is in progress", log: null });
    expect(macRestartLine(failed)).toContain("A companion call is in progress");
  });
});

describe("a phone's update of a packaged Rubato (macOS or Windows)", () => {
  const running: MacRestartStatus = {
    busy: true,
    job: null,
    result: { token: "u1", kind: "update", status: "running", message: null },
    log: null,
    release: "0.1.47",
    updater: { phase: "downloading", availableVersion: "0.1.48", downloadPercent: 41.7 },
  };

  it("shows the computer's own updater progress while it runs", () => {
    const view = describeMacRestart("u1", running, 5_000);
    expect(view).toEqual({ phase: "building" });
    const downloadLine = macRestartLine(view, "update", running.updater);
    expect(downloadLine).toContain("0.1.48");
    expect(downloadLine).toContain("42%");
    expect(macUpdaterLine({ phase: "installing", downloadedVersion: "0.1.48" })).toContain("0.1.48");
    expect(macUpdaterLine({ phase: "downloaded", downloadedVersion: "0.1.48" })).toContain("0.1.48");
    const reconnecting = macRestartLine({ phase: "reconnecting" }, "update");
    expect(reconnecting).toBeTruthy();
    expect(reconnecting).not.toBe(macRestartLine({ phase: "reconnecting" }, "restart"));
  });

  it("names the active download, not the previous installer still ready on the computer", () => {
    const view = describeMacRestart("u1", running);
    const versions = { availableVersion: "0.2.60", downloadedVersion: "0.2.58" };
    for (const locale of ["ko", "en"]) {
      for (const phase of ["available", "downloading"]) {
        expect(macRestartLine(view, "update", { phase, ...versions }, locale)).toContain("0.2.60");
      }
      for (const phase of ["downloaded", "installing"]) {
        expect(macRestartLine(view, "update", { phase, ...versions }, locale)).toContain("0.2.58");
      }
    }
  });

  it("reports an update's result in its own words", () => {
    const done = describeMacRestart("u1", { ...running, busy: false, result: { token: "u1", kind: "update", status: "succeeded", message: null } });
    expect(macRestartLine(done, "update")).toBeTruthy();
    expect(macRestartLine(done, "update")).not.toBe(macRestartLine(done, "restart"));
    const failed = describeMacRestart("u1", {
      ...running,
      busy: false,
      result: { token: "u1", kind: "update", status: "failed", message: "Rubato 0.1.48 is the newest version" },
    });
    expect(macRestartLine(failed, "update")).toContain("Rubato 0.1.48 is the newest version");
  });
});
