import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { OrchestratorThreadAlreadyExistsError } from "./Orchestrator.ts";
import { launchThreadIdInUse } from "./rubatoLaunchThreadIdInUse.ts";
import { ThreadLaunchError } from "./ThreadLaunchService.ts";

const commandId = CommandId.make("launch-command");
const projectId = ProjectId.make("project");
const threadId = ThreadId.make("thread-held-by-an-older-launch");
const alreadyExists = new OrchestratorThreadAlreadyExistsError({ commandId, threadId });

describe("launchThreadIdInUse", () => {
  it("flags a create that hit a thread id another thread already holds", () => {
    const error = new ThreadLaunchError({
      operation: "create-thread",
      commandId,
      projectId,
      threadId,
      cause: alreadyExists,
    });
    expect(launchThreadIdInUse(error)).toBe(true);
  });

  it("leaves other create failures alone", () => {
    const error = new ThreadLaunchError({
      operation: "create-thread",
      commandId,
      projectId,
      threadId,
      cause: new Error("database is locked"),
    });
    expect(launchThreadIdInUse(error)).toBe(false);
  });

  it("leaves a reused thread's update alone", () => {
    const error = new ThreadLaunchError({
      operation: "update-thread",
      commandId,
      projectId,
      threadId,
      cause: alreadyExists,
    });
    expect(launchThreadIdInUse(error)).toBe(false);
  });
});
