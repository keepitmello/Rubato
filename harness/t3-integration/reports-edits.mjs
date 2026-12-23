// Error reports (src/reports/service.mjs behind RubatoServiceRoute.ts, relay POST /v1/reports). The
// provider status banner reports an error it shows by itself along with redacted tails of the engine
// and server logs, and offers "Send logs" to resend them on demand. A banner for a provider that is
// only signed out reports nothing.
export const reportsOverlays = [
  'apps/web/src/state/rubatoReports.ts',
];

const BANNER = 'apps/web/src/components/chat/ProviderStatusBanner.tsx';

export const reportsEdits = {
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoReportsRouteLayer } from "./RubatoServiceRoute.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoReportsRouteLayer,\n'],
  ],
  [BANNER]: [
    ['import { memo, useRef, useState, useSyncExternalStore } from "react";',
      'import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";', 'replace'],
    ['import { RefreshIcon } from "../ui/refresh-icon";\n', 'import { rubatoReports } from "../../state/rubatoReports";\n'],
    ['  if (!status || getProviderStatusBannerKey(status) === null) {\n    return null;\n  }\n',
      [
        '  // Rubato: an error the banner shows goes to the error reports with redacted logs; "Send logs" resends them on demand.',
        '  const reportedError =',
        '    status && status.status === "error" && status.auth.status !== "unauthenticated" && status.message',
        '      ? status.message',
        '      : null;',
        '  const reportSource = status?.instanceId ?? "";',
        '  useEffect(() => {',
        '    if (reportedError) rubatoReports.reportError(environmentId, reportSource, reportedError);',
        '  }, [environmentId, reportSource, reportedError]);',
        '  const [logs, setLogs] = useState<{ readonly state: "idle" | "sending" | "sent" | "failed"; readonly code?: string }>({',
        '    state: "idle",',
        '  });',
        '  const sendLogs = async () => {',
        '    if (!status || logs.state === "sending") return;',
        '    setLogs({ state: "sending" });',
        '    try {',
        '      const code = await rubatoReports.sendLogs(environmentId, status.instanceId, status.message ?? "");',
        '      setLogs({ state: "sent", code });',
        '    } catch {',
        '      setLogs({ state: "failed" });',
        '    }',
        '  };',
        '',
        '',
      ].join('\n')],
    ['              <Button\n                aria-label={gt`Refresh ${{ provider: providerName }} provider status`}',
      [
        '              {status.status === "error" ? (',
        '                <Button',
        '                  disabled={logs.state === "sending" || logs.state === "sent"}',
        '                  onClick={() => void sendLogs()}',
        '                  size="xs"',
        '                  variant="outline"',
        '                >',
        '                  {logs.state === "sending"',
        '                    ? gt`Sending logs…`',
        '                    : logs.state === "sent"',
        '                      ? `${gt`Logs sent`} · ${logs.code ?? ""}`',
        '                      : logs.state === "failed"',
        '                        ? gt`Could not send logs`',
        '                        : gt`Send logs`}',
        '                </Button>',
        '              ) : null}',
        '',
      ].join('\n')],
  ],
};
