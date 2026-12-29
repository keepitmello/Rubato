// Keep old file limits on the wire. Only a video-capable client and a signed
// video mint can opt in to the additional transport.
const rep = (from, to) => [from, to, 'replace'];
const direct = 'PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES';
const directImport = `import { ${direct} } from "@t3tools/contracts/chatAttachment";\n`;
export const videoTransportOverlays = [
  'apps/server/src/assets/RubatoVideoUpload.ts',
  'apps/server/src/assets/RubatoVideoUpload.test.ts',
  'packages/client-runtime/src/state/rubatoVideoUpload.ts',
  'packages/client-runtime/src/state/rubatoVideoUpload.test.ts',
];
export const videoTransportEdits = {
  'packages/contracts/src/environment.ts': [
    ['      maxUploadBytes: Schema.Int.check(', '      chunkedVideoMaxBytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),\n'],
  ],
  'apps/server/src/environment/ServerEnvironment.ts': [
    ['import { EnvironmentId } from', directImport],
    rep('fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },',
      `fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES, chunkedVideoMaxBytes: ${direct} },`),
  ],
  'apps/server/src/environment/ServerEnvironment.test.ts': [
    ['const layerServerEnvironment = ', `import { ${direct}, PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";\n`],
    rep('fileAttachments).toEqual({ maxUploadBytes: 50 * 1024 * 1024 });',
      `fileAttachments).toEqual({ maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES, chunkedVideoMaxBytes: ${direct} });`),
  ],
  'apps/server/src/ws.ts': [
    ['              maxUploadBytes: PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,', `              chunkedVideoMaxBytes: ${direct},\n`],
  ],
  'packages/contracts/src/assets.ts': [
    rep('fileAttachmentCreateUploadUrlInput(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES),',
      `Schema.Struct({
    ...fileAttachmentCreateUploadUrlInput(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES).fields,
    resumeToken: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  }),`),
    ['  expiresAt: Schema.Number,\n});\nexport type AttachmentCreateUploadUrlResult',
      '  videoChunkBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: PROVIDER_SEND_TURN_MAX_FILE_BYTES }))),\n'],
  ],
  'apps/server/src/assets/AttachmentUpload.ts': [
    ['import * as NodeCrypto from', 'import { chunkedVideo, dropPartialVideo, resumeVideoId, VIDEO_CHUNK_BYTES } from "./RubatoVideoUpload.ts";\n'],
    rep('  const attachmentId = createPendingAttachmentId(', `  const proof = input.type === "file" && input.resumeToken
    ? yield* validateAttachmentUploadToken(input.resumeToken) : null;
  const attachmentId = resumeVideoId(input, proof) ?? createPendingAttachmentId(`),
    ['    relativeUrl: `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}', '    ...(chunkedVideo(input) ? { videoChunkBytes: VIDEO_CHUNK_BYTES } : {}),\n'],
    ['const reserveLargeUploadSpace = ', 'export '],
    ['  const attachmentPath = resolveAttachmentPathById({', '  yield* dropPartialVideo(config.attachmentsDir, attachmentId);\n'],
  ],
  'apps/server/src/http.ts': [
    ['import * as NodeHttpServerRequest from ', 'import { postVideoChunk } from "./assets/RubatoVideoUpload.ts";\n'],
    ['  storeAttachmentUpload,\n', '  reserveLargeUploadSpace,\n'],
    ['    const contentLengthHeader = request.headers["content-length"];', `    const offset = url.value.searchParams.get("videoOffset");
    if (offset !== null) return yield* postVideoChunk(request, claims, offset, reserveLargeUploadSpace);

`],
  ],
  'packages/client-runtime/src/state/attachments.ts': [
    ['import { ConnectionTransientError }', 'import { runVideoUpload, type VideoChunkTransport } from "./rubatoVideoUpload.ts";\n'],
    rep('export function runAttachmentUploadCycle<E, RE, TE>(input: {',
      'export function runAttachmentUploadCycle<E, RE, TE>(input: VideoChunkTransport<TE> & {'),
    rep('  return Effect.uninterruptibleMask((restore) =>', '  return runVideoUpload(input, (upload, transport) => Effect.uninterruptibleMask((restore) =>'),
    rep('          input: input.upload,', '          input: upload,'),
    rep('          return input.transport(url).pipe(', '          return transport(url, minted.value).pipe('),
    rep('  ).pipe(Effect.withSpan("Attachments.runUploadCycle"));', '  )).pipe(Effect.withSpan("Attachments.runUploadCycle"));'),
  ],
};
