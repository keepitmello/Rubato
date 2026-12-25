// Mobile API client and pure helpers for Browser agent settings (/rubato/browser-agent/*).
import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "../companions/rubatoHttp";

const BROWSER_AGENT_ROUTE = "/rubato/browser-agent";
const CONNECTION_WAIT_MS = 15_000;

export type BrowserAgentBackend = "ego" | "aside";

export interface BrowserAgentSettingsStatus {
  readonly backend: BrowserAgentBackend;
  readonly savedBackend?: BrowserAgentBackend | null;
  readonly effectiveBackend: BrowserAgentBackend;
  readonly defaultBackend: BrowserAgentBackend;
  readonly asideSupported: boolean;
  readonly validBackends?: readonly BrowserAgentBackend[];
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
  readonly platform: string;
  readonly installed: {
    readonly aside: boolean;
    readonly ego: boolean;
  };
}

export const BROWSER_AGENT_BACKENDS: readonly BrowserAgentBackend[] = ["ego", "aside"];

export function browserBackendLabel(backend: BrowserAgentBackend): string {
  return backend === "aside" ? "Aside" : "ego (lite)";
}

export function isBrowserBackendSelectable(
  status: Pick<BrowserAgentSettingsStatus, "asideSupported">,
  backend: BrowserAgentBackend,
): boolean {
  return backend === "ego" || status.asideSupported;
}

export function browserBackendDescription(
  status: Pick<BrowserAgentSettingsStatus, "asideSupported" | "installed">,
  backend: BrowserAgentBackend,
): string {
  if (backend === "ego") {
    return status.installed.ego
      ? "Runs locally with no extra account."
      : "Runs locally with no extra account. Not installed on this host yet.";
  }
  if (!status.asideSupported) {
    return "Not supported on this host.";
  }
  return status.installed.aside
    ? "Uses its built-in browser."
    : "Uses its built-in browser. Not installed on this host yet.";
}

export function hostPlatformLabel(platform: string): string {
  if (platform === "darwin") return "macOS";
  if (platform === "win32") return "Windows";
  if (platform === "linux") return "Linux";
  return platform || "Unknown";
}

export function fetchBrowserAgentStatus(
  environmentId: EnvironmentId,
  options?: { readonly signal?: AbortSignal },
): Promise<BrowserAgentSettingsStatus> {
  return postRubato<BrowserAgentSettingsStatus>(environmentId, BROWSER_AGENT_ROUTE, "status", {}, {
    waitForConnectionMs: CONNECTION_WAIT_MS,
    signal: options?.signal,
  });
}

export function updateBrowserAgentBackend(
  environmentId: EnvironmentId,
  backend: BrowserAgentBackend,
): Promise<BrowserAgentSettingsStatus> {
  return postRubato<BrowserAgentSettingsStatus>(
    environmentId,
    BROWSER_AGENT_ROUTE,
    "update",
    { backend },
    { waitForConnectionMs: CONNECTION_WAIT_MS },
  );
}
