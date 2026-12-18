import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  mcpClientScopes,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { canManageMemory } from "./RubatoMemory.ts";

it("requires a device manager for both direct and relayed Memory settings access", () => {
  expect(canManageMemory(AuthStandardClientScopes)).toBe(true);
  expect(canManageMemory(mcpClientScopes("full-access"))).toBe(false);
  for (const scope of [AuthAccessWriteScope, AuthSettingsWriteScope, AuthOrchestrationOperateScope]) {
    expect(canManageMemory(AuthStandardClientScopes.filter(value => value !== scope))).toBe(false);
  }
});
