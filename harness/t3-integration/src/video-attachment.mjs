import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { findFfmpegPair } from '../../pi-runtime/features/media-tools/src/read-media/ffmpeg.mjs';

const run = promisify(execFile);

// Probe only the uploaded container. Never follow playlists, install tools or
// invoke the reader on the model's behalf. V:0 excludes embedded cover artwork.
async function videoMetadata(path) {
  const { stdout } = await run(findFfmpegPair()?.ffprobe ?? 'ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file',
    '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,mpegvideo,m4v,flv,asf,ogg',
    '-probesize', '2M', '-analyzeduration', '2000000', '-select_streams', 'V:0',
    '-show_entries', 'format=duration:stream=width,height,duration:stream_side_data=rotation',
    '-of', 'json', path,
  ], { windowsHide: true, timeout: 4000, maxBuffer: 64 * 1024 });
  const { streams, format } = JSON.parse(stdout);
  const video = streams?.[0];
  const durationSeconds = Number(format?.duration ?? video?.duration);
  const rotated = video?.side_data_list?.some(item => Math.abs(item.rotation) % 180 === 90);
  return {
    ...(Number.isFinite(durationSeconds) && durationSeconds > 0 ? { durationSeconds } : {}),
    ...(video?.width && video.height
      ? rotated ? { width: video.height, height: video.width } : { width: video.width, height: video.height }
      : {}),
  };
}

/** `path` comes from the provider host, never from client text or the display name. */
export async function describeVideoAttachment(attachment, path) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return `[Attached video ${JSON.stringify(attachment.name)} is unavailable.]`;
  const metadata = await videoMetadata(path).catch(() => ({}));
  return `[Attached video (metadata only): ${JSON.stringify({
    name: attachment.name, path, sizeBytes: info.size, ...metadata,
  })}]`;
}
