import {
  AuthOrchestrationReadScope, AuthSettingsWriteScope, ClientSettingsSchema, KeybindingRule,
  ServerRemoveKeybindingInput, ServerSettings, ServerSettingsPatch, ServerUpsertKeybindingInput,
  requiredScopesForServerSettingsPatch,
} from "@t3tools/contracts";
import { readRubatoClient, patchRubatoClient } from "@t3tools/shared/rubatoClientSettings";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import desktopCatalog from "../../desktop/gt.config.json" with { type: "json" };
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { ServerConfig } from "./config.ts";
import { Keybindings, ResolvedKeybindingFromConfig } from "./keybindings.ts";
import { authorized, bridgeSettingsResponse } from "./RubatoServiceRoute.ts";
import { redactServerSettingsForClient, ServerSettingsService } from "./serverSettings.ts";

const strict = { onExcessProperty: "error" } as const;
const Language = Schema.Literals(["system", desktopCatalog.defaultLocale, ...desktopCatalog.locales]);
const ClientPatch = Schema.Struct({ ...ClientSettingsSchema.fields, language: Schema.optionalKey(Language) });
const Change = Schema.Struct({ operation: Schema.String, input: Schema.Record(Schema.String, Schema.Unknown) });
function choices(schema: Schema.Top) {
  const doc = Schema.toJsonSchemaDocument(schema, strict);
  return { ...doc.schema, $defs: doc.definitions };
}
// Even a non-sensitive environment variable, CLI argument or HTTP header
// may hold a credential copied from a manual setup. Show names/counts only.
function publicServerValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(publicServerValues);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (key === "args" && Array.isArray(item)) return [key, item.map(() => "[redacted]")];
    if ((key === "env" || key === "headers" || key === "environment") && item && typeof item === "object") {
      return [key, Array.isArray(item) ? item.map((entry) => ({ name: entry?.name, valueRedacted: true }))
        : Object.fromEntries(Object.keys(item).map((name) => [name, "[redacted]"]))];
    }
    return [key, publicServerValues(item)];
  }));
}

const answer = (data: unknown) => Effect.promise(async () =>
  HttpServerResponse.fromWeb(await bridgeSettingsResponse(Response.json(data))),
);
const invalid = () => HttpServerResponse.jsonUnsafe({ error: { code: "invalid-settings", message: "Check the live choices." } }, { status: 400 });
const denied = () => HttpServerResponse.empty({ status: 401 });

export const desktopSettingsHandler = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth;
  const server = yield* ServerSettingsService;
  const bindings = yield* Keybindings;
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const clientFile = path.join(config.stateDir, "client-settings.json");
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const domain = Option.getOrUndefined(HttpServerRequest.toURL(request))?.pathname.split("/").at(-1);
    if (request.method !== "POST" && request.method !== "GET") return HttpServerResponse.empty({ status: 405 });
    if (!(yield* authorized(auth, request, [AuthOrchestrationReadScope]))) return denied();
    const change = request.method === "POST" ? yield* Schema.decodeUnknownEffect(Change, strict)(yield* request.json) : null;
    if (change && !Object.keys(change.input).length) return invalid();
    if (change && domain !== "server" && !(yield* authorized(auth, request, [AuthSettingsWriteScope]))) return denied();
    if (domain === "client") {
      if (change && change.operation !== "patch") return invalid();
      if (change && "language" in change.input && !Schema.is(Language)(change.input.language)) return invalid();
      const settings = yield* change ? patchRubatoClient(clientFile, change.input) : readRubatoClient(clientFile);
      return yield* answer({
        values: yield* Schema.encodeEffect(ClientSettingsSchema)(settings),
        choices: choices(ClientPatch),
      });
    }
    if (domain === "server") {
      if (change && change.operation !== "patch") return invalid();
      const patch = change ? yield* Schema.decodeUnknownEffect(ServerSettingsPatch, strict)(change.input) : null;
      if (patch) {
        for (const scope of requiredScopesForServerSettingsPatch(patch)) {
          if (!(yield* authorized(auth, request, [scope]))) return denied();
        }
      }
      const settings = yield* patch ? server.updateSettings(patch) : server.getSettings;
      const redacted = redactServerSettingsForClient(settings, { secretReferences: false, httpUsageLimitSources: true });
      return yield* answer({
        values: publicServerValues(yield* Schema.encodeEffect(ServerSettings)(redacted)),
        choices: choices(ServerSettingsPatch),
      });
    }
    if (domain !== "keybindings") return HttpServerResponse.empty({ status: 404 });
    if (change) {
      const check = Schema.decodeUnknownEffect(ResolvedKeybindingFromConfig);
      if (change.operation === "upsert") {
        const input = yield* Schema.decodeUnknownEffect(ServerUpsertKeybindingInput, strict)(change.input);
        yield* check(input);
        if (input.replace) yield* check(input.replace);
        yield* bindings.upsertKeybindingRule(input);
      } else if (change.operation === "remove") {
        const input = yield* Schema.decodeUnknownEffect(ServerRemoveKeybindingInput, strict)(change.input);
        yield* check(input);
        yield* bindings.removeKeybindingRule(input);
      } else return invalid();
    }
    const state = yield* bindings.getSnapshot;
    const entries = yield* fs.readFileString(config.keybindingsConfigPath).pipe(
      Effect.flatMap(Schema.decodeEffect(fromLenientJson(Schema.Array(Schema.Unknown)))),
      Effect.orElseSucceed(() => []),
    );
    const custom = entries.flatMap((entry) => Option.toArray(Schema.decodeUnknownOption(KeybindingRule)(entry)));
    return yield* answer({
      values: { custom, resolved: state.keybindings, issues: state.issues.map(({ kind }) => kind) },
      choices: { upsert: choices(ServerUpsertKeybindingInput), remove: choices(ServerRemoveKeybindingInput) },
    });
  }).pipe(Effect.catch(() => Effect.succeed(invalid())));
});

export const rubatoDesktopSettingsRouteLayer = Layer.unwrap(
  Effect.map(desktopSettingsHandler, (handler) => HttpRouter.add("*", "/rubato/desktop/*", handler)),
);
