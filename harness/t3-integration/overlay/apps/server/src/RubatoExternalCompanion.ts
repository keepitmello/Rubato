import { pathToFileURL } from "node:url";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { ServerConfig } from "./config.ts";
import { ServerEnvironment } from "./environment/ServerEnvironment.ts";
import { bridgeModuleOf } from "./RubatoMemory.ts";
import { authorized, serviceRequest } from "./RubatoServiceRoute.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { makeExternalQueue } from "./RubatoExternalQueue.ts";
import { makeExternalLeads } from "./RubatoExternalLeads.ts";

interface Checkout {
  search(query: string, root: string | undefined, limit: number): Promise<string>;
  excludedSessions(): Promise<string[]>;
  gateway(environmentId: string): {
    enabledIds(): string[];
    handle(request: Request, io: {
      serverPort: number;
      httpsPort: number;
      call(id: string, name: string, args: Record<string, unknown>): Promise<unknown>;
      followed(id: string): Promise<unknown>;
      signal(id: string): Promise<unknown>;
      resume(id: string): Promise<unknown>;
      remove(id: string): Promise<unknown>;
    }, management: boolean): Promise<Response>;
  };
}

export const rubatoExternalCompanionRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const settings = yield* ServerSettingsService;
    const path = yield* Path.Path;
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    const { address } = yield* HttpServer.HttpServer;
    const config = yield* ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    // The provider may be configured after startup. Never start another listener or engine.
    let loaded: { file: string; module: Checkout; gateway: ReturnType<Checkout["gateway"]> } | undefined;
    const load = async () => {
      const bridge = bridgeModuleOf(await run(settings.getSettings), path);
      if (!bridge) throw new Error("Rubato provider not configured");
      const file = path.join(path.dirname(bridge), "external-companion/service.mjs");
      if (loaded?.file !== file) {
        const module = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Checkout;
        if (loaded?.file !== file) loaded = { file, module, gateway: module.gateway(environmentId) };
      }
      return loaded;
    };
    const queue = yield* makeExternalQueue(async () => (await load()).gateway.enabledIds());
    const excluded = async () => {
      const sessions = await (await load()).module.excludedSessions();
      if (!sessions.length) return [];
      // Exclude every binding, including old provider switches and imported/legacy rooms.
      const ids = JSON.stringify(sessions);
      const rows = await run(sql<{ thread_id: string }>`
        WITH excluded AS (SELECT value AS session_id FROM json_each(${ids}))
        SELECT thread_id FROM orchestration_v2_projection_provider_threads
          WHERE json_extract(payload_json, '$.nativeThreadRef.nativeId') IN (SELECT session_id FROM excluded)
        UNION SELECT thread_id FROM provider_session_runtime
          WHERE json_extract(resume_cursor_json, '$.sessionId') IN (SELECT session_id FROM excluded)
        UNION SELECT thread_id FROM orchestration_v2_projection_threads JOIN excluded
          ON thread_id = session_id OR (thread_id LIKE 'import:%' AND substr(thread_id, -length(session_id)-1) = ':' || session_id)
      `);
      return rows.map(row => row.thread_id);
    };
    const leads = yield* makeExternalLeads(queue, excluded, async (...args) => (await load()).module.search(...args));
    const io = {
      serverPort: typeof address === "object" && "port" in address ? address.port : 0,
      httpsPort: config.tailscaleServePort,
      followed: (id: string) => run(leads.followed(id)),
      resume: (id: string) => run(queue.resume(id)),
      remove: (id: string) => run(queue.remove(id)),
      signal: (id: string) => run(queue.signal(id)),
      call(id: string, name: string, args: Record<string, unknown>) {
        if (name === "list_events") return run(queue.events(id, Number(args.limit ?? 20)));
        if (name === "ack_event") return run(queue.ack(id, String(args.eventId)));
        return run(leads.call(id, name, args));
      },
    };
    const handler = Effect.fn("external.handler")(function* (management: boolean) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (management && !(yield* authorized(auth, request, [AuthEnvironmentMaintainScope]))) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Unauthorized" },
          { status: 401, headers: { "cache-control": "no-store" } },
        );
      }
      // MCP and signal use independent, profile-bound credentials.
      const web = yield* (management ? serviceRequest(request) : HttpServerRequest.toWeb(request));
      const response = yield* Effect.tryPromise({ try: async () => (await load()).gateway.handle(web, io, management), catch: () => "Service unavailable" });
      return HttpServerResponse.fromWeb(response);
    }, Effect.orElseSucceed(() => HttpServerResponse.jsonUnsafe(
      { error: "External companion service unavailable" }, { status: 503, headers: { "cache-control": "no-store" } },
    )));
    return Layer.mergeAll(
      HttpRouter.add("*", "/rubato/external-companion/:id/mcp", handler(false)),
      HttpRouter.add("*", "/rubato/external-companion/:id/signal", handler(false)),
      HttpRouter.add("*", "/rubato/external-companions", handler(true)),
      HttpRouter.add("*", "/rubato/external-companions/:id/setup", handler(true)),
    );
  }),
);
