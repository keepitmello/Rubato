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
      '    const canonicalFile = yield* resolveCanonicalFile(requestedPath).pipe(\n'
      + '      Effect.mapError(\n'
      + '        (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),\n'
      + '      ),\n'
      + '    );\n'
      + '    // The workspace caller pins its containment-checked path; never follow a\n'
      + '    // replacement symlink to a different file during this second resolution.\n'
      + '    if (\n'
      + '      !canonicalFile ||\n'
      + '      (input.expectedCanonicalPath !== undefined && canonicalFile !== input.expectedCanonicalPath)\n'
      + '    ) {\n'
      + '      return yield* new AssetWorkspaceAssetNotFoundError({\n'
      + '        resource: input.resource,\n'
      + '        checkedPath: input.requestedPath,\n'
      + '      });\n'
      + '    }\n',
      '    let canonicalFile = yield* resolveCanonicalFile(requestedPath).pipe(\n'
      + '      Effect.mapError(\n'
      + '        (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),\n'
      + '      ),\n'
      + '    );\n'
      + '    let usedRetainedFallback = false;\n'
      + '    if (input.expectedCanonicalPath === undefined) {\n'
      + '      if (canonicalFile) {\n'
      + '        retainMediaFile(canonicalFile);\n'
      + '      } else {\n'
      + '        const retained = findRetainedMediaFile(requestedPath);\n'
      + '        if (retained) {\n'
      + '          canonicalFile = yield* resolveCanonicalFile(retained).pipe(\n'
      + '            Effect.mapError(\n'
      + '              (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),\n'
      + '            ),\n'
      + '          );\n'
      + '          usedRetainedFallback = canonicalFile !== null;\n'
      + '        }\n'
      + '      }\n'
      + '    }\n'
      + '    // The workspace caller pins its containment-checked path; never follow a\n'
      + '    // replacement symlink to a different file during this second resolution.\n'
      + '    if (\n'
      + '      !canonicalFile ||\n'
      + '      (input.expectedCanonicalPath !== undefined && canonicalFile !== input.expectedCanonicalPath)\n'
      + '    ) {\n'
      + '      return yield* new AssetWorkspaceAssetNotFoundError({\n'
      + '        resource: input.resource,\n'
      + '        checkedPath: input.requestedPath,\n'
      + '      });\n'
      + '    }\n',
      'replace',
    ],
    [
      '      fileName: path.basename(canonicalFile),\n',
      '      fileName: usedRetainedFallback ? path.basename(input.requestedPath) : path.basename(canonicalFile),\n',
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/ProjectionStore.ts': [
    [
      'import { projectTurnItemForWire } from "./WireProjection.ts";\n',
      'import { projectTurnItemForWire } from "./WireProjection.ts";\nimport { retainMarkdownMedia } from "../assets/RubatoMediaRetain.ts";\n',
      'replace',
    ],
    [
      '            case "message.updated": {\n'
      + '              const payloadJson = encoded ?? (yield* encodeMessagePayload(event.payload));\n',
      '            case "message.updated": {\n'
      + '              if (event.payload.role === "assistant" && !event.payload.streaming) {\n'
      + '                retainMarkdownMedia(event.payload.text);\n'
      + '              }\n'
      + '              const payloadJson = encoded ?? (yield* encodeMessagePayload(event.payload));\n',
      'replace',
    ],
  ],
};
