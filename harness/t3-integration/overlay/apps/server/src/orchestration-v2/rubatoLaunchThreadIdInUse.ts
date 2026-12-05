import * as Schema from "effect/Schema";

import { OrchestratorThreadAlreadyExistsError } from "./Orchestrator.ts";
import type { ThreadLaunchError } from "./ThreadLaunchService.ts";

const isThreadAlreadyExists = Schema.is(OrchestratorThreadAlreadyExistsError);

/**
 * Rubato (draft-thread-id-edits.mjs): the launch asked to create a thread whose id another
 * thread already holds. The request created nothing, so the client can give its draft a
 * fresh id and send again instead of failing on the same id every time.
 */
export function launchThreadIdInUse(error: ThreadLaunchError): boolean {
  return (
    error.operation === "create-thread" &&
    isThreadAlreadyExists(error.cause)
  );
}
