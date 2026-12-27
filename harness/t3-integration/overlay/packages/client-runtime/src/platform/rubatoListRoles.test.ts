import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ShellHttpSnapshot, OrchestrationV2ShellStreamItem } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { v2ShellSnapshot, v2ThreadShell } from "../state/orchestrationV2TestFixtures.ts";
import { ORCHESTRATION_CACHE_SCHEMA_VERSION } from "./orchestrationCache.ts";
import { decodeStoredShellRows } from "./shellCacheDecoding.ts";
import { makeStoredShellSnapshotEncoder } from "./shellCacheEncoding.ts";

it.effect("keeps classified and legacy rows through compact HTTP, socket and phone cache codecs", () =>
  Effect.gen(function* () {
    const roles = ["ordinary", "companion", "room"] as const;
    const snapshot = { ...v2ShellSnapshot, threads: [
      ...roles.map((rubatoListRole) => ({ ...v2ThreadShell, id: ThreadId.make(rubatoListRole), rubatoListRole })),
      v2ThreadShell,
    ] };
    const http = Schema.toCodecJson(OrchestrationV2ShellHttpSnapshot);
    const socket = Schema.toCodecJson(OrchestrationV2ShellStreamItem);
    const markers = { compactShell: true, idTable: true } as const;
    const received = Schema.decodeUnknownSync(http)(JSON.parse(JSON.stringify(
      Schema.encodeSync(http)({ ...snapshot, ...markers }),
    )));
    const item = Schema.decodeUnknownSync(socket)(JSON.parse(JSON.stringify(
      Schema.encodeSync(socket)({ kind: "snapshot", snapshot, ...markers }),
    )));
    if (item.kind !== "snapshot") throw new Error("expected snapshot");
    const json = yield* makeStoredShellSnapshotEncoder()({
      schemaVersion: ORCHESTRATION_CACHE_SCHEMA_VERSION,
      environmentId: EnvironmentId.make("desktop"),
      snapshot: received,
    });
    const stored = yield* decodeStoredShellRows(JSON.parse(json));
    for (const result of [received, item.snapshot, stored.snapshot]) {
      expect(result.threads.map((thread) => thread.rubatoListRole)).toEqual([...roles, undefined]);
    }
  }),
);
