import {
  CommandId,
  OrchestrationV2ThreadLaunchError,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  threadIdAfterFailedDraftLaunch,
  wasLaunchThreadIdInUse,
} from "./rubatoDraftThreadIdInUse";

const oldThreadId = ThreadId.make("thread-held-by-an-older-launch");
const freshThreadId = ThreadId.make("fresh-thread");

// The error crosses the socket, so check it the way the client receives it.
const overTheWire = (error: OrchestrationV2ThreadLaunchError) => {
  const codec = Schema.toCodecJson(OrchestrationV2ThreadLaunchError);
  return Schema.decodeUnknownSync(codec)(
    JSON.parse(JSON.stringify(Schema.encodeSync(codec)(error))),
  );
};

const launchError = (threadIdInUse?: boolean) =>
  new OrchestrationV2ThreadLaunchError({
    commandId: CommandId.make("launch-command"),
    projectId: ProjectId.make("project"),
    message: "Failed to launch thread",
    ...(threadIdInUse === undefined ? {} : { threadIdInUse }),
  });

describe("draft thread id already in use", () => {
  it("is recognized after the launch error crosses the socket", () => {
    expect(wasLaunchThreadIdInUse(overTheWire(launchError(true)))).toBe(true);
  });

  it("is not read into other launch failures", () => {
    expect(wasLaunchThreadIdInUse(overTheWire(launchError()))).toBe(false);
    expect(wasLaunchThreadIdInUse(new Error("Failed to launch thread"))).toBe(false);
  });

  it("gives the draft a fresh id so the next send can start its thread", () => {
    expect(
      threadIdAfterFailedDraftLaunch({
        error: overTheWire(launchError(true)),
        bootstrapThreadDeleted: false,
        threadId: oldThreadId,
        mint: () => freshThreadId,
      }),
    ).toBe(freshThreadId);
  });

  it("keeps the id after any other failure, so a retry reaches the same launch", () => {
    expect(
      threadIdAfterFailedDraftLaunch({
        error: overTheWire(launchError()),
        bootstrapThreadDeleted: false,
        threadId: oldThreadId,
        mint: () => freshThreadId,
      }),
    ).toBe(oldThreadId);
    expect(
      threadIdAfterFailedDraftLaunch({
        error: new Error("socket closed"),
        bootstrapThreadDeleted: true,
        threadId: oldThreadId,
        mint: () => freshThreadId,
      }),
    ).toBe(freshThreadId);
  });
});
