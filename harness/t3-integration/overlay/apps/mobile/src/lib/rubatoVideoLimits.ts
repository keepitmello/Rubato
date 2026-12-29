import { clampFileAttachmentUploadBytes } from "@t3tools/client-runtime/state/attachments";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { videoMimeType } from "@t3tools/shared/video";

type FileInfo = { readonly name: string; readonly mimeType?: string | undefined };

// A direct-route maxUploadBytes alone does not mean this phone can resume an upload.
export function videoUploadLimit(maxBytes: number, chunkedVideoMaxBytes?: number): number {
  return chunkedVideoMaxBytes === undefined
    ? clampFileAttachmentUploadBytes(maxBytes)
    : Math.min(chunkedVideoMaxBytes, PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
}

export function mobileFileLimit(file: FileInfo, maxBytes: number, chunkedVideoMaxBytes?: number) {
  return videoMimeType({ name: file.name, mimeType: file.mimeType ?? "" }) !== null
    ? videoUploadLimit(maxBytes, chunkedVideoMaxBytes)
    : clampFileAttachmentUploadBytes(maxBytes);
}

// A share, clipboard copy or rewind may arrive before a destination has been picked.
// Admission to the upload queue and outbox is always checked against that host again.
export function localFileLimit(file: FileInfo) {
  return mobileFileLimit(file, PROVIDER_SEND_TURN_MAX_FILE_BYTES, PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
}
