export const videoDesktopOverlays = [
  "apps/web/src/lib/rubatoVideoUpload.ts",
  "apps/web/src/components/chat/rubatoLocalVideo.ts",
  "apps/web/src/components/chat/rubatoLocalVideo.test.ts",
];

const chat = "apps/web/src/components/chat";
export const videoDesktopEdits = {
  "apps/web/src/lib/attachmentUploadQueue.ts": [
    ['const UPLOAD_STALL_TIMEOUT_MS = ', 'import * as rubatoVideo from "./rubatoVideoUpload";\n\n'],
    ['  readonly file: File;\n', '  readonly range?: rubatoVideo.UploadRange | undefined;\n'],
    ['input.onProgress(event.loaded / event.total);',
      'input.onProgress(rubatoVideo.uploadProgress(input.file.size, event.loaded / event.total, input.range));', 'replace'],
    ['xhr.status >= 200 && xhr.status < 300', 'rubatoVideo.uploadAccepted(xhr.status, input.range)', 'replace'],
    ['xhr.send(input.file);', 'xhr.send(rubatoVideo.uploadPart(input.file, input.range));', 'replace'],
    ['    transport: (url) =>', '    ...rubatoVideo.videoTransports(job.image.id, (url, range) =>', 'replace'],
    ['          uploadBytes({\n', '          uploadBytes({\n            range,\n', 'replace'],
    ['        catch: attachmentUploadError,\n      }),', '        catch: attachmentUploadError,\n      })),', 'replace'],
  ],
  "apps/web/src/components/ChatView.tsx": [
    ['                                maxFileAttachmentBytes={maxFileAttachmentBytes}\n',
      '                                chunkedVideoMaxBytes={attachmentEnvironmentConfig?.environment.capabilities.fileAttachments?.chunkedVideoMaxBytes}\n'],
  ],
  [`${chat}/composerAttachmentFiles.ts`]: [
    ['import type { EnvironmentId }', 'import { videoUploadLimit } from "../../lib/rubatoVideoUpload";\n'],
    ['interface FileAttachmentCapabilityState {', 'interface FileAttachmentCapabilityState {\n  readonly chunkedVideoMaxBytes?: number | undefined;', 'replace'],
    ['interface FileUploadLimit {', 'interface FileUploadLimit {\n  readonly chunkedVideoMaxBytes?: number | undefined;', 'replace'],
    ['    indirectRoute: indirectUploadRoute(connection, advertised?.tailscalePeer),',
      '    ...(advertised?.chunkedVideoMaxBytes ? { chunkedVideoMaxBytes: advertised.chunkedVideoMaxBytes } : {}),\n'],
    ['  file: Pick<ComposerFileAttachment, "sizeBytes" | "uploadedAttachmentId" | "uploadEnvironmentId">,',
      '  file: Pick<ComposerFileAttachment, "sizeBytes" | "uploadedAttachmentId" | "uploadEnvironmentId"> & { name?: string; mimeType?: string },', 'replace'],
    ['  maxFileAttachmentBytes: number | null,\n  environmentId: EnvironmentId,',
      '  maxFileAttachmentBytes: number | null,\n  environmentId: EnvironmentId,\n  chunkedVideoMaxBytes?: number,', 'replace'],
    ['file.sizeBytes <= maxFileAttachmentBytes',
      'file.sizeBytes <= videoUploadLimit({ ...file, name: file.name ?? "" }, maxFileAttachmentBytes, chunkedVideoMaxBytes)', 'replace'],
    ['!fileFitsUploadLimit(file, maxFileAttachmentBytes, input.environmentId)',
      '!fileFitsUploadLimit(file, maxFileAttachmentBytes, input.environmentId, input.chunkedVideoMaxBytes)', 'replace'],
    ['      oversizedFile,\n      maxFileAttachmentBytes,',
      '      oversizedFile,\n      videoUploadLimit(oversizedFile, maxFileAttachmentBytes, input.chunkedVideoMaxBytes),', 'replace'],
  ],
  [`${chat}/useComposerAttachmentIntake.ts`]: [
    ['import { useMessages, msg }', 'import { isVideoFile, videoUploadLimit } from "../../lib/rubatoVideoUpload";\n'],
    ['  readonly fileStagingLimit: number | null;', '  readonly chunkedVideoMaxBytes?: number | undefined;\n'],
    ['        file.type === mimeType\n', '        file.type === mimeType || isVideoFile(file)\n', 'replace'],
    ['      const unstageableError =', '      const stagingLimit = videoUploadLimit(file, fileStagingLimit, input.chunkedVideoMaxBytes);\n'],
    ['fileStagingLimit !== null && file.size > fileStagingLimit',
      'stagingLimit !== null && file.size > stagingLimit', 'replace'],
    ['                fileStagingLimit,\n                indirectUploadRoute,',
      '                stagingLimit,\n                indirectUploadRoute,', 'replace'],
    // A video stays in the movable draft until send, even where upstream usually inserts its path.
    ['if (fallbackError !== null && insertLocalFileFallbackPaths && file.size > 0)',
      'if (!isVideoFile(file) && fallbackError !== null && insertLocalFileFallbackPaths && file.size > 0)', 'replace'],
    ['if (file.size > fileStagingLimit)', 'if (stagingLimit === null || file.size > stagingLimit)', 'replace'],
  ],
  [`${chat}/ChatComposer.tsx`]: [
    ['import { copySnapshot }', 'import { localVideoPath, trustedVideoTarget } from "./rubatoLocalVideo";\nimport { videoUploadLimit } from "../../lib/rubatoVideoUpload";\n'],
    ['  maxFileAttachmentBytes: number | null;', '  chunkedVideoMaxBytes?: number | undefined;\n'],
    ['    maxFileAttachmentBytes,\n    indirectUploadRoute,', '    chunkedVideoMaxBytes,\n'],
    ['      maxFileAttachmentBytes,\n      indirectRoute: indirectUploadRoute,', '      chunkedVideoMaxBytes,\n'],
    ['fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId)',
      'fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId, chunkedVideoMaxBytes)', 'replace'],
    ['    maxFileAttachmentBytes,\n    restoreComposerDraftFileBytes,', '    chunkedVideoMaxBytes,\n'],
    ['      fileStagingLimit,\n      indirectUploadRoute,\n      existingAttachmentNames:', '      chunkedVideoMaxBytes,\n'],
    ['      stageComposerAttachments,\n      fileStagingLimit,', '      chunkedVideoMaxBytes,\n'],
    ['          : { maxBytes: fileStagingLimit, indirectRoute: indirectUploadRoute };',
      '          : { maxBytes: videoUploadLimit(file, fileStagingLimit, chunkedVideoMaxBytes), indirectRoute: indirectUploadRoute };', 'replace'],
    ['        videos={composerVideos}', '        chunkedVideoMaxBytes={chunkedVideoMaxBytes}\n'],
    ['        files={composerOtherFiles}', '        chunkedVideoMaxBytes={chunkedVideoMaxBytes}\n'],
    ['  getSendContext: () => {\n', '  getSendContext: () => {\n    localVideoTarget?: (destination: EnvironmentId) => FolderDropTarget;\n', 'replace'],
    ['  const createLocalFileFallbackPathResolver = () => {',
      `  const localVideoTarget = useStableCallback((destination: EnvironmentId): FolderDropTarget =>
    destination !== environmentId || questionAttachmentTarget || isEditingQueuedMessage ? "remote" :
      trustedVideoTarget(resolveFolderTarget, canUseLocalFileFallback, readHostEnvironmentId() === environmentId, window.desktopBridge));

`],
    ['      startAttachmentUpload({\n        environmentId,\n        image: attachment,',
      '      if (attachment.type === "file" && localVideoPath(attachment, localVideoTarget(environmentId), window.desktopBridge)) continue;\n'],
    ['        answeringPendingUserInput: activePendingProgress !== null,', '        localVideoTarget,\n'],
  ],
  [`${chat}/ComposerAttachmentStrip.tsx`]: [
    ['import { fileFitsUploadLimit }', 'import { videoUploadLimit } from "../../lib/rubatoVideoUpload";\n'],
    ['  videos,\n  pendingSnapShotAnimations,', '  chunkedVideoMaxBytes,\n'],
    ['  readonly videos: ReadonlyArray<ComposerFileAttachment>;', '  readonly chunkedVideoMaxBytes?: number | undefined;\n'],
    ['  maxFileAttachmentBytes,\n  fileStagingLimit,', '  chunkedVideoMaxBytes,\n'],
    ['  readonly fileStagingLimit: number | null;', '  readonly chunkedVideoMaxBytes?: number | undefined;\n'],
    ...["videos", "files"].map((group) => {
      const anchor = `      {${group}.map((file) => {\n`;
      return [anchor, anchor + "        const maxFileAttachmentBytes = videoUploadLimit(file, ordinaryLimit, chunkedVideoMaxBytes);\n", "replace"];
    }),
    ['  maxFileAttachmentBytes,\n  environmentId,', '  maxFileAttachmentBytes: ordinaryLimit,\n  environmentId,', 'replace'],
    ['  maxFileAttachmentBytes,\n  fileStagingLimit,', '  maxFileAttachmentBytes: ordinaryLimit,\n  fileStagingLimit,', 'replace'],
    ['file.sizeBytes <= fileStagingLimit;', 'file.sizeBytes <= videoUploadLimit(file, fileStagingLimit, chunkedVideoMaxBytes);', 'replace'],
  ],
  [`${chat}/useComposerSend.ts`]: [
    ['import * as Equal from "effect/Equal";', 'import { prepareVideoSend } from "./rubatoLocalVideo";\n'],
    ['    const sendSnapshot = snapshotComposerSend({', '    const draftSnapshot = snapshotComposerSend({', 'replace'],
    ['    const {\n      files: composerFilesSnapshot,',
      `    const preparing = prepareVideoSend(draftSnapshot, approvalFeedbackTarget ? undefined : sendCtx.localVideoTarget, environmentId, sendInFlightRef,
      () => useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
      () => readPendingEnvironmentChange() === null && readEnvironmentScope(environmentId, AuthOrchestrationOperateScope));
    const sendSnapshot = preparing ? await preparing : draftSnapshot;
    if (!sendSnapshot) return setThreadError(threadIdForSend, m(msg("Draft changed while preparing this message. Review it and send again.")));
`],
    ['const attachmentIdsAtSend = composerAttachmentsSnapshot.map((attachment) => attachment.id);',
      'const attachmentIdsAtSend = draftSnapshot.attachments.map((attachment) => attachment.id);', 'replace'],
    ['        for (const attachment of composerAttachmentsSnapshot) {',
      '        for (const attachment of draftSnapshot.attachments) {', 'replace'],
  ],
};
