import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES as ordinary,
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES as direct,
} from "@t3tools/contracts/chatAttachment";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { fileContextReference } from "../../lib/composerContextRecords";
import { uploadAccepted, uploadProgress, videoUploadLimit } from "../../lib/rubatoVideoUpload";
import { fileAttachmentCapabilityBlockReason } from "./composerAttachmentFiles";
import { localVideoSnapshot, trustedVideoTarget } from "./rubatoLocalVideo";

function draft(file = new File(["movie"], "a movie.mov", { type: "video/quicktime" })) {
  const video = {
    id: "abc", type: "file" as const, file, name: file.name, mimeType: file.type, sizeBytes: file.size,
  };
  const text = `Read ${formatInlineContextReference(fileContextReference(video))} carefully`;
  return {
    messageText: text, draftText: text, files: [video], images: [], attachments: [video],
    replyTo: null, terminalContexts: [], previewAnnotations: [], reviewComments: [],
    threadContexts: [], environmentContexts: [],
  };
}

describe("video destinations", () => {
  const bridge = {
    getPathForFile: vi.fn(() => "C:\\Media\\a movie.mov"),
    toLocalBackendPath: vi.fn(async () => "/mnt/c/Media/a movie.mov"),
  };

  it("never treats a saved loopback or configured web primary as a shared disk", () => {
    const unmanaged = { getLocalEnvironmentBootstraps: () => [] };
    const loopback = vi.fn((trust: boolean) => trust ? "local" as const : "remote" as const);
    expect(trustedVideoTarget(loopback, () => true, false, unmanaged)).toBe("remote");
    expect(loopback).toHaveBeenCalledWith(false);
    expect(trustedVideoTarget(() => "local", () => true, false, unmanaged)).toBe("remote");
    expect(trustedVideoTarget(() => "local", () => false, true, unmanaged)).toBe("remote");
    expect(trustedVideoTarget(() => "local", () => true, true, unmanaged)).toBe("local");
  });

  it("keeps path details out of the draft and sends the same File when retargeted", async () => {
    const input = draft();
    const local = await localVideoSnapshot(input, { wslBackendId: "wsl:Ubuntu" }, bridge);
    expect(bridge.toLocalBackendPath).toHaveBeenCalledWith("wsl:Ubuntu", "C:\\Media\\a movie.mov");
    expect(local.messageText).toContain('"/mnt/c/Media/a movie.mov"');
    expect(local.messageText).not.toContain("t3-context");
    expect(local.attachments).toEqual([]);
    expect(local.draftText).toBe(input.draftText);
    expect(local.files).toEqual(input.files);
    bridge.getPathForFile.mockClear();
    expect(await localVideoSnapshot(input, "remote", bridge)).toBe(input);
    expect(bridge.getPathForFile).not.toHaveBeenCalled();
    expect(input.messageText).not.toContain("Media");
  });

  it("keeps each local movie at the point its chip was mentioned, even in reverse order", async () => {
    const input = draft();
    const a = input.files[0]!;
    const b = { ...a, id: "def", name: "second.mov", file: new File(["next"], "second.mov", { type: a.mimeType }) };
    const ref = (item: typeof a) => formatInlineContextReference(fileContextReference(item));
    const bridge = { getPathForFile: (file: File) => `/movies/${file.name}`, toLocalBackendPath: vi.fn() };
    const files = [a, b];
    const send = (text: string) => localVideoSnapshot({ ...input, messageText: text, files, attachments: files }, "local", bridge);
    const ab = await send(`Use ${ref(a)}; ignore ${ref(b)}.`);
    const ba = await send(`Use ${ref(b)}; ignore ${ref(a)}.`);
    expect(ab.messageText).not.toBe(ba.messageText);
    expect(ab.messageText).toMatch(/^Use .*a movie\.mov.*; ignore .*second\.mov.*\.$/);
    expect(ba.messageText).toMatch(/^Use .*second\.mov.*; ignore .*a movie\.mov.*\.$/);
    expect(ba.attachments).toEqual([]);
    expect(ba.files).toEqual(files);
    const withUnmentioned = await send(`Show ${ref(b)}.`);
    expect(withUnmentioned.messageText).toMatch(/^Show .*second\.mov.*\.\n.*a movie\.mov/);
    const mixed = await localVideoSnapshot({ ...input, files, attachments: files, messageText: `Compare ${ref(b)} to ${ref(a)}.` }, "local", {
      ...bridge, getPathForFile: (file) => file === b.file ? "" : `/movies/${file.name}`,
    });
    expect(mixed.messageText).toContain(`Compare ${ref(b)} to [Attached video`);
    expect(mixed.attachments).toEqual([b]);
  });

  it("falls back to uploading for missing paths, read errors and WSL conversion failures", async () => {
    const input = draft();
    for (const getPathForFile of [() => "", () => "relative.mov", () => { throw new Error(); }]) {
      expect(await localVideoSnapshot(input, "local", { ...bridge, getPathForFile })).toBe(input);
    }
    expect(await localVideoSnapshot(input, { wslBackendId: "primary" }, {
      ...bridge, toLocalBackendPath: async () => null,
    })).toBe(input);
    const unreadable = draft(new File([], "gone.mp4"));
    expect(await localVideoSnapshot(unreadable, "local", bridge)).toBe(unreadable);
  });

  it("respects legacy peers, the direct ceiling, and ordinary file limits at dispatch", () => {
    const reason = (name: string, sizeBytes: number, chunkedVideoMaxBytes?: number) =>
      fileAttachmentCapabilityBlockReason({
        files: [{ name, sizeBytes }],
        attachmentUploadsCapabilityKnown: true,
        supportsAttachmentUploads: true,
        maxFileAttachmentBytes: ordinary,
        chunkedVideoMaxBytes,
        environmentId: EnvironmentId.make("relay"),
        indirectRoute: null,
      });
    expect(reason("clip.mp4", ordinary + 1)).toContain("clip.mp4");
    expect(reason("clip.mp4", direct, direct)).toBeNull();
    expect(reason("clip.mp4", direct + 1, direct * 2)).toContain("clip.mp4");
    expect(reason("report.zip", ordinary + 1, direct)).toContain("report.zip");
    expect(videoUploadLimit({ name: "clip.mp4" }, null, direct)).toBeNull();
  });

  it("maps progress to the full movie and requires a chunk acknowledgement", () => {
    const range = { start: 100, end: 150 };
    expect(uploadProgress(200, 0.5, range)).toBe(0.625);
    expect(uploadAccepted(200)).toBe(true);
    expect(uploadAccepted(200, range)).toBe(false);
    expect(uploadAccepted(204, range)).toBe(true);
  });
});
