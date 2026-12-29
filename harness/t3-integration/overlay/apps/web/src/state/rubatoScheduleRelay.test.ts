import { expect, it, vi } from "vite-plus/test";
import { relaySchedule } from "./rubatoScheduleRelay";

const post = vi.hoisted(() => vi.fn());
vi.mock("./rubatoSchedule", () => ({ callSchedule: post }));
vi.mock("./session", () => ({ readEnvironmentScope: () => true }));

const deps = {
  primaryEnvironmentId: () => "mac",
  environments: () => [
    { environmentId: "mac", label: "Laptop", connection: { phase: "connected" } },
    { environmentId: "vm", label: "Remote", connection: { phase: "connected" } },
    { environmentId: "other", label: "Remote", connection: { phase: "offline" } },
  ],
  projects: () => [],
  createProject: async () => ({ _tag: "Success" }),
};

it("does not send a write to an ambiguous, missing, or unavailable machine", async () => {
  for (const environment of ["remote", "missing", "other", "", null]) {
    await expect(relaySchedule({ operation: "create", environment }, deps)).rejects.toThrow();
  }
  expect(post).not.toHaveBeenCalled();
});

it("keeps partial reads scoped and sends a mutation only to the exact owner", async () => {
  post.mockImplementation(async (environment: string) => ({
    tasks: [
      {
        id: "t",
        name: "Task",
        enabled: true,
        nextRunAt: environment === "vm" ? "2026-12-31T00:00Z" : "2026-12-31T12:00Z",
      },
    ],
  }));
  const merged = await relaySchedule({ operation: "list", environment: "*" }, deps);
  expect(merged).toMatchObject({
    unavailable: ["other"],
    tasks: [{ environmentId: "vm" }, { environmentId: "mac" }],
  });
  post.mockClear();
  await relaySchedule({ operation: "update", environment: "vm", taskId: "t", patch: { name: "Review" } }, deps);
  expect(post.mock.calls.map(([id, operation]) => [id, operation])).toEqual([
    ["vm", "list"],
    ["vm", "update"],
  ]);
});
