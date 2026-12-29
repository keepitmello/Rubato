import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The companion's room thread (RubatoCompanion.ts companionRoom): the room cannot open an archived
// thread, so the lookup for the current conversation takes it out of the archive.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { companionRoom, peerThread } from "./RubatoCompanion.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const recorder = (archived: boolean, fails = false) => {
  const unarchived: string[] = [];
  return {
    unarchived,
    io: {
      archived: () => Effect.succeed(archived),
      unarchive: (threadId: string) =>
        fails ? Effect.fail(new Refused()) : Effect.sync(() => void unarchived.push(threadId)),
    },
  };
};

describe("companion room", () => {
  it.effect("takes an archived room thread out of the archive", () =>
    Effect.gen(function* () {
      const room = recorder(true);
      expect(yield* companionRoom("roo-thread", room.io)).toBe("roo-thread");
      expect(room.unarchived).toEqual(["roo-thread"]);
    }));

  it.effect("leaves a thread that is not archived alone", () =>
    Effect.gen(function* () {
      const room = recorder(false);
      expect(yield* companionRoom("segno-thread", room.io)).toBe("segno-thread");
      expect(room.unarchived).toEqual([]);
    }));

  it.effect("answers the thread when the unarchive fails, and nothing before the app picks it up", () =>
    Effect.gen(function* () {
      expect(yield* companionRoom("roo-thread", recorder(true, true).io)).toBe("roo-thread");
      const room = recorder(true);
      expect(yield* companionRoom(null, room.io)).toBeNull();
      expect(room.unarchived).toEqual([]);
    }));
});

it("reads only the scoped thread reference from the engine's durable peer handle", async () => {
  const dir = await mkdtemp(join(tmpdir(), "peer-thread-"));
  const env = { RUBATO_PI_CODING_AGENT_DIR: dir };
  try {
    await mkdir(join(dir, "server"));
    await writeFile(join(dir, "server", "remote-leads.json"), JSON.stringify({
      "peer:one": { sessionId: "peer:one", parent: "room", environmentId: "vm", remoteThreadId: "mcp:launch:child", taskId: "task" },
      "peer:invalid": { sessionId: "peer:other", environmentId: "vm", remoteThreadId: "wrong" },
    }));
    expect(await peerThread("peer:one", env)).toEqual({ environmentId: "vm", threadId: "mcp:launch:child" });
    expect(await peerThread("peer:invalid", env)).toBeNull();
    expect(await peerThread("peer:missing", env)).toBeNull();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
