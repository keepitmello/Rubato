import { describe, expect, it } from "vite-plus/test";

import { rubatoSubagentTaskId } from "./rubatoSubagentTask";

describe("rubatoSubagentTaskId", () => {
  it("reads the task id the provider-pi adapter puts on a Rubato agent's card", () => {
    expect(rubatoSubagentTaskId({ nativeId: "rubato:subagent:st_01a2591f" })).toBe("st_01a2591f");
  });
  it("leaves other providers' subagents and malformed ids to T3", () => {
    expect(rubatoSubagentTaskId({ nativeId: "toolu_01abc" })).toBeNull();
    expect(rubatoSubagentTaskId({ nativeId: "rubato:subagent:st_1:item:3" })).toBeNull();
    expect(rubatoSubagentTaskId({ nativeId: "rubato:subagent:../x" })).toBeNull();
    expect(rubatoSubagentTaskId(null)).toBeNull();
  });
});
