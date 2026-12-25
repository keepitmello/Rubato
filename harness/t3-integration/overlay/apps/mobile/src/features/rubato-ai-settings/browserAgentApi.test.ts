import type { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const postRubato = vi.hoisted(() => vi.fn());
vi.mock("../companions/rubatoHttp", () => ({
  postRubato,
}));

import {
  browserBackendDescription,
  browserBackendLabel,
  fetchBrowserAgentStatus,
  hostPlatformLabel,
  isBrowserBackendSelectable,
  updateBrowserAgentBackend,
} from "./browserAgentApi";

const envId = "mac-1" as EnvironmentId;

describe("browserAgentApi", () => {
  beforeEach(() => {
    postRubato.mockReset();
    postRubato.mockResolvedValue({});
  });

  it("formats backend labels, descriptions, host platforms, and selectability", () => {
    expect(browserBackendLabel("ego")).toBe("ego (lite)");
    expect(browserBackendLabel("aside")).toBe("Aside");
    expect(hostPlatformLabel("darwin")).toBe("macOS");
    expect(hostPlatformLabel("win32")).toBe("Windows");
    expect(hostPlatformLabel("linux")).toBe("Linux");

    const unsupported = { asideSupported: false, installed: { ego: true, aside: false } };
    expect(isBrowserBackendSelectable(unsupported, "ego")).toBe(true);
    expect(isBrowserBackendSelectable(unsupported, "aside")).toBe(false);
    expect(browserBackendDescription(unsupported, "aside")).toContain("Not supported");
    expect(browserBackendDescription(unsupported, "ego")).toBe("Runs locally with no extra account.");

    const missing = { asideSupported: true, installed: { ego: false, aside: false } };
    expect(isBrowserBackendSelectable(missing, "aside")).toBe(true);
    expect(browserBackendDescription(missing, "ego")).toContain("Not installed");
    expect(browserBackendDescription(missing, "aside")).toContain("Not installed");
  });

  it("calls /rubato/browser-agent status and update routes", async () => {
    await fetchBrowserAgentStatus(envId);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/browser-agent",
      "status",
      {},
      expect.objectContaining({ waitForConnectionMs: 15_000 }),
    );

    await updateBrowserAgentBackend(envId, "aside");
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/browser-agent",
      "update",
      { backend: "aside" },
      expect.objectContaining({ waitForConnectionMs: 15_000 }),
    );
  });
});
