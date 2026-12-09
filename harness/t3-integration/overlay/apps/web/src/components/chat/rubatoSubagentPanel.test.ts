import { describe, expect, it } from "vite-plus/test";

import { rubatoSubagentTaskOfThread } from "./rubatoSubagentPanel";

describe("rubatoSubagentTaskOfThread", () => {
  it("reads the task id from the child thread T3 derives for a Rubato agent", () => {
    // As stored for a team member's child thread in the app's database.
    expect(
      rubatoSubagentTaskOfThread(
        "thread:provider:rubato-pi:provider-instance:rubato:native-thread:rubato%3Asubagent%3Ast_01a25921",
      ),
    ).toBe("st_01a25921");
  });
  it("leaves every other thread to T3", () => {
    expect(rubatoSubagentTaskOfThread("10668543-dd09-4248-a7d6-cd6f48d5c2df")).toBeNull();
    expect(
      rubatoSubagentTaskOfThread("thread:provider:codex:provider-instance:codex:native-thread:abc"),
    ).toBeNull();
  });
});
