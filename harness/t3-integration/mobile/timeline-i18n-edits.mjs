// Mobile thread timeline Korean localization fixes:
//   1. Localize server-emitted notification summaries ("Background activity updated").
//   2. Prevent server-emitted error item titles ("Provider error", "Usage limit reached")
//      from short-circuiting before `resolve(msg(...))`.
export const mobileTimelineI18nOverlays = [];

export const mobileTimelineI18nEdits = {
  'packages/client-runtime/src/work-log/threadFeed.ts': [
    [
      'import { runStopReasonLabel } from "../contractLabels.ts";\n',
      'import { runStopReasonLabel } from "../contractLabels.ts";\nimport { formatRubatoMobileNotificationSummary } from "./rubatoToolPresentation.ts";\n',
      'replace',
    ],
    [
      '  if (item.type === "notification") return item.summary;\n',
      '  if (item.type === "notification") return formatRubatoMobileNotificationSummary(item.summary, resolve);\n',
      'replace',
    ],
    [
      '  if (item.type === "subagent")\n    return formatSubagentDisplayTitle(title || resolve(msg("Subagent")));\n  if (title) return toolPresentation?.displayName ?? capitalizePhrase(title);\n',
      '  if (item.type === "subagent")\n    return formatSubagentDisplayTitle(title || resolve(msg("Subagent")));\n  if (\n    item.type === "error" &&\n    (!title || title === "Provider error" || title === "Usage limit reached")\n  ) {\n    return item.failure.class === "usage_limit"\n      ? resolve(msg("Usage limit reached"))\n      : resolve(msg("Provider error"));\n  }\n  if (title) return toolPresentation?.displayName ?? capitalizePhrase(title);\n',
      'replace',
    ],
  ],
};
