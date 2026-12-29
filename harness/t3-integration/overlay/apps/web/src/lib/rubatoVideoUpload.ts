import { PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { videoMimeType } from "@t3tools/shared/video";

type MediaFile = { readonly name: string; readonly mimeType?: string; readonly type?: string };

export function isVideoFile(file: MediaFile): boolean {
  return videoMimeType({ name: file.name, mimeType: file.mimeType ?? file.type ?? "" }) !== null;
}

/** A relay's extra allowance applies only to video, and only if this host advertises it. */
export function videoUploadLimit<T extends number | null>(
  file: MediaFile,
  ordinary: T,
  advertised?: number | undefined,
): T | number {
  if (ordinary === null || !advertised || !isVideoFile(file)) return ordinary;
  return Math.max(ordinary, Math.min(advertised, PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES));
}

export interface UploadRange {
  readonly start: number;
  readonly end: number;
}

export function videoTransports<T>(
  uploadKey: string,
  send: (url: string, range?: UploadRange) => T,
) {
  return {
    uploadKey,
    transport: (url: string) => send(url),
    chunkTransport: (url: string, range: UploadRange) => send(url, range),
  };
}

/** A Blob slice is a view into the original File; don't buffer a movie in JS or over IPC. */
export function uploadPart(file: File, range?: UploadRange) {
  if (!range) return file;
  return file.slice(range.start, range.end, file.type);
}

export function uploadProgress(size: number, fraction: number, range?: UploadRange) {
  return range ? (range.start + fraction * (range.end - range.start)) / size : fraction;
}

// A legacy POST can succeed with any 2xx. A chunk requires the server's explicit acknowledgement.
export function uploadAccepted(status: number, range?: UploadRange) {
  return range ? status === 204 : status >= 200 && status < 300;
}
