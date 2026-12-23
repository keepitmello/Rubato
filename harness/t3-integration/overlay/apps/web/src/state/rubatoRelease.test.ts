import type { RubatoReleaseState } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { describeRubatoRelease, runRubatoReleaseAction } from "./rubatoRelease";

const base: RubatoReleaseState = {
  phase: "idle",
  currentVersion: "0.1.47",
  platform: "darwin",
  availableVersion: null,
  downloadedVersion: null,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  notAppliedVersion: null,
};

describe("describeRubatoRelease", () => {
  it("offers a check when idle, up to date or failed", () => {
    expect(describeRubatoRelease(base).action).toBe("check");
    expect(describeRubatoRelease({ ...base, phase: "up-to-date" }).line).toContain("0.1.47");
    const failed = describeRubatoRelease({ ...base, phase: "error", errorContext: "check", message: "Could not check for updates: 404" });
    expect(failed).toMatchObject({ action: "check", tone: "error", line: "Could not check for updates: 404" });
  });

  it("is busy, with no action, while checking, downloading or installing", () => {
    for (const phase of ["checking", "available", "downloading", "installing"] as const) {
      expect(describeRubatoRelease({ ...base, phase, availableVersion: "0.1.48", downloadedVersion: "0.1.48" })).toMatchObject({
        action: "none",
        busy: true,
      });
    }
    const downloading = describeRubatoRelease({ ...base, phase: "downloading", availableVersion: "0.1.48", downloadPercent: 42.6 }).line;
    expect(downloading).toContain("0.1.48");
    expect(downloading).toContain("43%");
  });

  it("offers the install once downloaded, and keeps a refusal's reason beside it", () => {
    const ready = describeRubatoRelease({ ...base, phase: "downloaded", downloadedVersion: "0.1.48" });
    expect(ready).toMatchObject({
      action: "install",
      busy: false,
      icon: "downloaded",
    });
    expect(ready.line).toContain("0.1.48");
    const refused = describeRubatoRelease({
      ...base,
      phase: "downloaded",
      downloadedVersion: "0.1.48",
      errorContext: "install",
      message: "A companion call is on.",
    });
    expect(refused).toMatchObject({ action: "install", tone: "error" });
    expect(refused.line).toContain("A companion call is on.");
  });

  it("says when the last install did not apply", () => {
    const view = describeRubatoRelease({
      ...base,
      notAppliedVersion: "0.1.48",
      message: "Rubato 0.1.48 did not install; this app is still 0.1.47. Try the update again.",
    });
    expect(view).toMatchObject({ action: "check", tone: "error" });
    expect(view.line).toContain("did not install");
  });

  it("does nothing when updates are off", () => {
    expect(describeRubatoRelease({ ...base, phase: "disabled", message: "off" })).toMatchObject({ action: "none", busy: false, line: "off" });
  });
});

describe("runRubatoReleaseAction", () => {
  it("checks or installs through the one bridge and returns a line to show", async () => {
    const bridge = {
      check: vi.fn(async () => ({ ...base, phase: "error" as const, message: "offline" })),
      install: vi.fn(async () => ({ accepted: false, reason: "A companion call is on.", state: null })),
    };
    expect(await runRubatoReleaseAction(bridge, "check")).toBe("offline");
    expect(await runRubatoReleaseAction(bridge, "install")).toBe("A companion call is on.");
    expect(await runRubatoReleaseAction(bridge, "none")).toBeNull();
    expect(bridge.check).toHaveBeenCalledTimes(1);
    expect(bridge.install).toHaveBeenCalledTimes(1);
    bridge.install.mockResolvedValueOnce({ accepted: true, reason: undefined as unknown as string, state: null });
    expect(await runRubatoReleaseAction(bridge, "install")).toBeNull();
  });
});
