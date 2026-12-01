// Retain local media referenced in companion replies and general threads so images from transient
// directories (.aside sessions, /tmp) still render after their source directory is cleaned up.
// Retained copies live under ~/.rubato/cache/retained-media and are vacuumed after 7 days.
export const mediaRetainOverlays = [
  'apps/server/src/assets/RubatoMediaRetain.ts',
  'apps/server/src/assets/RubatoMediaRetain.test.ts',
];

export const mediaRetainEdits = {
  'apps/server/src/assets/AssetAccess.ts': [
    [
      'import * as FileSystem from "effect/FileSystem";\n',
      'import * as FileSystem from "effect/FileSystem";\nimport { findRetainedMediaFile, retainMediaFile } from "./RubatoMediaRetain.ts";\n',
      'replace',
    ],
    [
      '    const canonicalFile = yield* resolveCanonicalFile(input.requestedPath).pipe(\n'
      + '      Effect.mapError(\n'
      + '        (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),\n'
      + '      ),\n'
      + '    );\n'
      + '    if (!canonicalFile) {\n'
      + '      return yield* new AssetWorkspaceAssetNotFoundError({ resource: input.resource });\n'
      + '    }\n',
      '    let canonicalFile = yield* resolveCanonicalFile(input.requestedPath).pipe(\n'
      + '      Effect.mapError(\n'
      + '        (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),\n'
      + '      ),\n'
      + '    );\n'
      + '    let usedRetainedFallback = false;\n'
      + '    if (canonicalFile) {\n'
      + '      retainMediaFile(canonicalFile);\n'
      + '    } else {\n'
      + '      const retained = findRetainedMediaFile(input.requestedPath);\n'
      + '      if (retained) {\n'
      + '        canonicalFile = yield* resolveCanonicalFile(retained).pipe(\n'
      + '          Effect.mapError(\n'
      + '            (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),\n'
      + '          ),\n'
      + '        );\n'
      + '        usedRetainedFallback = canonicalFile !== null;\n'
      + '      }\n'
      + '    }\n'
      + '    if (!canonicalFile) {\n'
      + '      return yield* new AssetWorkspaceAssetNotFoundError({ resource: input.resource });\n'
      + '    }\n',
      'replace',
    ],
    [
      '      fileName: path.basename(canonicalFile),\n',
      '      fileName: usedRetainedFallback ? path.basename(input.requestedPath) : path.basename(canonicalFile),\n',
      'replace',
    ],
  ],
  'apps/server/src/orchestration/Layers/ProviderRuntimeIngestion.ts': [
    [
      'import {\n  ApprovalRequestId,\n',
      'import { retainMarkdownMedia } from "../../assets/RubatoMediaRetain.ts";\nimport {\n  ApprovalRequestId,\n',
      'replace',
    ],
    [
      '      const isReasoning = messageStreamRoleOf(input.messageId) === "reasoning";\n'
      + '      yield* orchestrationEngine.dispatch({\n'
      + '        type: isReasoning ? "thread.message.reasoning.delta" : "thread.message.assistant.delta",\n',
      '      const isReasoning = messageStreamRoleOf(input.messageId) === "reasoning";\n'
      + '      if (!isReasoning) retainMarkdownMedia(bufferedText);\n'
      + '      yield* orchestrationEngine.dispatch({\n'
      + '        type: isReasoning ? "thread.message.reasoning.delta" : "thread.message.assistant.delta",\n',
      'replace',
    ],
    [
      '      if (hasRenderableText) {\n'
      + '        yield* orchestrationEngine.dispatch({\n'
      + '          type: isReasoning ? "thread.message.reasoning.delta" : "thread.message.assistant.delta",\n',
      '      if (hasRenderableText) {\n'
      + '        if (!isReasoning) retainMarkdownMedia(text);\n'
      + '        yield* orchestrationEngine.dispatch({\n'
      + '          type: isReasoning ? "thread.message.reasoning.delta" : "thread.message.assistant.delta",\n',
      'replace',
    ],
  ],
};
