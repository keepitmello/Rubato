import { AuthFilesystemReadScope, AuthFilesystemWriteScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { ServerConfig } from "./config.ts";
import { ServerEnvironment } from "./environment/ServerEnvironment.ts";
import { ProjectService } from "./project/ProjectService.ts";
import { projectTransfer } from "./RubatoProjectTransfer.ts";

export const rubatoProjectTransferRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const config = yield* ServerConfig;
    const environment = yield* ServerEnvironment;
    const projects = yield* ProjectService;
    return HttpRouter.add("POST", "/rubato/project-transfer/:action", Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
      if (Option.isNone(session)) return HttpServerResponse.empty({ status: 401 });
      const scopes = session.value.scopes;
      if (!scopes.includes(AuthFilesystemReadScope) || !scopes.includes(AuthFilesystemWriteScope) ||
        !scopes.includes(AuthOrchestrationOperateScope)) return HttpServerResponse.empty({ status: 403 });
      if (request.headers["content-type"]?.split(";")[0] !== "application/json")
        return HttpServerResponse.empty({ status: 415 });
      const action = Option.getOrUndefined(HttpServerRequest.toURL(request))?.pathname.split("/").at(-1) ?? "";
      const input = yield* request.json.pipe(Effect.orElseSucceed(() => null));
      const environmentId = yield* environment.getEnvironmentId;
      const roots = (yield* projects.listShells()).map(project => project.workspaceRoot);
      return yield* Effect.tryPromise(() => projectTransfer({ environmentId, roots, stateDir: config.stateDir }, action, input)).pipe(
        Effect.map(result => HttpServerResponse.jsonUnsafe(result, { headers: { "cache-control": "no-store" } })),
        Effect.catch(error => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: {
          code: "project-transfer", message: error.cause instanceof Error ? error.cause.message : "Project transfer failed.",
        } }, { status: 409 }))),
      );
    }));
  }),
);
