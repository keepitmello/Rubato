import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { appThreadOfSession } from "./provider/RubatoPiSessions.ts";
import { authorized } from "./RubatoServiceRoute.ts";

// The sidebar's Working section lists the agents each thread runs (status-board-edits.mjs). The
// board knows Pi sessions; the app shows threads. POST `{ sessionIds }` answers `{ threads }`, each
// session's live thread or null (appThreadOfSession: a Pi session's provider binding, legacy row or
// imported thread, and else the app thread itself, which is what a team an AGY thread leads
// records as its lead session, or a provider's native thread id).

const MAX_SESSIONS = 200;
const SESSION_ID = /^[0-9A-Za-z][0-9A-Za-z_.:-]{0,127}$/;

export const rubatoStatusBoardThreadsRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const sql = yield* SqlClient.SqlClient;
    return HttpRouter.add(
      "POST",
      "/rubato/board-threads",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (!(yield* authorized(auth, request))) return HttpServerResponse.empty({ status: 401 });
        const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
        const asked = (body as { sessionIds?: unknown } | null)?.sessionIds;
        const sessionIds = Array.isArray(asked)
          ? [...new Set(asked.filter((id): id is string => typeof id === "string" && SESSION_ID.test(id)))].slice(0, MAX_SESSIONS)
          : [];
        const threads: Record<string, string | null> = {};
        for (const sessionId of sessionIds) {
          threads[sessionId] = yield* appThreadOfSession(sessionId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.orElseSucceed(() => null),
          );
        }
        return HttpServerResponse.jsonUnsafe({ threads });
      }),
    );
  }),
);
