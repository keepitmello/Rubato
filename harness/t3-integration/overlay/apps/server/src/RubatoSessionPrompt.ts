import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import type { PiBridge } from "./provider/Drivers/RubatoPiDriver.ts";
import { ProviderInstanceRegistry } from "./provider/ProviderInstanceRegistry.ts";
import { piSessionOfThread, rubatoBridge } from "./provider/RubatoPiSessions.ts";
import { authorized } from "./RubatoServiceRoute.ts";
import { ServerConfig } from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { localAgyAgent } from "./provider/RubatoLocalAgy.ts";
import { savePrompt } from "./provider/agyPrompt.mjs";
import { agyThreadPrompt } from "./provider/RubatoAgyThreadPrompt.ts";
import {
  listSessionPrompts,
  registerSessionPrompt,
  renameSessionPrompt,
  resolveSessionPrompt,
  unregisterSessionPrompt,
} from "./provider/session-prompts.mjs";

// A new conversation's system prompt: the row under the composer's model picker, its slash items,
// the phone's thread settings sheet and Settings › Prompts. A new conversation can open with a
// registered prompt file in place of Rubato's own, as its whole system prompt. The library lives in
// session-prompts.mjs; these routes authenticate and hand over.
//
//   POST /rubato/session-prompts/list         {}                              { prompts }
//   POST /rubato/session-prompts/register     { path }                        { prompt, prompts }
//   POST /rubato/session-prompts/unregister   { id }                          { prompts }
//   POST /rubato/session-prompts/rename       { id, label }                   { prompts }
//   POST /rubato/session-prompts/prepare      { instanceId, threadId, id }    { prompt }
//   POST /rubato/session-prompts/thread       { threadId }                    { prompt | null, started }
//
// `prepare` runs just before the thread's first message; the session that message opens is
// created with the prompt. `thread` names what a started thread runs on, never its text.

type Body = Record<string, unknown>;

const failure = (status: number, code: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ error: { code, message } }, { status });
const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const text = (body: Body, key: string) =>
  typeof body[key] === "string" && (body[key] as string).length > 0 ? (body[key] as string) : undefined;

export const rubatoSessionPromptRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const settings = yield* ServerSettingsService;
    const { stateDir } = yield* ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const context = yield* Effect.context<SqlClient.SqlClient | ProviderInstanceRegistry>();

    const bridgeOf = (instanceId: string | undefined) =>
      rubatoBridge(instanceId).pipe(Effect.provide(context));

    // The bridge refuses with a `code` (session-prompts.mjs SessionPromptError); it goes back as is.
    const call = <A>(run: () => Promise<A>, answer: (value: A) => Body) =>
      Effect.promise(() =>
        run().then(
          (value) => HttpServerResponse.jsonUnsafe(answer(value)),
          (cause: unknown) => {
            const code = (cause as { code?: unknown } | null)?.code;
            return failure(400, typeof code === "string" ? code : "failed", reason(cause));
          },
        ),
      );

    const withBridge = Effect.fn("RubatoSessionPrompt.withBridge")(function* (body: Body, run: (bridge: PiBridge) => Effect.Effect<HttpServerResponse.HttpServerResponse>) {
      const bridge = yield* bridgeOf(text(body, "instanceId"));
      if (!bridge) return failure(503, "unavailable", "The Rubato provider is not running.");
      return yield* run(bridge);
    });

    const list = () => call(listSessionPrompts, (prompts) => ({ prompts }));
    const register = (body: Body) =>
      call(
        async () => {
          const prompt = await registerSessionPrompt(body.path);
          return { prompt, prompts: await listSessionPrompts() };
        },
        (value) => value,
      );
    const unregister = (body: Body) =>
      call(() => unregisterSessionPrompt(body.id), (prompts) => ({ prompts }));
    const rename = (body: Body) =>
      call(() => renameSessionPrompt(body.id, body.label), (prompts) => ({ prompts }));

    const prepare = (body: Body) =>
      withBridge(body, (bridge) => {
        const threadId = text(body, "threadId");
        if (!threadId) return Effect.succeed(failure(400, "invalid", "threadId is missing."));
        const id = text(body, "id");
        if (!id) return Effect.succeed(failure(400, "invalid", "id is missing."));
        return call(() => bridge.prepareSessionPrompt(threadId, { id }), (prompt) => ({ prompt }));
      });

    const thread = Effect.fn("RubatoSessionPrompt.thread")(function* (body: Body) {
      const threadId = text(body, "threadId");
      if (!threadId) return failure(400, "invalid", "threadId is missing.");
      const active = yield* sql<{ provider_instance_id: string; driver: string }>`
        SELECT pt.provider_instance_id, pt.driver FROM orchestration_v2_projection_threads t
        JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id = t.active_provider_thread_id
        WHERE t.thread_id = ${threadId}`.pipe(Effect.orElseSucceed(() => []));
      if (active[0]?.driver === "antigravity") {
        const instance = active[0].provider_instance_id;
        const instances = (yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null)))?.providerInstances;
        const config = Object.entries(instances ?? {}).find(([id]) => id === instance)?.[1];
        const prompt = config && localAgyAgent(config.environment)
          ? yield* agyThreadPrompt(sql, stateDir, threadId).pipe(Effect.orElseSucceed(() => null)) : null;
        return HttpServerResponse.jsonUnsafe({ started: true, prompt: prompt ? { label: prompt.label, source: prompt.source, createdAt: prompt.createdAt } : null });
      }
      // `started: false` until the thread's first message opens a session; the badge asks again.
      const session = yield* piSessionOfThread(threadId).pipe(
        Effect.provide(context),
        Effect.orElseSucceed(() => null),
      );
      if (session === null) return HttpServerResponse.jsonUnsafe({ prompt: null, started: false });
      const bridge = yield* bridgeOf(text(body, "instanceId"));
      if (!bridge) return HttpServerResponse.jsonUnsafe({ prompt: null, started: true });
      return yield* call(() => bridge.sessionPrompt(session.sessionId), (prompt) => ({ prompt, started: true }));
    });

    const route = (action: string, handle: (body: Body) => Effect.Effect<HttpServerResponse.HttpServerResponse>) =>
      HttpRouter.add(
        "POST",
        `/rubato/session-prompts/${action}`,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (!(yield* authorized(auth, request))) return HttpServerResponse.empty({ status: 401 });
          const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
          if (!body || typeof body !== "object") return failure(400, "invalid", "The request has no JSON body.");
          const input = body as Body;
          const instanceId = text(input, "instanceId");
          if (instanceId && action === "prepare") {
            const instances = (yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null)))?.providerInstances;
            const instance = Object.entries(instances ?? {}).find(([id]) => id === instanceId)?.[1];
            if (instance?.driver === "antigravity" && instance.enabled && localAgyAgent(instance.environment)) {
              const threadId = text(input, "threadId");
              if (!threadId) return failure(400, "invalid", "threadId is missing.");
              const existing = yield* sql`SELECT 1 FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${threadId} LIMIT 1`
                .pipe(Effect.orElseSucceed(() => [true]));
              if (existing.length) return failure(409, "started", "This thread already started.");
              const id = text(input, "id");
              if (!id) return failure(400, "invalid", "id is missing.");
              return yield* call(async () => savePrompt(stateDir, threadId, await resolveSessionPrompt({ id })), (prompt) => ({ prompt }));
            }
          }
          return yield* handle(input);
        }),
      );

    return Layer.mergeAll(
      route("list", list),
      route("register", register),
      route("unregister", unregister),
      route("rename", rename),
      route("prepare", prepare),
      route("thread", thread),
    );
  }),
);
