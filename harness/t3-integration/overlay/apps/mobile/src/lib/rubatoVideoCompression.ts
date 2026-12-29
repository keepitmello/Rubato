import { getLocale } from "gt-react-native";
import type { createComposerFileAttachment } from "./composerImages";
import { uuidv4 } from "./uuid";

type VideoInput = Parameters<typeof createComposerFileAttachment>[0];
type VideoCompressor = { compress(sourceUri: string, destinationUri: string): Promise<void> };

// Only the explicit compressed-video action enters the encoder. Never silently send
// the full-size original after someone asked to save data.
export async function prepareVideoAttachment(
  compact: boolean,
  persist: typeof createComposerFileAttachment,
  input: VideoInput,
) {
  if (!compact) return persist(input);
  const { File, Paths } = await import("expo-file-system");
  const output = new File(Paths.cache, `rubato-video-${uuidv4()}.mp4`);
  const ko = getLocale().startsWith("ko");
  try {
    const { requireNativeModule } = await import("expo");
    const compressor = requireNativeModule<VideoCompressor>("RubatoVideo");
    try {
      await compressor.compress(input.uri, output.uri);
    } catch {
      throw new Error(ko ? "이 동영상을 압축할 수 없습니다." : "This video cannot be compressed.");
    }
    const sizeBytes = output.size;
    const originalBytes = new File(input.uri).size || input.sizeBytes;
    if (!sizeBytes || (originalBytes && sizeBytes >= originalBytes)) {
      throw new Error(ko
        ? "파일 크기가 줄지 않습니다. 사진 보관함에서 원본을 선택하세요."
        : "Compression did not reduce the size. Choose the original from Photo Library.");
    }
    return await persist({
      uri: output.uri,
      name: `${input.name.replace(/\.[^.]+$/, "").slice(0, 240)}-small.mp4`,
      mimeType: "video/mp4",
      sizeBytes,
      maxBytes: input.maxBytes,
    });
  } finally {
    if (output.exists) output.delete();
  }
}
