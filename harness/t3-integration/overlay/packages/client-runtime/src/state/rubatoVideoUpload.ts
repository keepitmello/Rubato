import {
  ATTACHMENT_UPLOAD_URL_TTL_MS,
  type AttachmentCreateUploadUrlInput,
  type AttachmentCreateUploadUrlResult,
} from "@t3tools/contracts/assets";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { videoMimeType } from "@t3tools/shared/video";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

export interface VideoChunkTransport<E> {
  readonly uploadKey?: string;
  readonly chunkTransport?: (
    url: string,
    range: { readonly start: number; readonly end: number },
  ) => Effect.Effect<void, E>;
}

interface VideoInput<E> extends VideoChunkTransport<E> {
  readonly upload: AttachmentCreateUploadUrlInput;
  readonly environmentId: string;
  readonly resolveUploadUrl: (relativeUrl: string) => string | null;
  readonly transport: (url: string) => Effect.Effect<void, E>;
}

type CycleResult =
  | { readonly status: "uploaded" }
  | { readonly status: "failed"; readonly attachmentId: string | null };

interface Checkpoint {
  readonly slot: AttachmentCreateUploadUrlResult;
  readonly issued: number;
  offset: number;
}

// Only immutable draft attachments share a checkpoint. Never persist a bearer URL, or
// replay it to another host. The authenticated mint must confirm the same id on retry.
const interrupted = new Map<string, Checkpoint>();

export function runVideoUpload<E, R extends CycleResult>(
  input: VideoInput<E>,
  cycle: (
    upload: AttachmentCreateUploadUrlInput,
    transport: (
      url: string,
      slot: AttachmentCreateUploadUrlResult,
    ) => Effect.Effect<void, E | Error>,
  ) => Effect.Effect<R>,
): Effect.Effect<R> {
  const { upload, uploadKey, chunkTransport } = input;
  if (
    !chunkTransport ||
    !uploadKey ||
    upload.type !== "file" ||
    upload.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
    !videoMimeType(upload)
  ) {
    return cycle(upload, input.transport);
  }
  const key = JSON.stringify([
    input.environmentId,
    uploadKey,
    upload.name,
    upload.mimeType,
    upload.sizeBytes,
  ]);
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [id, checkpoint] of interrupted) {
      if (now - checkpoint.issued >= ATTACHMENT_UPLOAD_URL_TTL_MS) interrupted.delete(id);
    }
    let current = interrupted.get(key);
    interrupted.delete(key);
    // Re-mint before expiration on a slow connection. Each request still requires
    // an unexpired signed URL; stale proofs start over with an unrelated id.
    while (true) {
      const previous = current;
      const resumeToken = previous?.slot.relativeUrl.split("/").pop();
      const issued = yield* Clock.currentTimeMillis;
      let renew = false;
      const result = yield* cycle(
        resumeToken ? { ...upload, resumeToken } : upload,
        (url, slot) => {
          const chunk = slot.videoChunkBytes;
          if (!chunk) {
            current = undefined;
            return input.transport(url); // Older direct server.
          }
          const checkpoint = {
            slot,
            issued,
            offset: previous?.slot.attachmentId === slot.attachmentId ? previous.offset : 0,
          };
          current = checkpoint;
          return Effect.gen(function* () {
            while (checkpoint.offset < upload.sizeBytes) {
              const start = checkpoint.offset;
              const end = Math.min(upload.sizeBytes, start + chunk);
              yield* Effect.suspend<void, E | Error, never>(() => {
                const target = input.resolveUploadUrl(checkpoint.slot.relativeUrl);
                if (!target) return Effect.fail(new Error("Upload connection lost."));
                return chunkTransport(`${target}?videoOffset=${start}`, { start, end });
              }).pipe(Effect.retry({ times: 2 }));
              checkpoint.offset = end;
              if (
                end < upload.sizeBytes &&
                (yield* Clock.currentTimeMillis) - issued >= ATTACHMENT_UPLOAD_URL_TTL_MS / 2
              ) {
                renew = true;
                break;
              }
            }
          });
        },
      );
      if (result.status === "failed" && current) {
        if (interrupted.size >= 100) interrupted.delete(interrupted.keys().next().value!);
        interrupted.set(key, current);
        // No completed attachment to release. Interrupted parts are collected by the
        // host's stale-part sweep; explicit cancellation uses the existing delete RPC.
        return { ...result, attachmentId: null };
      }
      if (!renew || result.status === "failed") return result;
    }
  });
}
