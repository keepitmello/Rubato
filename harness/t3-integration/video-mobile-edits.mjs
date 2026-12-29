// Phone video intake and ranged POSTs. Threads and companion rooms both use
// ComposerAttachmentButton and the same draft/queue/outbox.
const src = 'apps/mobile/src';
const native = 'apps/mobile/modules/rubato-video';
const replace = (anchor, value) => [anchor, value, 'replace'];
const chunkField = '  readonly chunkedVideoMaxBytes?: number | undefined;\n';
const chunkCapability = 'capabilities?.fileAttachments?.chunkedVideoMaxBytes';
const limitImport = (prefix) => `import { mobileFileLimit } from "${prefix}rubatoVideoLimits";\n`;

export const videoMobileOverlays = [
  `${src}/lib/rubatoVideoChunk.ts`,
  `${src}/lib/rubatoVideoCompression.ts`,
  `${src}/lib/rubatoVideoLimits.ts`,
  `${src}/lib/rubatoVideo.test.ts`,
  `${src}/features/threads/rubatoVideoMenu.test.tsx`,
  `${native}/expo-module.config.json`,
  `${native}/ios/RubatoVideo.podspec`,
  `${native}/ios/RubatoVideoModule.swift`,
  `${native}/android/build.gradle`,
  `${native}/android/src/main/AndroidManifest.xml`,
  `${native}/android/src/main/java/expo/modules/rubatovideo/RubatoVideoModule.kt`,
];

export const videoMobileEdits = {
  [`${src}/features/threads/ComposerAttachmentButton.tsx`]: [
    replace('import { msg, useGT, useMessages }', 'import { msg, useGT, useLocale, useMessages }'),
    ['  const gt = useGT();', '  const ko = useLocale().startsWith("ko");\n'],
    ['    ...(props.supportsFiles && props.onPickFiles',
      '    ...(props.supportsFiles ? [{ id: "compressed-video", title: msg("Attach Compressed Video"), image: "video" }] : []),\n'],
    replace('            title: m(', '            title: ko && action.id === "compressed-video" ? "동영상 압축해서 첨부하기" : m('),
    ['            } else if (nativeEvent.event === "files") {',
      '            } else if (nativeEvent.event === "compressed-video") {\n              void props.onPickMedia("compressed-video");\n'],
  ],
  [`${src}/state/use-composer-attachment-actions.ts`]: [
    ['import * as Dialog', limitImport('../lib/')],
    ['        maxVideoBytes: capabilities?.fileAttachments?.maxUploadBytes,',
      `        chunkedVideoMaxBytes: ${chunkCapability},\n`],
    ['        maxBytes,\n        resizeImages: await loadResizeImageAttachments(),',
      `        chunkedVideoMaxBytes: ${chunkCapability},\n`],
    ['          maxBytes: maxFileBytes,', `          chunkedVideoMaxBytes: ${chunkCapability},\n`],
    replace('          sizeBytes: null,\n          maxBytes: clampFileAttachmentUploadBytes(maxBytes),',
      `          sizeBytes: null,\n          maxBytes: mobileFileLimit(file, maxBytes, ${chunkCapability}),`),
  ],
  [`${src}/features/threads/QuestionAttachments.tsx`]: [
    ['        maxUploadBytes: capabilities?.fileAttachments?.maxUploadBytes,',
      `        chunkedVideoMaxBytes: ${chunkCapability},\n`],
  ],
  [`${src}/state/question-attachment-preparation.ts`]: [
    ['    readonly maxUploadBytes?: number | undefined;', `  ${chunkField}`],
    ['            maxBytes: input.maxUploadBytes,', '            chunkedVideoMaxBytes: input.chunkedVideoMaxBytes,\n'],
    ['            maxVideoBytes: input.maxUploadBytes,', '            chunkedVideoMaxBytes: input.chunkedVideoMaxBytes,\n'],
  ],
  [`${src}/lib/composerImages.ts`]: [
    ['import { uuidv4 }', `import { mobileFileLimit, videoUploadLimit } from "./rubatoVideoLimits";
import { prepareVideoAttachment } from "./rubatoVideoCompression";
`],
    ['  | "library"\n', '  | "compressed-video"\n'],
    ['  readonly maxVideoBytes?: number;', chunkField],
    replace('  const source = input.source ?? "library";', `  const compact = input.source === "compressed-video";
  const source = input.source === "compressed-video" ? "library" : (input.source ?? "library");
  const videoLimit = input.maxVideoBytes === undefined ? undefined
    : videoUploadLimit(input.maxVideoBytes, input.chunkedVideoMaxBytes);`),
    replace('source.captureMedia(clampFileAttachmentUploadBytes(input.maxVideoBytes ?? 0))',
      'source.captureMedia(videoLimit ?? 0)'),
    replace('        mediaTypes: input.maxVideoBytes === undefined ? ["images"] : ["images", "videos"],',
      `        mediaTypes: videoLimit === undefined ? ["images"] : compact ? ["videos"] : ["images", "videos"],
        videoExportPreset: 0, // Expo VideoExportPreset.Passthrough. Encode only a requested copy.`),
    replace('      input.maxVideoBytes,\n      input.resizeImages,',
      '      videoLimit,\n      input.resizeImages,\n      compact,'),
    replace('  maxVideoBytes: number | undefined,\n  resizeImages: boolean | undefined,',
      '  maxVideoBytes: number | undefined,\n  resizeImages: boolean | undefined,\n  compact: boolean,'),
    replace('          await createComposerFileAttachment({\n            uri: asset.uri,',
      '          await prepareVideoAttachment(compact, createComposerFileAttachment, {\n            uri: asset.uri,'),
    replace('            maxBytes: clampFileAttachmentUploadBytes(maxVideoBytes),',
      '            maxBytes: maxVideoBytes,'),
    ['  readonly maxBytes?: number;\n  readonly acceptSelection?', chunkField],
    replace('mimeType === null ? maxBytes : Math.max(maxBytes, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)',
      'mimeType === null ? mobileFileLimit(file, maxBytes, input.chunkedVideoMaxBytes) : Math.max(maxBytes, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)'),
    ['  /** Undefined when the server takes no file attachments. */', chunkField],
    replace('          maxBytes: clampFileAttachmentUploadBytes(input.maxBytes),',
      '          maxBytes: mobileFileLimit({ name, mimeType: file.type }, input.maxBytes, input.chunkedVideoMaxBytes),'),
  ],
  [`${src}/lib/composerAttachmentUploadQueue.ts`]: [
    replace('import { clampFileAttachmentUploadBytes } from "@t3tools/client-runtime/state/attachments";\n', limitImport('./')),
    replace('clampFileAttachmentUploadBytes(capabilities.fileAttachments.maxUploadBytes)',
      'mobileFileLimit(attachment, capabilities.fileAttachments.maxUploadBytes, capabilities.fileAttachments.chunkedVideoMaxBytes)'),
  ],
  [`${src}/state/threadOutboxDelivery.ts`]: [
    ['            maxFileUploadBytes:\n              serverConfig.environment.capabilities.fileAttachments?.maxUploadBytes,',
      '            chunkedVideoMaxBytes: serverConfig.environment.capabilities.fileAttachments?.chunkedVideoMaxBytes,\n'],
  ],
  [`${src}/state/thread-outbox-model.ts`]: [
    replace('  clampFileAttachmentUploadBytes,\n', ''),
    ['import { type M, msg }', limitImport('../lib/')],
    replace('readonly fileAttachments: ReadonlyArray<{ readonly name: string; readonly sizeBytes: number }>',
      'readonly fileAttachments: ReadonlyArray<{ readonly name: string; readonly mimeType?: string; readonly sizeBytes: number }>'),
    replace('readonly maxFileUploadBytes: number | undefined }', 'readonly maxFileUploadBytes: number | undefined; readonly chunkedVideoMaxBytes?: number | undefined }'),
    replace('  const effectiveMaxBytes = clampFileAttachmentUploadBytes(maxBytes);',
      '  const limit = (file: (typeof input.fileAttachments)[number]) => mobileFileLimit(file, maxBytes, input.serverConfig?.chunkedVideoMaxBytes);'),
    replace('attachment.sizeBytes > effectiveMaxBytes,', 'attachment.sizeBytes > limit(attachment),'),
    replace('fileAttachmentTooLargeMessage(oversized.name, effectiveMaxBytes, m)',
      'fileAttachmentTooLargeMessage(oversized.name, limit(oversized), m)'),
  ],
  [`${src}/lib/attachmentUpload.ts`]: [
    ['import { uuidv4 }', 'import { uploadVideoChunk } from "./rubatoVideoChunk";\n'],
    replace('  onTransportFailure?: () => void,\n): Promise<void> {', '  onTransportFailure?: () => void,\n  chunk = false,\n): Promise<void> {'),
    replace('if (result.status < 200 || result.status >= 300) {',
      'if (chunk ? result.status !== 204 : result.status < 200 || result.status >= 300) {'),
    ['    transport: (url) =>', `    uploadKey: attachment.id,
    chunkTransport: (url, range) =>
      Effect.tryPromise({
        try: (signal) => uploadVideoChunk(attachment, range, signal,
          (part, progress) => uploadFileBytes(environmentId, part, url, signal, progress, checkHttpOrigin, true),
          onProgress),
        catch: attachmentUploadError,
      }),
`],
  ],
  [`${src}/lib/composerContextClipboard.ts`]: [
    ['import { requireNativeModule }', 'import { localFileLimit } from "./rubatoVideoLimits";\n'],
    replace('  PROVIDER_SEND_TURN_MAX_FILE_BYTES,\n', ''),
    replace(': PROVIDER_SEND_TURN_MAX_FILE_BYTES,', ': localFileLimit(record),'),
  ],
  [`${src}/features/sharing/incoming-share-model.ts`]: [
    ['import { errorDisplayMessage }', 'import { mobileFileLimit, localFileLimit } from "../../lib/rubatoVideoLimits";\n'],
    replace('  clampFileAttachmentUploadBytes,\n', ''),
    ['    readonly maxFileAttachmentBytes: number | null;', `  ${chunkField}`],
    replace('clampFileAttachmentUploadBytes(input.maxFileAttachmentBytes)',
      'mobileFileLimit(attachment, input.maxFileAttachmentBytes, input.chunkedVideoMaxBytes)'),
    replace('readonly fileAttachments?: { readonly maxUploadBytes: number }',
      'readonly fileAttachments?: { readonly maxUploadBytes: number; readonly chunkedVideoMaxBytes?: number }'),
    ['        attachments: input.attachments,\n        maxFileAttachmentBytes,', `        chunkedVideoMaxBytes: ${chunkCapability},\n`],
    replace('readonly persistFile?: (uri: string, name: string) => Promise<string>;',
      'readonly persistFile?: (uri: string, name: string, maxBytes?: number) => Promise<string>;'),
    ['      let persistedFileUri: string | undefined;', `      const limit = localFileLimit({ name, mimeType });
      const persist = input.fileReader.persistFile;
      const store = () => limit > PROVIDER_SEND_TURN_MAX_FILE_BYTES
        ? persist!(uri, name, limit) : persist!(uri, name);
`],
    replace('          persistedFileUri = await input.fileReader.persistFile(uri, name);\n          sizeBytes =',
      '          persistedFileUri = await store();\n          sizeBytes ='),
    replace('          persistedFileUri = await input.fileReader.persistFile(uri, name);\n          // Android',
      '          persistedFileUri = await store();\n          // Android'),
    replace('if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {\n          warnings.push(fileAttachmentTooLargeMessage(name, PROVIDER_SEND_TURN_MAX_FILE_BYTES, m));',
      'if (sizeBytes > limit) {\n          warnings.push(fileAttachmentTooLargeMessage(name, limit, m));'),
    replace('if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {\n            warnings.push(\n              fileAttachmentTooLargeMessage(name, PROVIDER_SEND_TURN_MAX_FILE_BYTES, m),',
      'if (sizeBytes > limit) {\n            warnings.push(\n              fileAttachmentTooLargeMessage(name, limit, m),'),
  ],
  [`${src}/features/sharing/IncomingShareProvider.tsx`]: [
    replace('persistFile: async (uri, name) => {', 'persistFile: async (uri, name, maxBytes) => {'),
    replace('            PROVIDER_SEND_TURN_MAX_FILE_BYTES,', '            maxBytes ?? PROVIDER_SEND_TURN_MAX_FILE_BYTES,'),
  ],
};
