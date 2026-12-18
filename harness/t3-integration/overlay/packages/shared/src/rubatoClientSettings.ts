import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { lock } from "proper-lockfile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { writeFileStringAtomically } from "./atomicWrite.ts";
import { fromLenientJson } from "./schemaJson.ts";
import { resolveSymlinkTarget } from "./symlink.ts";

const decodeDocument = Schema.decodeEffect(fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)));
const decode = Schema.decodeUnknownEffect(ClientSettingsSchema);
const encode = Schema.encodeEffect(ClientSettingsSchema);

export const readRubatoClient = Effect.fnUntraced(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(filePath).pipe(
    Effect.catchIf((e) => e.reason._tag === "NotFound", () => Effect.succeed(null)),
  );
  if (raw === null) return DEFAULT_CLIENT_SETTINGS;
  const doc = yield* decodeDocument(raw);
  const settings = Object.hasOwn(doc, "settings") ? doc.settings : doc;
  // Legacy Rubato files used uiLanguage before T3 added language.
  if (settings && typeof settings === "object" && !Array.isArray(settings) &&
      !("language" in settings) && "uiLanguage" in settings && settings.uiLanguage === "ko") {
    return yield* decode({ ...settings, language: "ko" });
  }
  return yield* decode(settings);
});

// Electron and the local server are different processes. Hold the same lease
// from the fresh read through atomic replacement, not just around the rename.
export const patchRubatoClient = Effect.fnUntraced(function* (filePath: string, patch: Record<string, unknown>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = yield* resolveSymlinkTarget(filePath);
  yield* fs.makeDirectory(path.dirname(target), { recursive: true });
  let compromised = false;
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise(() => lock(target, {
      realpath: false,
      retries: { retries: 60, factor: 1, minTimeout: 50 },
      onCompromised: () => { compromised = true; },
    })),
    () => Effect.gen(function* () {
      const current = yield* readRubatoClient(target);
      const merged: Record<string, unknown> = { ...yield* encode(current), ...patch };
      // IPC preserves undefined when the window clears an optional setting.
      // optionalKey expects an absent property, not a present undefined value.
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete merged[key];
      }
      const next = yield* Schema.decodeUnknownEffect(ClientSettingsSchema, { onExcessProperty: "error" })(merged);
      const contents = JSON.stringify(yield* encode(next), null, 2) + "\n";
      if (compromised) return yield* Effect.fail(new Error("Client settings lock lost"));
      yield* writeFileStringAtomically({ filePath: target, contents });
      return next;
    }),
    (release) => Effect.tryPromise(() => release()).pipe(Effect.ignore),
  );
});
