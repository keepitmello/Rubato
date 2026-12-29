import { expect, it } from "@effect/vitest";
import {
  ATTACHMENT_UPLOAD_URL_TTL_MS,
  type AttachmentCreateUploadUrlInput,
} from "@t3tools/contracts/assets";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { runAttachmentUploadCycle } from "./attachments.ts";

const video = {
  type: "file",
  name: "movie.mov",
  mimeType: "video/quicktime",
  sizeBytes: PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
} as const;
const base = {
  registry: AtomRegistry.make(),
  environmentId: EnvironmentId.make("host"),
  upload: video,
  uploadKey: "immutable-file",
  remove: { label: "delete", run: () => Effect.void },
  resolveUploadUrl: (relative: string) => `https://remote.test${relative}`,
};
const slot = {
  attachmentId: "pending-1",
  relativeUrl: "/api/attachments/upload/signed",
  expiresAt: ATTACHMENT_UPLOAD_URL_TTL_MS,
};

it.effect("keeps the single-request path on legacy hosts and on small files", () =>
  Effect.gen(function* () {
    for (const legacy of [true, false]) {
      let posts = 0;
      const result = yield* runAttachmentUploadCycle({
        ...base,
        upload: legacy ? video : { ...video, sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
        createUploadUrl: { label: "mint", run: () => Effect.succeed(slot) },
        chunkTransport: () => Effect.die("unexpected chunk"),
        transport: () =>
          Effect.sync(() => {
            posts++;
          }),
      });
      expect(result.status).toBe("uploaded");
      expect(posts).toBe(1);
    }
  }),
);

it.effect("renews a slow transfer without restarting or reporting an incomplete 2 GiB video", () =>
  Effect.gen(function* () {
    let sent = 0;
    const requests: AttachmentCreateUploadUrlInput[] = [];
    const result = yield* runAttachmentUploadCycle({
      ...base,
      createUploadUrl: {
        label: "mint",
        run: (_, request) =>
          Effect.sync(() => {
            requests.push(request.input);
            return { ...slot, videoChunkBytes: 4 * 1024 * 1024 };
          }),
      },
      transport: () => Effect.die("unexpected single upload"),
      chunkTransport: (url, { start, end }) =>
        Effect.gen(function* () {
          expect(start).toBe(sent);
          expect(url).toBe(`${base.resolveUploadUrl(slot.relativeUrl)}?videoOffset=${start}`);
          if (start === 0) yield* TestClock.adjust(ATTACHMENT_UPLOAD_URL_TTL_MS / 2);
          sent = end;
        }),
    });
    expect(result).toEqual({ status: "uploaded", attachmentId: slot.attachmentId });
    expect(sent).toBe(video.sizeBytes);
    expect(requests).toEqual([video, { ...video, resumeToken: "signed" }]);
  }),
);
