import type { EnvironmentId } from "@t3tools/contracts";
import { readPrimaryEnvironmentId } from "./environments";
import { postRubato } from "./rubatoHttp";
import { runProjectTransfer } from "./rubatoProjectTransferPlan";
import { readPreparedConnection } from "./session";

type Location = { environmentId: EnvironmentId; workspaceRoot: string };

export async function transferProjectFiles(source: Location, target: Location,
  operation: "sync" | "move"): Promise<unknown> {
  return runProjectTransfer(source, target, operation, (location, action, body) => {
    const id = location.environmentId as EnvironmentId;
    const connection = readPreparedConnection(id);
    if (!connection || (!connection.httpAuthorization && readPrimaryEnvironmentId() !== id))
      throw new Error("Project device unavailable.");
    return postRubato(id, "/rubato/project-transfer", action, body, "project files", AbortSignal.timeout(120_000));
  });
}
