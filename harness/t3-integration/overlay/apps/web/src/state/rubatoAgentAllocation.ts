import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/**
 * Settings > Models > Agent allocation, served by src/models/service.mjs. The file and every rule
 * about it live in harness/pi-runtime/features/session-link/agent-allocation.mjs.
 */
const MODELS_ROUTE = "/rubato/models";

export const SEAT_IDS = [
  "leadMain",
  "leadLight",
  "owner",
  "verifier",
  "subagentMain",
  "subagentLight",
  "workerMain",
  "workerLight",
] as const;
export type SeatId = (typeof SEAT_IDS)[number];

export type AllocationEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AllocationEntry {
  readonly model: string;
  readonly effort: AllocationEffort | null;
}

export interface AllocationSeat {
  readonly models: readonly AllocationEntry[];
}

export type AllocationRule =
  | { readonly kind: "fixed"; readonly work: string; readonly model: string; readonly effort: AllocationEffort | null }
  | { readonly kind: "avoid"; readonly seat: SeatId; readonly models: readonly string[] }
  | { readonly kind: "approval"; readonly models: readonly string[] }
  | { readonly kind: "note"; readonly text: string };

export interface Allocation {
  /** null: the seat follows another (or, for a lead seat, the connected-provider default). */
  readonly seats: Readonly<Record<SeatId, AllocationSeat | null>>;
  readonly rules: readonly AllocationRule[];
  /** When true, prefer models with more remaining quota. Defaults to false (spread work evenly and ignore 0% credit limits). */
  readonly considerQuota?: boolean;
}

export interface DefaultsUpdateInfo {
  /** True when a saved allocation or Dream model ladder can adopt newer recommendations. */
  readonly available: boolean;
  readonly version: number;
  readonly acknowledgedVersion: number | null;
  readonly summary: string;
  readonly targets?: { readonly allocation: boolean; readonly dream: boolean };
}

export function defaultsUpdateImpact({ targets }: DefaultsUpdateInfo): string {
  if (!targets?.dream) return "Adopting resets your model pools. Your rules and notes stay.";
  if (!targets.allocation) return "Adopting resets your Memory Dream models. Your other settings stay.";
  return "Adopting resets your model pools and Memory Dream models. Your rules and notes stay.";
}

export interface AgentAllocationStatus {
  /** What the file says; null when there is no file. */
  readonly stored: Allocation | null;
  /** In force: unset lead seats filled from `defaults`. */
  readonly allocation: Allocation;
  readonly defaults: Allocation;
  /** Per-seat recommended entries (subscription + API) for dropdown badges and effort defaults. */
  readonly recommendedModels?: Readonly<Record<SeatId, readonly AllocationEntry[]>>;
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
  readonly hasCustomSeats?: boolean;
  readonly defaultsUpdate?: DefaultsUpdateInfo;
}

function call(environmentId: EnvironmentId | null, action: string, body: Record<string, unknown> = {}) {
  return postRubato<AgentAllocationStatus>(environmentId, MODELS_ROUTE, action, body, "agent allocation settings");
}

export const rubatoAgentAllocation = {
  status: (env: EnvironmentId | null) => call(env, "allocation-status"),
  update: (env: EnvironmentId | null, allocation: Allocation) =>
    call(env, "allocation-update", {
      seats: allocation.seats,
      rules: allocation.rules,
      considerQuota: allocation.considerQuota ?? false,
    }),
  adoptDefaults: (env: EnvironmentId | null) =>
    call(env, "allocation-update", { adoptDefaults: true }),
  dismissDefaultsUpdate: (env: EnvironmentId | null) =>
    call(env, "allocation-update", { dismissDefaultsUpdate: true }),
  reset: (env: EnvironmentId | null) => call(env, "allocation-update", { reset: true }),
};
