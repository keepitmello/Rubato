import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES as direct,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES as usual,
} from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mock = vi.hoisted(() => ({
  files: new Map<string, Buffer>(),
  pick: vi.fn(),
  pickFiles: vi.fn(),
  compress: vi.fn(),
  mint: vi.fn(),
  upload: vi.fn(),
  scope: true,
  id: 0,
}));
vi.mock("./uuid", () => ({ uuidv4: () => `id-${++mock.id}` }));
vi.mock("expo", () => ({ requireNativeModule: () => ({ compress: mock.compress }) }));
vi.mock("expo-image-picker", () => ({ launchImageLibraryAsync: mock.pick }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: mock.pickFiles }));
vi.mock("expo-file-system", () => {
  class Directory {
    uri: string;
    constructor(root: { uri: string } | string, name?: string) {
      this.uri = (typeof root === "string" ? root : root.uri) + (name ? `/${name}` : "");
    }
    create() {}
  }
  class File extends Directory {
    get exists() { return mock.files.has(this.uri); }
    get size() { return mock.files.get(this.uri)?.length ?? 0; }
    override create() { mock.files.set(this.uri, Buffer.alloc(0)); }
    delete() { mock.files.delete(this.uri); }
    copy(dest: File) { mock.files.set(dest.uri, mock.files.get(this.uri)!); }
    upload(url: string, options: unknown) { return mock.upload(mock.files.get(this.uri), url, options); }
    open() {
      const uri = this.uri;
      return {
        offset: 0,
        close() {},
        async readBytes(length: number) {
          // Short reads must not introduce holes or repeat the preceding bytes.
          const bytes = mock.files.get(uri)!.subarray(this.offset, this.offset + Math.min(length, 400_001));
          this.offset += bytes.length;
          return bytes;
        },
        async writeBytes(bytes: Uint8Array) {
          mock.files.set(uri, Buffer.concat([mock.files.get(uri)!, bytes]));
        },
      };
    }
  }
  return {
    Directory, File, FileMode: { ReadOnly: "r", WriteOnly: "w" }, UploadType: { BINARY_CONTENT: 0 },
    Paths: { document: { uri: "file:///documents" }, cache: { uri: "file:///cache" } },
  };
});
vi.mock("./composerAttachmentPreviewRetention", () => ({}));
vi.mock("../state/assets", () => ({ assetEnvironment: {} }));
vi.mock("../state/atom-registry", () => ({
  appAtomRegistry: { get: () => Option.some({ httpBaseUrl: "https://host.example/" }) },
}));
vi.mock("../state/session", () => ({
  readEnvironmentScope: () => mock.scope,
  environmentSession: { preparedConnectionValueAtom: () => null },
}));
vi.mock("../state/attachments", () => ({
  attachmentEnvironment: { createUploadUrl: { run: mock.mint } },
}));

import { pickComposerMedia, pickComposerFiles } from "./composerImages";
import { canUploadComposerAttachment } from "./composerAttachmentUploadQueue";
import { resolveThreadOutboxDispatchStep } from "../state/thread-outbox-model";
import { selectIncomingShareAttachmentsForServer } from "../features/sharing/incoming-share-model";
import { uploadComposerAttachment } from "./attachmentUpload";
import { uploadVideoChunk } from "./rubatoVideoChunk";

const host = EnvironmentId.make("video-host");
const uri = "file:///picker/movie.mov";
const video = { uri, name: "movie.mov", type: "video", fileName: "movie.mov", mimeType: "video/quicktime" };
const options = { existingCount: 0, maxVideoBytes: usual, chunkedVideoMaxBytes: direct };
const large = Buffer.alloc(usual + 31, "original-video-bytes-");
const staged = {
  id: "draft", type: "file" as const, name: video.name, mimeType: video.mimeType,
  sizeBytes: large.length, fileUri: "file:///documents/t3-composer-attachments/owned.mov",
};
const temporary = () => [...mock.files.keys()].filter((path) => path.startsWith("file:///cache/"));

describe("phone video intake", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.files.clear();
    mock.files.set(uri, large);
    mock.scope = true;
    mock.pick.mockResolvedValue({ canceled: false, assets: [video] });
  });

  it("keeps library, camera and Files originals and does not lift document limits", async () => {
    const result = await pickComposerMedia(options);
    expect(mock.pick).toHaveBeenCalledWith(expect.objectContaining({ base64: false, videoExportPreset: 0 }));
    expect(result.error).toBeNull();
    expect(mock.files.get(result.attachments[0]!.fileUri!)).toBe(large);
    mock.pickFiles.mockResolvedValue({ canceled: false, assets: [video, { uri, name: "movie.pdf", mimeType: "application/pdf" }] });
    const files = await pickComposerFiles({ ...options, maxBytes: usual });
    expect(files.files.map((file) => file.name)).toEqual([video.name]);
    expect(files.error).toContain("movie.pdf");
    const camera = await pickComposerMedia({ ...options, source: { captureMedia: mock.pick } });
    expect(mock.pick).toHaveBeenLastCalledWith(direct);
    expect(mock.files.get(camera.attachments[0]!.fileUri!)).toBe(large);
    expect(mock.compress).not.toHaveBeenCalled();
  });

  it("requires an advertised video cap throughout selection, pre-upload, shares and outbox", async () => {
    expect((await pickComposerMedia({ existingCount: 0, maxVideoBytes: direct })).attachments).toEqual([]);
    for (const capable of [false, true]) {
      const cap = capable ? { chunkedVideoMaxBytes: direct } : {};
      const serverConfig = { environment: { capabilities: { fileAttachments: { maxUploadBytes: usual, ...cap } } } };
      const doc = { ...staged, name: "report.pdf", mimeType: "application/pdf" };
      expect(canUploadComposerAttachment(staged, serverConfig)).toBe(capable);
      expect(canUploadComposerAttachment(doc, serverConfig)).toBe(false);
      expect(canUploadComposerAttachment({ ...staged, sizeBytes: direct + 1 }, serverConfig)).toBe(false);
      expect(selectIncomingShareAttachmentsForServer({ attachments: [staged, doc], serverConfig }))
        .toMatchObject({ status: "ready", attachments: capable ? [staged] : [] });
      const dispatch = (fileAttachments: typeof staged[]) => resolveThreadOutboxDispatchStep({
        deliveryAction: "send", fileAttachments, serverConfig: { maxFileUploadBytes: usual, ...cap },
      }).step;
      expect(dispatch([staged])).toBe(capable ? "send" : "restore");
      expect(dispatch([staged, doc])).toBe("restore");
    }
  });

  it("only the compressed-video menu choice encodes, replaces metadata and clears the temporary copy", async () => {
    const small = Buffer.from("compressed-copy");
    mock.compress.mockImplementation(async (_: string, dest: string) => mock.files.set(dest, small));
    const result = await pickComposerMedia({ ...options, source: "compressed-video" });
    expect(mock.pick).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ["videos"] }));
    expect(result.attachments).toMatchObject([{ name: "movie-small.mp4", mimeType: "video/mp4", sizeBytes: small.length }]);
    expect(mock.files.get(result.attachments[0]!.fileUri!)).toBe(small);
    expect(mock.files.get(uri)).toBe(large);
    expect(temporary()).toEqual([]);
  });

  it("never falls back to the original when an encoder fails or produces a larger file", async () => {
    mock.compress.mockRejectedValueOnce(new Error("encoder failure"))
      .mockImplementationOnce(async (_: string, dest: string) => mock.files.set(dest, large));
    for (let n = 0; n < 2; n++) {
      const result = await pickComposerMedia({ ...options, source: "compressed-video" });
      expect(result.error).toBeTruthy();
      expect(result.attachments).toEqual([]);
      expect(temporary()).toEqual([]);
    }
  });

  it("checks scope, resumes after a lost chunk and matches every byte across the 50 MiB boundary", async () => {
    mock.files.set(staged.fileUri, large);
    const piece = 4 * 1024 * 1024;
    const received = Buffer.alloc(large.length);
    let offline = true;
    const starts: number[] = [];
    const progress: number[] = [];
    mock.mint.mockImplementation(() => Effect.succeed({
      attachmentId: "minted-video", relativeUrl: "/api/attachments/upload/signed", videoChunkBytes: piece,
    }));
    mock.upload.mockImplementation(async (bytes: Buffer, url: string, init: { httpMethod: string }) => {
      expect(init.httpMethod).toBe("POST");
      expect(bytes.length).toBeLessThanOrEqual(piece);
      const start = Number(new URL(url).searchParams.get("videoOffset"));
      starts.push(start);
      if (start === piece && offline) return { status: 200 }; // Not a chunk acknowledgement.
      bytes.copy(received, start);
      return { status: 204 };
    });
    const send = () => Effect.runPromise(uploadComposerAttachment(host, staged, (p) => progress.push(p)));
    mock.scope = false;
    await expect(send()).rejects.toThrow();
    expect(mock.mint).not.toHaveBeenCalled();
    mock.scope = true;
    await expect(send()).rejects.toThrow();
    expect(temporary()).toEqual([]);
    expect(starts[0]).toBe(0);
    starts.length = 0;
    offline = false;
    await expect(send()).resolves.toBe("minted-video");
    expect(starts[0]).toBe(piece);
    expect(received.equals(large)).toBe(true);
    expect(progress.at(-1)).toBe(1);
    expect(temporary()).toEqual([]);
  });

  it("aborts before posting and refuses non-composer paths", async () => {
    mock.files.set(staged.fileUri, large);
    const send = vi.fn();
    const range = { start: 1, end: 42 };
    await expect(uploadVideoChunk(staged, range, AbortSignal.abort(), send)).rejects.toThrow();
    await expect(uploadVideoChunk({ ...staged, fileUri: uri }, range, new AbortController().signal, send)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(temporary()).toEqual([]);
  });
});
