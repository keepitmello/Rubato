// oxlint-disable effecttsgo/node-builtin-import -- exclusive publication and positioned reads.
import * as fs from "node:fs/promises";
import { dirname } from "node:path";
import type { AttachmentCreateUploadUrlInput } from "@t3tools/contracts/assets";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { videoMimeType } from "@t3tools/shared/video";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { attachmentFileExtension } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import type { AttachmentUploadClaims } from "./AttachmentUpload.ts";

export const VIDEO_CHUNK_BYTES = 4 * 1024 * 1024;
export function chunkedVideo(file: AttachmentCreateUploadUrlInput | AttachmentUploadClaims) {
  return (
    file.type === "file" &&
    file.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES &&
    file.sizeBytes <= PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES &&
    !!videoMimeType(file)
  );
}

export function resumeVideoId(
  input: AttachmentCreateUploadUrlInput,
  proof: AttachmentUploadClaims | null,
) {
  if (
    !proof ||
    !chunkedVideo(input) ||
    proof.type !== "file" ||
    proof.sizeBytes !== input.sizeBytes ||
    proof.name !== input.name ||
    proof.mimeType !== input.mimeType
  )
    return undefined;
  return proof.attachmentId;
}

// Bound in-flight memory across signed requests. Only the short filesystem commit
// is serialized; a slow network stream cannot hold the publication lock.
const readers = Semaphore.makeUnsafe(4);
const publish = Semaphore.makeUnsafe(1);
const partialPath = (attachmentsDir: string, id: string) =>
  resolveAttachmentRelativePath({ attachmentsDir, relativePath: `${id}.video.part` });

export function dropPartialVideo(directory: string, attachmentId: string) {
  const path = partialPath(directory, attachmentId);
  if (!path) return Effect.void;
  return Effect.tryPromise(() => fs.rm(path, { force: true })).pipe(
    publish.withPermits(1),
    Effect.ignore,
  );
}

async function fileSize(path: string) {
  try {
    const file = await fs.lstat(path);
    if (!file.isFile()) throw new Error("Expected a regular upload file.");
    return file.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function matches(path: string, start: number, data: Buffer) {
  const handle = await fs.open(path, "r");
  try {
    const bytes = Buffer.allocUnsafe(Math.min(data.length, 64 * 1024));
    let position = 0;
    while (position < data.length) {
      const { bytesRead } = await handle.read(
        bytes,
        0,
        Math.min(bytes.length, data.length - position),
        start + position,
      );
      if (
        !bytesRead ||
        !data.subarray(position, position + bytesRead).equals(bytes.subarray(0, bytesRead))
      )
        return false;
      position += bytesRead;
    }
    return true;
  } finally {
    await handle.close();
  }
}

// A retry after a dropped acknowledgement must match the committed range, including
// the final range. Never open an already published inode for writing.
async function commit(part: string, final: string, total: number, start: number, data: Buffer) {
  const end = start + data.length;
  const published = await fileSize(final);
  if (published !== null) return published === total && (await matches(final, start, data));
  const size = (await fileSize(part)) ?? 0;
  if (size < start || size > total) return false;
  if (size >= end) {
    if (!(await matches(part, start, data))) return false;
  } else {
    // A crashed append may leave a short tail. Recover only its unacknowledged bytes.
    if (size > start) await fs.truncate(part, start);
    await fs.appendFile(part, data, { mode: 0o600 });
  }
  if (end === total) {
    if ((await fileSize(part)) !== total) return false;
    // Same directory, no overwrite, no copy window exposing a partial attachment.
    await fs.link(part, final);
    await fs.unlink(part);
  }
  return true;
}

const invalid = () => HttpServerResponse.text("Invalid video chunk.", { status: 400 });

export function postVideoChunk(
  request: HttpServerRequest.HttpServerRequest,
  claims: AttachmentUploadClaims,
  offset: string,
  reserve: (
    directory: string,
    size: number,
  ) => Effect.Effect<boolean, never, import("effect/Scope").Scope>,
) {
  return Effect.gen(function* () {
    const start = Number(offset);
    if (
      !chunkedVideo(claims) ||
      !Number.isSafeInteger(start) ||
      String(start) !== offset ||
      start < 0 ||
      start >= claims.sizeBytes ||
      start % VIDEO_CHUNK_BYTES !== 0
    )
      return invalid();
    const expected = Math.min(VIDEO_CHUNK_BYTES, claims.sizeBytes - start);
    const length = request.headers["content-length"];
    if (length !== undefined && Number(length) !== expected) return invalid();
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const part = partialPath(attachmentsDir, claims.attachmentId);
    const final = resolveAttachmentRelativePath({
      attachmentsDir,
      relativePath: claims.attachmentId + attachmentFileExtension(claims.name),
    });
    if (!part || !final) return invalid();
    const dir = dirname(final);
    yield* Effect.tryPromise(() => fs.mkdir(dir, { recursive: true }));
    // The direct store reserves two copies. The acknowledged prefix is already on disk.
    if (!(yield* reserve(dir, claims.sizeBytes - start / 2))) {
      return HttpServerResponse.text("Not enough disk space for this file.", { status: 507 });
    }
    const data = Buffer.allocUnsafe(expected);
    let received = 0;
    yield* Stream.runDrain(
      request.stream.pipe(
        Stream.takeWhile((bytes) => {
          received += bytes.length;
          if (received > expected) return false;
          data.set(bytes, received - bytes.length);
          return true;
        }),
      ),
    );
    if (received !== expected) return invalid();
    const ok = yield* Effect.tryPromise(() =>
      commit(part, final, claims.sizeBytes, start, data),
    ).pipe(Effect.uninterruptible, publish.withPermits(1));
    return ok
      ? HttpServerResponse.empty({ status: 204 })
      : HttpServerResponse.text("Video chunk conflicts with existing bytes.", { status: 409 });
  }).pipe(
    Effect.scoped,
    readers.withPermits(1),
    Effect.catch(() =>
      Effect.succeed(HttpServerResponse.text("Failed to persist upload.", { status: 500 })),
    ),
  );
}
