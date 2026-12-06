// Rubato: the release a paired computer's packaged Rubato runs (/rubato/app version, service.mjs),
// for the release check (rubatoReleaseCheck.ts). Undefined for a source checkout, or when it did
// not answer; the check then compares the server version.
import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "../companions/rubatoHttp";

export function readRubatoRelease(environmentId: EnvironmentId): Promise<string | undefined> {
  return postRubato<{ readonly release?: string | null }>(environmentId, "/rubato/app", "version", {}, { timeoutMs: 5_000 })
    .then((answer) => answer.release ?? undefined, () => undefined);
}
