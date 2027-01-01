import { describe, expect, it } from "vite-plus/test";
import {
  companionHostLabel,
  normalizeCompanionHostSetting,
  resolveCompanionHostEnvironmentId,
  shouldDisablePreviousCompanionHost,
} from "./rubatoCompanionHost.ts";

describe("rubatoCompanionHost", () => {
  it("defaults to primary when unset, empty, local, or equal to primary", () => {
    expect(resolveCompanionHostEnvironmentId(undefined, "env-local", ["env-local"])).toBe("env-local");
    expect(resolveCompanionHostEnvironmentId("", "env-local", ["env-local"])).toBe("env-local");
    expect(resolveCompanionHostEnvironmentId("local", "env-local", ["env-local"])).toBe("env-local");
    expect(resolveCompanionHostEnvironmentId("env-local", "env-local", ["env-local"])).toBe("env-local");
  });

  it("routes to a connected remote environment", () => {
    expect(resolveCompanionHostEnvironmentId("env-oci", "env-local", ["env-local", "env-oci"])).toBe("env-oci");
    expect(resolveCompanionHostEnvironmentId("env-oci", "env-local", new Set(["env-oci"]))).toBe("env-oci");
  });

  it("returns null instead of falling back to local when configured remote is offline", () => {
    expect(resolveCompanionHostEnvironmentId("env-oci", "env-local", ["env-local"])).toBeNull();
    expect(resolveCompanionHostEnvironmentId("env-oci", "env-local", [])).toBeNull();
  });

  it("normalizes primary/local to undefined for clean client settings", () => {
    expect(normalizeCompanionHostSetting("local", "env-local")).toBeUndefined();
    expect(normalizeCompanionHostSetting("env-local", "env-local")).toBeUndefined();
    expect(normalizeCompanionHostSetting("  ", "env-local")).toBeUndefined();
    expect(normalizeCompanionHostSetting("env-oci", "env-local")).toBe("env-oci");
  });

  it("disables previous host only when switching between two distinct hosts", () => {
    expect(shouldDisablePreviousCompanionHost("env-local", "env-oci")).toBe(true);
    expect(shouldDisablePreviousCompanionHost("env-oci", "env-local")).toBe(true);
    expect(shouldDisablePreviousCompanionHost("env-local", "env-local")).toBe(false);
    expect(shouldDisablePreviousCompanionHost(null, "env-oci")).toBe(false);
  });

  it("formats labels for primary, named remote, and fallback id", () => {
    const envs = [
      { id: "env-local", label: "MacBook", connected: true },
      { id: "env-oci", label: "oci-rubato", connected: true },
    ];
    expect(companionHostLabel("env-local", "env-local", envs, "This device")).toBe("This device");
    expect(companionHostLabel("env-oci", "env-local", envs, "This device")).toBe("oci-rubato");
    expect(companionHostLabel("env-unknown", "env-local", envs, "This device")).toBe("env-unknown");
  });
});
