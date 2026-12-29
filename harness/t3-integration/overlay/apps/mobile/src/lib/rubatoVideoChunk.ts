import type { DraftComposerAttachment } from "./composerImages";
import { resolveOwnedComposerAttachmentFileUri } from "./composerAttachmentFiles";
import { uuidv4 } from "./uuid";

type Range = { readonly start: number; readonly end: number };

// Expo uploads stream from a file, but cannot POST a range of one. Stage only the
// requested range, retaining the existing upload's abort, progress and network handling.
export async function uploadVideoChunk(
  attachment: DraftComposerAttachment,
  { start, end }: Range,
  signal: AbortSignal,
  send: (chunk: DraftComposerAttachment, progress: (fraction: number) => void) => Promise<void>,
  onProgress?: (fraction: number) => void,
) {
  if (attachment.type !== "file" || start < 0 || start >= end || end > attachment.sizeBytes) {
    throw new Error("Invalid video upload range.");
  }
  const { File, FileMode, Paths } = await import("expo-file-system");
  const uri = resolveOwnedComposerAttachmentFileUri(attachment.fileUri, Paths.document.uri);
  if (!uri) throw new Error("The video is no longer available. Attach it again.");
  const source = new File(uri);
  if (source.size !== attachment.sizeBytes) throw new Error("The video changed. Attach it again.");
  const part = new File(Paths.cache, `rubato-video-${uuidv4()}.part`);
  const length = end - start;
  const progress = (fraction: number) => onProgress?.((start + length * fraction) / attachment.sizeBytes);
  try {
    part.create();
    const reader = source.open(FileMode.ReadOnly);
    try {
      reader.offset = start;
      const writer = part.open(FileMode.WriteOnly);
      try {
        let remaining = length;
        while (remaining > 0) {
          if (signal.aborted) throw new Error("Upload cancelled.");
          const bytes = await reader.readBytes(Math.min(remaining, 512 * 1024));
          if (bytes.length === 0) throw new Error("The video ended unexpectedly.");
          await writer.writeBytes(bytes);
          remaining -= bytes.length;
        }
      } finally {
        writer.close();
      }
    } finally {
      reader.close();
    }
    if (signal.aborted) throw new Error("Upload cancelled.");
    if (part.size !== length) throw new Error("Could not prepare the video for upload.");
    progress(0);
    await send({ ...attachment, fileUri: part.uri, sizeBytes: length }, progress);
    progress(1);
  } finally {
    if (part.exists) part.delete();
  }
}
