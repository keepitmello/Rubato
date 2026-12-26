// Mobile thread timeline Korean localization fixes:
//   1. Localize server-emitted notification summaries ("Background activity updated").
//   2. Prevent server-emitted non-retry error item titles ("Provider error", "Usage limit reached")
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
      '  if (item.type === "error") return providerErrorPresentation(item, resolve, locale).label;\n',
      '  if (\n    item.type === "error" &&\n    item.retry === undefined &&\n    (!item.title?.trim() || item.title.trim() === "Provider error" || item.title.trim() === "Usage limit reached")\n  ) {\n    return item.failure.class === "usage_limit"\n      ? resolve(msg("Usage limit reached"))\n      : resolve(msg("Provider error"));\n  }\n  if (item.type === "error") return providerErrorPresentation(item, resolve, locale).label;\n',
      'replace',
    ],
  ],
};
