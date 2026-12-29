// oxlint-disable effecttsgo/node-builtin-import -- exercise real disconnects and byte-for-byte disk output.
import * as fs from "node:fs";
import * as http from "node:http";
import { basename } from "node:path";
import { videoMimeType } from "@t3tools/shared/video";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
} from "@t3tools/contracts/assets";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { runVideoUpload } from "../../../../packages/client-runtime/src/state/rubatoVideoUpload.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as AssetSigner from "./AssetSigner.ts";
import { layerAttachmentUploadRoute } from "../http.ts";
import { resolveAttachmentPathById, sweepStalePendingAttachments } from "../attachmentStore.ts";
import { deletePendingAttachment, issueAttachmentUploadUrl } from "./AttachmentUpload.ts";
import { VIDEO_CHUNK_BYTES } from "./RubatoVideoUpload.ts";

const testLayer = AssetSigner.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "rubato-video-upload-" })),
  Layer.provideMerge(
    DocumentText.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

const serve = Effect.gen(function* () {
  const services = yield* Layer.build(
    HttpRouter.serve(layerAttachmentUploadRoute, {
      disableLogger: true,
      disableListenLog: true,
    }).pipe(Layer.provideMerge(testLayer), Layer.provideMerge(NodeHttpServer.layerTest)),
  );
  const address = Context.get(services, HttpServer.HttpServer).address;
  if (address._tag === "UnixPathAddress") throw new Error("Expected a TCP server");
  const origin = `http://127.0.0.1:${address.port}`;
  const { attachmentsDir } = Context.get(services, ServerConfig.ServerConfig);
  return {
    attachmentsDir,
    path: (attachmentId: string) => resolveAttachmentPathById({ attachmentsDir, attachmentId }),
    url: (relative: string) => origin + relative,
    mint: (request: AttachmentCreateUploadUrlInput) =>
      issueAttachmentUploadUrl(
        Schema.decodeUnknownSync(AttachmentCreateUploadUrlInput)(request),
      ).pipe(
        Effect.provide(services),
        Effect.map(Schema.decodeUnknownSync(AttachmentCreateUploadUrlResult)),
      ),
    remove: (id: string) => deletePendingAttachment(id).pipe(Effect.provide(services)),
  };
});

const file = process.env.RUBATO_TEST_VIDEO_FILE;
const name = file ? basename(file) : "source.avi";
const mimeType = videoMimeType({ name, mimeType: "" }) ?? "video/x-msvideo";
const headers = { "cf-ray": "test-tunnel", "content-type": mimeType };

function readRange(path: string | undefined, start: number, end: number) {
  if (!path) return Buffer.alloc(end - start, `video frame at ${start}`);
  const fd = fs.openSync(path, "r");
  try {
    const bytes = Buffer.allocUnsafe(end - start);
    expect(fs.readSync(fd, bytes, 0, bytes.length, start)).toBe(bytes.length);
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}
async function post(url: string, bytes: Uint8Array) {
  const response = await fetch(url, { method: "POST", headers, body: new Uint8Array(bytes) });
  await response.arrayBuffer();
  return response.status;
}

function disconnect(url: string, bytes: Uint8Array) {
  return new Promise<void>((resolve) => {
    const request = http.request(url, {
      method: "POST",
      headers: { ...headers, "content-length": bytes.length },
    });
    request.on("error", () => {}).once("close", () => resolve());
    request.write(bytes.subarray(0, bytes.length / 2), () => request.destroy());
  });
}

const video = {
  type: "file",
  name,
  mimeType,
  sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES + 123,
} as const;

it.effect(
  "resumes a disconnected indirect video at the last acknowledgement and publishes only complete original bytes",
  () =>
    Effect.gen(function* () {
      const host = yield* serve;
      const sizeBytes = file ? fs.statSync(file).size : video.sizeBytes;
      expect(sizeBytes).toBeGreaterThan(PROVIDER_SEND_TURN_MAX_FILE_BYTES);
      let stopped = true;
      const interruption = 3 * VIDEO_CHUNK_BYTES;
      const starts: number[] = [];
      const ids: string[] = [];
      let lostFinalAck = true;
      const run = () =>
        runVideoUpload(
          {
            environmentId: EnvironmentId.make("host"),
            upload: { ...video, sizeBytes },
            uploadKey: "immutable-original",
            resolveUploadUrl: host.url,
            transport: () => Effect.die("A relay must not receive the whole movie"),
            chunkTransport: (url, { start, end }) =>
              Effect.tryPromise(async () => {
                starts.push(start);
                const bytes = readRange(file, start, end);
                expect(bytes.length).toBeLessThanOrEqual(VIDEO_CHUNK_BYTES);
                if (stopped && start === interruption) {
                  await disconnect(url, bytes);
                  throw new Error("Disconnected mid-chunk");
                }
                expect(await post(url, bytes)).toBe(204);
                if (end === sizeBytes && lostFinalAck) {
                  lostFinalAck = false;
                  throw new Error("Dropped response");
                }
              }),
          },
          (upload, transport) =>
            host.mint(upload).pipe(
              Effect.orDie,
              Effect.flatMap((slot) => {
                ids.push(slot.attachmentId);
                return transport(host.url(slot.relativeUrl), slot).pipe(
                  Effect.match({
                    onSuccess: () => ({
                      status: "uploaded" as const,
                      attachmentId: slot.attachmentId,
                    }),
                    onFailure: () => ({
                      status: "failed" as const,
                      attachmentId: slot.attachmentId,
                    }),
                  }),
                );
              }),
            ),
        );
      expect(yield* run()).toMatchObject({ status: "failed", attachmentId: null });
      expect(host.path(ids[0]!)).toBeNull();
      const parts = fs.readdirSync(host.attachmentsDir);
      expect(parts).toHaveLength(1);
      expect(parts[0]).toMatch(/\.part$/);
      expect(fs.statSync(`${host.attachmentsDir}/${parts[0]}`).size).toBe(interruption);
      stopped = false;
      starts.length = 0;
      expect(yield* run()).toEqual({ status: "uploaded", attachmentId: ids[0] });
      expect(ids).toEqual([ids[0], ids[0]]);
      expect(starts[0]).toBe(interruption);
      expect(starts.at(-1)).toBe(starts.at(-2));
      const saved = host.path(ids[0]!)!;
      expect(fs.statSync(saved).size).toBe(sizeBytes);
      for (let start = 0; start < sizeBytes; start += VIDEO_CHUNK_BYTES) {
        const end = Math.min(sizeBytes, start + VIDEO_CHUNK_BYTES);
        expect(readRange(saved, start, end).equals(readRange(file, start, end))).toBe(true);
      }
      expect(fs.readdirSync(host.attachmentsDir)).toHaveLength(1);
      // Optionally hand the actual received fixture to an external reader check.
      const output = process.env.RUBATO_TEST_VIDEO_OUTPUT;
      if (file && output) fs.copyFileSync(saved, output, fs.constants.COPYFILE_EXCL);
      yield* host.remove(ids[0]!);
      expect(fs.readdirSync(host.attachmentsDir)).toEqual([]);
    }),
  30_000,
);

it.effect(
  "enforces the signed slot, range, byte count, replay identity and partial cleanup",
  () =>
    Effect.gen(function* () {
      const host = yield* serve;
      const slot = yield* host.mint(video);
      const resumeToken = slot.relativeUrl.split("/").pop()!;
      const path = host.url(slot.relativeUrl);
      const bytes = Buffer.alloc(VIDEO_CHUNK_BYTES, 7);
      const first = `${path}?videoOffset=0`;
      const send = (url: string, body: Buffer = bytes) => Effect.promise(() => post(url, body));
      expect(yield* send(`${path}x?videoOffset=0`)).toBe(404);
      expect(yield* send(`${path}?videoOffset=1`)).toBe(400);
      expect(yield* send(`${path}?videoOffset=${VIDEO_CHUNK_BYTES}`)).toBe(409);
      expect(yield* send(first, bytes.subarray(1))).toBe(400);
      expect(
        (yield* host.mint({ ...video, name: "other.avi", resumeToken })).attachmentId,
      ).not.toBe(slot.attachmentId);
      expect(
        (yield* host.mint({ ...video, resumeToken: resumeToken + "x" })).attachmentId,
      ).not.toBe(slot.attachmentId);
      expect(yield* send(first)).toBe(204);
      expect(yield* send(first)).toBe(204);
      expect(yield* send(first, Buffer.alloc(bytes.length))).toBe(409);
      expect(host.path(slot.attachmentId)).toBeNull();
      yield* host.remove(slot.attachmentId);
      expect(fs.readdirSync(host.attachmentsDir)).toEqual([]);
      expect(yield* send(first)).toBe(204);
      expect(
        sweepStalePendingAttachments({
          attachmentsDir: host.attachmentsDir,
          nowMs: Date.now() + 2 * 3600_000,
        }).deleted,
      ).toBe(1);
      const small = yield* host.mint({ ...video, sizeBytes: 4 });
      expect(small.videoChunkBytes).toBeUndefined();
      expect(yield* send(host.url(small.relativeUrl), bytes.subarray(0, 4))).toBe(204);
      const pdf = yield* host.mint({ ...video, name: "book.pdf", mimeType: "application/pdf" });
      expect(pdf.videoChunkBytes).toBeUndefined();
      expect(yield* send(`${host.url(pdf.relativeUrl)}?videoOffset=0`)).toBe(400);
    }),
  20_000,
);
