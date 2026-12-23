import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

// Error reports (src/reports/service.mjs in the Rubato checkout): the provider status banner reports
// an error by itself along with redacted log tails, and "Send logs" resends them on demand. The
// server sends one automatic error report once a day; this page asks once per error while it is open.
const route = "/rubato/reports";
const subject = "error reports";
const reported = new Set<string>();

export const rubatoReports = {
  reportError(environmentId: EnvironmentId, source: string, message: string): void {
    const key = `${environmentId}\u0000${source}\u0000${message}`;
    if (reported.has(key)) return;
    reported.add(key);
    void postRubato(environmentId, route, "error", { source, message }, subject).catch(() => undefined);
  },
  sendLogs: (environmentId: EnvironmentId, source: string, message: string) =>
    postRubato<{ reportId: string }>(environmentId, route, "logs", { source, message }, subject).then(
      ({ reportId }) => reportId,
    ),
};
