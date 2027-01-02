import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { ensureFfmpeg, ffmpegInstallHint, resetFfmpegCache, resolveFfmpegCommand } from "./ffmpeg.mjs";
import { frameSize, mediaBudget, mediaPlan } from "./plan.mjs";

/**
 * `read` on a video or audio file, for models that take media natively.
 *
 * Codex receives timed frames and/or sound. Gemini's fallback inline video
 * path uses a 1 fps MP4 unless the model selects a frame or audio view.
 *
 * The clip rides in an `image` content block with a video/audio MIME type. That is the shape
 * every layer already carries (session record, request byte admission, the Gemini encoder); the
 * media-tools image limits skip non-image MIME types, and the Gemini encoder sends these as
 * sibling parts because function responses take only images, PDF and text.
 */

const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".mpeg", ".mpg", ".wmv", ".flv", ".3gp"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".weba"]);
const PDF_EXTENSIONS = new Set([".pdf"]);
const PASSTHROUGH_AUDIO_MIMES = new Map([
	[".mp3", "audio/mp3"],
	[".ogg", "audio/ogg"],
	[".oga", "audio/ogg"],
]);

/** APIs whose transport carries inline video and audio to Gemini (pi-ai google-shared and Rubato AGY ACP). */
export const GEMINI_MEDIA_APIS = new Set([
	"google-generative-ai",
	"google-vertex",
	"google-gemini-cli",
	"rubato-ordinary-acp",
	"rubato-companion-acp",
]);

/** APIs whose transport carries inline audio via `input_audio` (`audio_url`) to OpenAI models. */
export const OPENAI_AUDIO_APIS = new Set([
	"openai-codex-responses",
	"openai-responses",
]);

const OPENAI_AUDIO_MODEL_RE = /^gpt-(?:6\.(?:[3-9]|\d{2,})|[7-9]\d*(?:\.\d+)?)-astra\b/i;

export const MEDIA_FPS = 1;
/** Short side of re-encoded video frames, in pixels. */
export const MEDIA_SHORT_SIDE = 1080;
export const ASTRA_VIDEO_DEFAULT_WINDOW = 16;
const WAV_MIME_TYPE = "audio/wav";
const WAV_HEADER_RESERVE = 4096;
export const VIDEO_CRF = 26;
export const AUDIO_BITRATE = "192k";
export const VIDEO_AUDIO_BITRATE = "32k";
/**
 * Encoded clip cap. Base64 adds a third, so a clip leaves room for history and tools
 * below request-budget.mjs's warning/stop lines. Request admission never trims old clips.
 */
export const MEDIA_BYTE_LIMIT = 12 * 1024 * 1024;
/**
 * Safe raw byte ceiling for one native AGY read_file video read.
 * AGY inlines the entire raw file bytes (~4/3x base64) per request regardless of VideoOptions
 * and silently omits media when MaxRequestInlineWireBytes is exceeded.
 */
export const NATIVE_VIDEO_INLINE_BYTE_LIMIT = 30 * 1024 * 1024;
/** Target raw byte size when cutting lossless MP4/WebM segments for native read_file. */
export const NATIVE_VIDEO_CLIP_TARGET_BYTES = 20 * 1024 * 1024;

export const VIDEO_MIME_TYPE = "video/mp4";
export const AUDIO_MIME_TYPE = "audio/mp3";
export const PDF_MIME_TYPE = "application/pdf";

/**
 * Vertex rejects a request with more video parts than this: "Unable to submit request because
 * it has 13 video files but the model only supports up to 10" (400 INVALID_ARGUMENT, 2026-10-22).
 */
export const MAX_REQUEST_VIDEOS = 10;

export const VIDEO_OMITTED_TEXT =
	`[Video omitted: a request carries at most ${MAX_REQUEST_VIDEOS} videos, so older ones were dropped. Read the file again to see it.]`;

function isVideoBlock(block) {
	return block?.type === "image" && typeof block.data === "string" && /^video\//i.test(String(block.mimeType));
}

/**
 * Keeps the request at or under `max` video parts. Walking the history in order, the video that
 * would be one too many drops every video before it, so only the newest stays.
 *
 * Dropping changes the prompt prefix and misses the cache from the first dropped video on; that
 * miss is the only one until `max` more videos arrive. Per video read, the cost of carrying the
 * kept videos on every turn and of the miss both grow with how many are kept, so keeping one
 * is the cheapest; a dropped clip costs one re-read when the model needs it again.
 *
 * The decisions are a function of the transcript alone and the transcript only grows, so every
 * later request and a restarted session drop the same videos and keep the same prefix.
 */
export function limitRequestVideos(messages, max = MAX_REQUEST_VIDEOS) {
	if (!Array.isArray(messages)) return messages;
	const dropped = new Set();
	let kept = [];
	messages.forEach((message, messageIndex) => {
		if (!Array.isArray(message?.content)) return;
		message.content.forEach((block, blockIndex) => {
			if (!isVideoBlock(block)) return;
			if (kept.length >= max) {
				for (const key of kept) dropped.add(key);
				kept = [];
			}
			kept.push(`${messageIndex}:${blockIndex}`);
		});
	});
	if (dropped.size === 0) return messages;
	return messages.map((message, messageIndex) => {
		if (!Array.isArray(message?.content)) return message;
		if (!message.content.some((_, blockIndex) => dropped.has(`${messageIndex}:${blockIndex}`))) return message;
		const content = message.content.map((block, blockIndex) =>
			dropped.has(`${messageIndex}:${blockIndex}`) ? text(VIDEO_OMITTED_TEXT) : block);
		return { ...message, content };
	});
}

export function installVideoLimit(pi) {
	pi.on("context", (event) => {
		const messages = limitRequestVideos(event.messages);
		if (messages !== event.messages) return { messages };
	});
}

export function mediaKind(path) {
	const extension = extname(String(path)).toLowerCase();
	if (VIDEO_EXTENSIONS.has(extension)) return "video";
	if (AUDIO_EXTENSIONS.has(extension)) return "audio";
	if (PDF_EXTENSIONS.has(extension)) return "pdf";
	return undefined;
}

// The current ACP checkpoint also governs tool.read inside a cell. Do not
// transcode a native reader's media through the legacy text batch path.
export function usesNativeFileRead(ctx) {
	if (ctx?.sessionManager?.[Symbol.for("rubato.agy.nativeRead")] === true) return true;
	const api = String(ctx?.model?.api ?? "");
	if (api !== "rubato-ordinary-acp" && api !== "rubato-companion-acp" && !api.startsWith("rubato-scheduled-acp-")) {
		return false;
	}
	const checkpoint = ctx.sessionManager?.getBranch?.().findLast(entry =>
		entry.type === "custom" && entry.customType === "rubato.companion-agy-session");
	return checkpoint?.data?.nativeRead === true;
}

export function watchesMedia(model) {
	if (!model || !/gemini/i.test(String(model.id))) return false;
	const api = String(model.api ?? "");
	return GEMINI_MEDIA_APIS.has(api) || api.startsWith("rubato-scheduled-acp-");
}

export function hearsAudio(model) {
	if (watchesMedia(model)) return true;
	if (!model || !OPENAI_AUDIO_APIS.has(String(model.api ?? ""))) return false;
	if (Array.isArray(model.input) && model.input.includes("audio")) return true;
	return OPENAI_AUDIO_MODEL_RE.test(String(model.id ?? ""));
}

export function watchesVideoViaFrames(model) {
	if (watchesMedia(model) || !hearsAudio(model)) return false;
	return !Array.isArray(model?.input) || model.input.includes("image");
}

export function supportsMediaKind(model, kind) {
	if (kind === "audio") return hearsAudio(model);
	if (kind === "video") return watchesMedia(model) || watchesVideoViaFrames(model);
	if (kind === "pdf") return watchesMedia(model);
	return false;
}

/** Parse ffprobe r_frame_rate / avg_frame_rate strings such as "60/1" or "60000/1001". */
export function parseFrameRate(rate) {
	if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) return rate;
	if (typeof rate !== "string") return undefined;
	const parts = rate.trim().split("/");
	if (parts.length === 2) {
		const num = Number.parseFloat(parts[0]);
		const den = Number.parseFloat(parts[1]);
		if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) return num / den;
	}
	const single = Number.parseFloat(rate);
	return Number.isFinite(single) && single > 0 ? single : undefined;
}

/** Adaptive sampling rate for frame+audio video reads when the model does not specify `fps`. */
export function frameVideoFps(sliceSeconds, sourceFps) {
	const cap = (target) => (sourceFps && sourceFps > 0 ? Math.min(target, sourceFps) : target);
	if (sliceSeconds <= 1) return Number(cap(60).toFixed(3));
	if (sliceSeconds <= 2) return Number(cap(15).toFixed(3));
	if (sliceSeconds <= 4) return Number(cap(6).toFixed(3));
	if (sliceSeconds <= 10) return Number(cap(2).toFixed(3));
	return Number(cap(1).toFixed(3));
}

// Keep the frame visible at each sample time. Rounding input PTS up places the next
// picture on the first grid point at or after its appearance, never half a slot early.
// On seek the decoder needs the picture immediately *before* a fractional cut too.
async function encodeFrames({ input, directory, start, duration, fps, nativeFps, audioRate, exec, signal, size, png, plan }) {
	const output = join(directory, "frames.bin");
	const index = join(directory, "frames.txt");
	const filters = [];
	if (!nativeFps) filters.push(`fps=${fps}:start_time=0:round=up`, "settb=AVTB");
	if (size) filters.push(`scale=${size.width}:${size.height}`);
	// One extra packet supplies the exact continuation PTS, even at variable fps.
	await exec("ffmpeg", [
		"-hide_banner", "-loglevel", "error", "-nostdin", "-y",
		...(!nativeFps && start > 0 ? ["-noaccurate_seek"] : []),
		"-ss", String(start), "-i", input, "-t", String(duration), "-map", "0:v:0",
		...(filters.length ? ["-vf", filters.join(",")] : []), "-fps_mode", "passthrough", "-enc_time_base", "1:1000000",
		...(Number.isFinite(plan.frameLimit) ? ["-frames:v", String(plan.frameLimit + 1)] : []),
		...(png ? ["-c:v", "png", "-pred", "mixed"] : ["-c:v", "mjpeg", "-q:v", "4"]),
		"-stats_mux_pre", index, "-stats_mux_pre_fmt", "{pts} {size}",
		"-f", "image2pipe", "-fs", String(plan.bytes + 1), output,
	], signal);
	const bytes = await readFile(output, { signal });
	const packets = (await readFile(index, "utf8")).trim().split("\n").filter(Boolean).map((line) => {
		const [pts, size] = line.split(" ").map(Number);
		return { time: pts / 1_000_000, size };
	});
	const frames = [];
	let pos = 0;
	for (const [i, { time, size }] of packets.entries()) {
		const nextTime = packets[i + 1]?.time ?? duration;
		const audioSize = audioRate ? Math.ceil(nextTime * audioRate) + WAV_HEADER_RESERVE : 0;
		if (i >= plan.frameLimit || pos + size + audioSize > plan.bytes) break;
		frames.push({ time, bytes: bytes.subarray(pos, pos + size) });
		pos += size;
	}
	return { frames, duration: packets[frames.length]?.time ?? duration };
}

export function isTimedMediaMimeType(mimeType) {
	return typeof mimeType === "string" && /^(video|audio)\//i.test(mimeType);
}

export function isNonImageMediaMimeType(mimeType) {
	return typeof mimeType === "string" && (/^(video|audio)\//i.test(mimeType) || /^application\/pdf$/i.test(mimeType));
}

/** ffmpeg arguments that cut [start, start+duration) and re-encode it for model consumption. */
export function encodeArgs({ input, output, kind, start, duration, wavCodec }) {
	const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
	if (kind === "audio") {
		// Place -ss after -i for audio so fractional-second slices seek sample-accurately,
		// and preserve original channel layout (stereo stays stereo) at higher bitrate.
		args.push("-i", input);
		if (start > 0) args.push("-ss", String(start));
		args.push("-t", String(duration), "-vn");
		if (wavCodec) args.push("-map", "0:a:0", "-map_metadata", "-1", "-c:a", wavCodec);
		else args.push("-map", "0:a:0", "-c:a", "libmp3lame", "-b:a", AUDIO_BITRATE);
	} else {
		if (start > 0) args.push("-ss", String(start));
		args.push("-i", input, "-t", String(duration));
		const side = MEDIA_SHORT_SIDE;
		args.push(
			"-map", "0:v:0", "-map", "0:a:0?",
			"-vf", `fps=${MEDIA_FPS},scale='if(lt(iw,ih),min(${side},iw),-2)':'if(lt(iw,ih),-2,min(${side},ih))'`,
			"-c:v", "libx264", "-preset", "veryfast", "-crf", String(VIDEO_CRF), "-pix_fmt", "yuv420p",
			"-ac", "1", "-c:a", "aac", "-b:a", VIDEO_AUDIO_BITRATE,
			"-movflags", "+faststart",
		);
	}
	args.push(output);
	return args;
}

/** ffmpeg arguments that cut [start, start+duration) without re-encoding for native read_file. */
export function losslessVideoArgs({ input, output, start, duration, webm = false }) {
	const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
	if (start > 0) args.push("-ss", String(start));
	args.push(
		"-i", input,
		"-t", String(duration),
		"-map", "0:v:0",
		"-map", "0:a:0?",
		"-c", "copy",
		"-avoid_negative_ts", "make_zero",
	);
	if (!webm) args.push("-movflags", "+faststart");
	args.push(output);
	return args;
}

function execCommand(command, args, signal) {
	return new Promise((resolve, reject) => {
		execFile(command, args, { signal, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
			if (error) {
				error.stderr = String(stderr ?? "");
				reject(error);
				return;
			}
			resolve(String(stdout ?? ""));
		});
	});
}

async function run(command, args, signal) {
	if (command !== "ffmpeg" && command !== "ffprobe") {
		return execCommand(command, args, signal);
	}
	const bin = await resolveFfmpegCommand(command, { signal });
	try {
		return await execCommand(bin, args, signal);
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
		resetFfmpegCache();
		const ensured = await ensureFfmpeg({ signal });
		if (!ensured.ok) {
			error.autoInstallReason = ensured.reason;
			error.installHint = ensured.hint;
			throw error;
		}
		return execCommand(ensured[command], args, signal);
	}
}

function missingFfmpegResult(kind, { native, error } = {}) {
	const reason = error?.autoInstallReason ? ` (${error.autoInstallReason})` : "";
	if (native) {
		return {
			content: [text(
				`Optional media metadata/audio extraction needs ffmpeg and ffprobe, which could not be installed automatically${reason}. ` +
				`Open the original media directly with native read_file instead — it natively reads video (frames and audio) and audio files without ffmpeg.`,
			)],
		};
	}
	const hint = error?.installHint || ffmpegInstallHint();
	return {
		content: [text(`Reading ${kind} needs ffmpeg and ffprobe on PATH${reason} (${hint}).`)],
	};
}

export function formatTime(seconds, { precise = false } = {}) {
	if (precise) {
		const totalMs = Math.max(0, Math.round(seconds * 1000));
		const ms = String(totalMs % 1000).padStart(3, "0");
		const whole = Math.floor(totalMs / 1000);
		const h = Math.floor(whole / 3600);
		const m = Math.floor((whole % 3600) / 60);
		const s = String(whole % 60).padStart(2, "0");
		return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}.${ms}` : `${m}:${s}.${ms}`;
	}
	const whole = Math.max(0, Math.round(seconds));
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = String(whole % 60).padStart(2, "0");
	return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

function formatMegabytes(bytes) {
	return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

function text(value) {
	return { type: "text", text: value };
}

/**
 * Returns undefined for files that are not video or audio, so `read` goes on as before.
 * Otherwise returns `{ content }` for the tool result. `offset` and `limit` are seconds.
 */
export async function readMediaFile(path, model, { offset, limit, fps: requestedFps, resolution, layers, audioFormat,
	estimateOnly, prepareVideo, ctx, signal, exec = run, budget } = {}) {
	const sourceKind = mediaKind(path);
	if (estimateOnly && sourceKind !== "audio" && sourceKind !== "video") throw new Error("Estimates require a video or audio file.");
	if (prepareVideo && sourceKind !== "video") throw new Error("prepareVideo requires a video file.");
	const kind = sourceKind === "video" && layers === "audio" ? "audio" : sourceKind;
	if (!kind) return undefined;
	const name = basename(path);
	if (!supportsMediaKind(model, kind)) {
		const who = model?.id ? `${model.provider ?? ""}${model.provider ? "/" : ""}${model.id}` : "The current model";
		if (kind === "audio") {
			return { content: [text(`${name} is audio. ${who} cannot take audio input; Gemini models (Google AI Studio, Vertex AI, Antigravity) and OpenAI Codex Astra 6.3+ can.`)] };
		}
		if (kind === "video" && hearsAudio(model)) {
			return { content: [text(`${name} is video. ${who} does not accept image frames for video; Gemini models on Google AI Studio, Vertex AI or Antigravity can watch video.`)] };
		}
		const label = kind === "pdf" ? "a PDF" : kind;
		const inputLabel = kind === "pdf" ? "PDF" : kind;
		return { content: [text(`${name} is ${label}. ${who} cannot take ${inputLabel} input; Gemini models on Google AI Studio, Vertex AI or Antigravity can.`)] };
	}

	if (kind === "pdf") {
		const bytes = await readFile(path, { signal });
		if (bytes.byteLength > MEDIA_BYTE_LIMIT) {
			return {
				content: [text(`${name} is ${formatMegabytes(bytes.byteLength)}, over the ${formatMegabytes(MEDIA_BYTE_LIMIT)} limit for one read.`)],
			};
		}
		return {
			content: [
				text(`Read PDF file [${PDF_MIME_TYPE}] ${name} (${formatMegabytes(bytes.byteLength)}).`),
				{ type: "image", data: bytes.toString("base64"), mimeType: PDF_MIME_TYPE },
			],
		};
	}

	const native = usesNativeFileRead(ctx);
	const clipSet = native && !estimateOnly ? ctx.sessionManager?.[Symbol.for("rubato.agy.audioClips")] : undefined;
	const audioClips = Boolean(clipSet && layers === "audio" && audioFormat);
	const videoClips = Boolean(clipSet && prepareVideo && sourceKind === "video");
	const clips = audioClips || videoClips ? clipSet : undefined;
	if (native && !estimateOnly && !clips) throw new Error("Open the original media with read_file outside the cell: " + path);
	if (resolution && !["low", "standard", "high", "source"].includes(resolution)) throw new Error("Unknown resolution.");
	if (layers && !["audio", "frames", "both"].includes(layers)) throw new Error("Unknown layers.");
	if (audioFormat && !["wav", "mp3"].includes(audioFormat)) throw new Error("Unknown audioFormat.");
	if (sourceKind === "audio" && layers === "frames") throw new Error("An audio file has no video frames.");
	budget ??= mediaBudget(ctx);
	const isWholeFile = (offset == null || offset === 0) && limit == null;
	const extension = extname(String(path)).toLowerCase();
	const codexVideo = kind === "video" && watchesVideoViaFrames(model);
	const wantWav = audioFormat === "wav" || (!audioFormat && extension === ".wav" && OPENAI_AUDIO_APIS.has(model.api));
	const passthroughMime = wantWav ? (extension === ".wav" ? WAV_MIME_TYPE : undefined) :
		(!audioFormat || extension === ".mp3" ? PASSTHROUGH_AUDIO_MIMES.get(extension) : undefined);
	const explicitFps = Number.isFinite(Number(requestedFps)) && Number(requestedFps) > 0 ? Number(requestedFps) : undefined;
	const useFrameVideo = !native && kind === "video" && Boolean(codexVideo || explicitFps || layers || audioFormat || resolution);
	let duration;
	let video, audio;
	try {
		const probed = JSON.parse(await exec("ffprobe", ["-v", "error", "-show_entries",
			"format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,channels,sample_rate,bits_per_sample:stream_side_data=rotation",
			"-of", "json", path], signal));
		duration = Number(probed.format?.duration);
		audio = probed.streams?.find(s => s.codec_type === "audio");
		video = probed.streams?.find(s => s.codec_type === "video");
		if (video?.side_data_list?.some(s => Math.abs(s.rotation) % 180 === 90)) {
			[video.width, video.height] = [video.height, video.width];
		}
	} catch (error) {
		if (!isWholeFile || !passthroughMime || estimateOnly) {
			if (error?.code === "ENOENT") return missingFfmpegResult(kind, { native, error });
			throw new Error(`ffprobe could not read ${name}: ${String(error?.stderr || error?.message).trim()}`);
		}
	}
	const sourceFps = parseFrameRate(video?.avg_frame_rate) ?? parseFrameRate(video?.r_frame_rate);
	const hasAudio = Boolean(audio && layers !== "frames");
	if (kind === "audio" && !audio && duration) return { content: [text(`${name} has no audio track.`)] };
	const pcm = /^pcm_(?:[sf]\d+le|u8)$/.test(audio?.codec_name);
	const wavCodec = hasAudio && wantWav ? (pcm ? audio.codec_name : "pcm_s16le") : undefined;
	const audioRate = !hasAudio ? 0 : wavCodec
		? Number(audio.sample_rate) * audio.channels * (pcm ? audio.bits_per_sample / 8 : 2)
		: Number.parseInt(AUDIO_BITRATE) * 1000 / 8;
	const start = Math.max(0, Number(offset) || 0);
	const precise = wantWav || (kind === "audio" && !isWholeFile) || useFrameVideo || start % 1 !== 0 || (limit != null && limit % 1 !== 0);
	if (start >= duration) throw new Error(`Offset ${start}s is beyond the end of ${name} (${formatTime(duration, { precise })})`);
	const fileBytes = (await stat(path).catch(() => null))?.size;
	const oversizedNativeVideo = Boolean(native && sourceKind === "video" && Number.isFinite(fileBytes) && fileBytes > NATIVE_VIDEO_INLINE_BYTE_LIMIT);
	const safeNativeVideoSeconds = oversizedNativeVideo && Number.isFinite(duration) && duration > 0
		? Math.max(5, Math.floor((duration * NATIVE_VIDEO_CLIP_TARGET_BYTES) / fileBytes))
		: undefined;
	const defaultLength = useFrameVideo ? ASTRA_VIDEO_DEFAULT_WINDOW :
		videoClips ? (safeNativeVideoSeconds ?? Math.min(duration ?? 60, 60)) :
		native ? (sourceKind === "video" ? (safeNativeVideoSeconds ?? 30) : 300) : Infinity;
	const length = Math.min((duration ?? 0) - start, limit ?? defaultLength);
	const fps = kind === "audio" ? 0 : explicitFps ?? (useFrameVideo ? frameVideoFps(length, sourceFps) : MEDIA_FPS);
	const nativeFps = Boolean(sourceFps && fps >= sourceFps - 0.0005);
	const effectiveFps = nativeFps ? Number(sourceFps.toFixed(6)) : fps;
	const quality = resolution ?? (native ? "low" : useFrameVideo ? "standard" : "high");
	const size = frameSize(video, quality);
	const plan = mediaPlan({ gemini: watchesMedia(model), native, resolution: quality, size, fps: effectiveFps,
		seconds: length, sound: hasAudio, budget, byteLimit: MEDIA_BYTE_LIMIT });
	if (!native && !estimateOnly && isWholeFile && passthroughMime && length <= plan.audioSeconds && (await stat(path)).size <= plan.bytes) {
		const rawBytes = await readFile(path, { signal });
		if (rawBytes.byteLength <= plan.bytes) {
			const range = duration ? `: 0:00.000–${formatTime(duration, { precise: true })} of ${formatTime(duration, { precise: true })}` : "";
			return { content: [
				text(`Read audio file [${passthroughMime}] ${name}${range}, original audio passthrough (${formatMegabytes(rawBytes.byteLength)}).${duration ? "\n" + plan.describe() : ""}`),
				{ type: "image", data: rawBytes.toString("base64"), mimeType: passthroughMime },
			] };
		}
	}
	if (!Number.isFinite(duration) || duration <= 0) throw new Error(`ffprobe found no duration in ${name}`);
	if (!(length > 0)) throw new Error("Media limit must be positive.");
	if (estimateOnly) {
		const source = video ? `${video.width}x${video.height} at ${sourceFps ?? "unknown"} fps` : "";
		const sound = audio ? `${audio.codec_name}, ${audio.channels}ch ${audio.sample_rate}Hz` : "no audio";
		const lines = [`${name}: ${duration}s ${source} ${sound}. Requested ${start}–${start + length}s.`, plan.describe()];
		if (native && sourceKind === "video") {
			if (oversizedNativeVideo) {
				const suggestedLimit = Math.min(length, safeNativeVideoSeconds ?? length);
				lines.push(
					`${name} is ${formatMegabytes(fileBytes)} (over the ~${formatMegabytes(NATIVE_VIDEO_INLINE_BYTE_LIMIT)} native inline limit; read_file sends the full file bytes regardless of VideoOptions, so larger files can be silently omitted).`,
					`Cut a lossless segment (~${formatMegabytes(NATIVE_VIDEO_CLIP_TARGET_BYTES)}) and open it natively with read_file: media_plan ${JSON.stringify({
						path,
						offset: start,
						limit: suggestedLimit,
						...(explicitFps ? { fps: effectiveFps } : {}),
						...(resolution ? { resolution } : {}),
						...(layers ? { layers } : {}),
						prepareVideo: true,
					})}`,
				);
			} else {
				const VideoOptions = { StartTime: Math.round(start * 1000), EndTime: Math.round((start + length) * 1000),
					...(fps ? { FPS: effectiveFps, MediaResolution: quality } : {}),
					ContentLayers: [...(fps ? ["frames"] : []), ...(hasAudio ? ["audio"] : [])] };
				lines.push(`read_file ${JSON.stringify({ Path: path, VideoOptions })}`);
			}
		} else if (hasAudio && !native) {
			const audioBytes = isWholeFile && passthroughMime ? (await stat(path)).size : audioRate * length;
			lines.push(`${wavCodec ? "WAV" : "Compressed"} audio ~${formatMegabytes(audioBytes)} before base64${kind === "video" ? "; picture bytes depend on content" : ""}.`);
		}
		return { content: [text(lines.join("\n"))] };
	}
	const noSpace = () => ({ content: [text(`No page fits at the selected quality (${formatMegabytes(plan.bytes)} page space). ${plan.describe()}`)] });
	if (plan.bytes <= WAV_HEADER_RESERVE || (useFrameVideo && plan.frameLimit < 1)) return noSpace();
	const audioWindow = audioRate ? Math.floor((plan.bytes - WAV_HEADER_RESERVE) / audioRate * 1000) / 1000 : Infinity;
	let end = videoClips
		? Math.min(duration, start + length)
		: Math.min(duration, start + length, start + audioWindow, kind === "audio" ? start + plan.audioSeconds : Infinity);
	if (end <= start) return noSpace();

	if (useFrameVideo) {
		const slice = end - start;
		const png = codexVideo || Boolean(resolution);
		const directory = await mkdtemp(join(tmpdir(), "rubato-read-media-"));
		try {
			let frames;
			try {
				const page = await encodeFrames({ input: path, directory, start, duration: slice, fps: effectiveFps, nativeFps,
					audioRate, exec, signal, size: quality === "source" ? undefined : size, png, plan });
				frames = page.frames;
				end = start + page.duration;
			} catch (error) {
				if (error?.code === "ENOENT") return missingFfmpegResult(kind, { native, error });
				throw new Error(`ffmpeg could not extract frames from ${name}: ${String(error?.stderr || error?.message).trim()}`);
			}
			if (frames.length === 0) return noSpace();
			let audioBytes;
			if (hasAudio) {
				const audioOut = join(directory, wavCodec ? "audio.wav" : "audio.mp3");
				try {
					await exec("ffmpeg", encodeArgs({ input: path, output: audioOut, kind: "audio", start, duration: end - start, wavCodec }), signal);
					audioBytes = await readFile(audioOut);
				} catch (error) {
					if (error?.code === "ENOENT") return missingFfmpegResult(kind, { native, error });
					throw new Error(`ffmpeg could not extract audio from ${name}: ${String(error?.stderr || error?.message).trim()}`);
				}
			}
			const totalBytes = frames.reduce((sum, frame) => sum + frame.bytes.byteLength, 0) + (audioBytes?.byteLength ?? 0);
			const range = `${formatTime(start, { precise: true })}–${formatTime(end, { precise: true })} of ${formatTime(duration, { precise: true })}`;
			if (totalBytes > plan.bytes) return noSpace();
			const stampList = frames.map(({ time }, i) => `#${i + 1}=${formatTime(start + time, { precise: true })}`).join(", ");
			const fpsLabel = nativeFps ? `${effectiveFps} fps native` : `${effectiveFps} fps${sourceFps ? ` of ${Number(sourceFps.toFixed(3))} fps source` : ""}`;
			const audioLabel = wavCodec ? "WAV audio (original channels preserved)" :
				`${AUDIO_BITRATE}bps ${audio?.channels === 2 ? "stereo " : ""}audio (MP3)`;
			const audioNote = audioBytes ? `+ ${audioLabel}` : layers === "frames" ? "(frames only)" : "(no audio track)";
			const lines = [
				`Read video file [${audioBytes ? "frames+audio" : "frames"}] ${name}: ${range}, ${frames.length} ${png ? "PNG" : "JPEG"} frames (${fpsLabel}) ${audioNote} (${formatMegabytes(totalBytes)}).`,
				plan.describe(frames.length, end - start),
				`Frames in order: ${stampList}.`,
			];
			if (audioBytes && start > 0) {
				lines.push(`Audio timestamps start at 0:00.000, which is ${formatTime(start, { precise: true })} in the file.`);
			}
			if (end < duration) {
				const nextOffset = Number(end.toFixed(6));
				lines.push(`More follows. Use offset=${nextOffset} fps=${effectiveFps} with the same options to continue.`);
			}
			const content = [
				text(lines.join("\n")),
				...frames.map(({ bytes }) => ({ type: "image", data: bytes.toString("base64"), mimeType: png ? "image/png" : "image/jpeg" })),
			];
			if (audioBytes) {
				content.push({ type: "image", data: audioBytes.toString("base64"), mimeType: wavCodec ? WAV_MIME_TYPE : AUDIO_MIME_TYPE });
			}
			return { content, details: { videoFrames: true } };
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	// Native AGY has no codec selector. Only an explicit soundtrack request
	// creates a local clip. The stock viewer alone sees its media, never MCP.
	const directory = await mkdtemp(join(tmpdir(), "rubato-read-media-"));
	const cleanup = () => rm(directory, { recursive: true, force: true });
	if (clips && clips !== ctx.sessionManager[Symbol.for("rubato.agy.audioClips")]) {
		await cleanup();
		throw new Error("The native media turn has ended.");
	}
	if (clips) clips.add(cleanup);
	try {
		if (videoClips) {
			const isWebm = extension === ".webm";
			let output = join(directory, isWebm ? "clip.webm" : "clip.mp4");
			let lossless = true;
			try {
				await exec("ffmpeg", losslessVideoArgs({ input: path, output, start, duration: end - start, webm: isWebm }), signal);
			} catch (error) {
				if (error?.code === "ENOENT") return missingFfmpegResult(kind, { native, error });
				// Fall back to MP4 transcode if stream copy is rejected by the container/codec pair.
				lossless = false;
				output = join(directory, "clip.mp4");
				try {
					await exec("ffmpeg", encodeArgs({ input: path, output, kind: "video", start, duration: end - start }), signal);
				} catch (fallbackError) {
					if (fallbackError?.code === "ENOENT") return missingFfmpegResult(kind, { native, error: fallbackError });
					throw new Error(`ffmpeg could not prepare video clip from ${name}: ${String(fallbackError?.stderr || fallbackError?.message).trim()}`);
				}
			}
			const clipBytes = (await stat(output)).size;
			const clipDuration = end - start;
			if (clipBytes > NATIVE_VIDEO_INLINE_BYTE_LIMIT) {
				const fits = Math.max(1, Math.floor((clipDuration * NATIVE_VIDEO_CLIP_TARGET_BYTES) / clipBytes));
				return {
					content: [text(`${name} ${start}–${end}s produced a ${formatMegabytes(clipBytes)} clip, over the ~${formatMegabytes(NATIVE_VIDEO_INLINE_BYTE_LIMIT)} native inline limit. Cut a shorter segment: offset=${start} limit=${fits}.`)],
				};
			}
			const next = end < duration ? ` More follows at offset=${Number(end.toFixed(6))}.` : "";
			const VideoOptions = {
				StartTime: 0,
				EndTime: Math.round(clipDuration * 1000),
				...(fps ? { FPS: effectiveFps, MediaResolution: quality } : {}),
				ContentLayers: [...(fps ? ["frames"] : []), ...(hasAudio ? ["audio"] : [])],
			};
			const modeLabel = lossless ? `lossless ${isWebm ? "WebM" : "MP4"}` : "MP4";
			return {
				content: [text(
					`${name} ${start}–${end}s (${formatMegabytes(clipBytes)} ${modeLabel} clip for this turn; clip 0s = original ${formatTime(start, { precise: true })}).${next}\n` +
					`${plan.describe(0, clipDuration)}\n` +
					`read_file ${JSON.stringify({ Path: output, VideoOptions })}`,
				)],
			};
		}
		const output = join(directory, wavCodec ? "clip.wav" : kind === "audio" ? "clip.mp3" : "clip.mp4");
		try {
			await exec("ffmpeg", encodeArgs({ input: path, output, kind, start, duration: end - start, wavCodec }), signal);
		} catch (error) {
			if (error?.code === "ENOENT") return missingFfmpegResult(kind, { native, error });
			throw new Error(`ffmpeg could not re-encode ${name}: ${String(error?.stderr || error?.message).trim()}`);
		}
		if (clips) {
			const next = end < duration ? ` More follows at offset=${Number(end.toFixed(6))}.` : "";
			return { content: [text(`${name} ${start}–${end}s, ${audioFormat.toUpperCase()} for this turn.${next}\n` +
				`${plan.describe(0, end - start)}\nread_file ${JSON.stringify({ Path: output })}`)] };
		}
		const bytes = await readFile(output);
		const range = `${formatTime(start, { precise })}–${formatTime(end, { precise })} of ${formatTime(duration, { precise })}`;
		if (bytes.byteLength > plan.bytes) {
			const fits = Math.max(1, Math.floor(((end - start) * plan.bytes * 0.9) / bytes.byteLength));
			return {
				content: [text(`${name} ${range} re-encodes to ${formatMegabytes(bytes.byteLength)}, over the ${formatMegabytes(plan.bytes)} limit for one read. Read about ${fits} seconds at a time: offset=${start} limit=${fits}.`)],
			};
		}
		const mimeType = wavCodec ? WAV_MIME_TYPE : kind === "audio" ? AUDIO_MIME_TYPE : VIDEO_MIME_TYPE;
		const shape = kind === "audio"
			? `${wavCodec ? "PCM WAV" : AUDIO_BITRATE + "bps"} audio (original channels preserved)`
			: `${MEDIA_FPS} fps, short side up to ${MEDIA_SHORT_SIDE}px, mono audio`;
		const lines = [`Read ${kind} file [${mimeType}] ${name}: ${range}, re-encoded to ${shape} (${formatMegabytes(bytes.byteLength)}).`];
		lines.push(plan.describe(kind === "video" ? Math.ceil(end - start) : 0, end - start));
		if (start > 0) lines.push(`Timestamps in this clip start at ${precise ? "0:00.000" : "0:00"}, which is ${formatTime(start, { precise })} in the file.`);
		if (end < duration) {
			const nextOffset = Number(end.toFixed(6));
			lines.push(`More follows. Use offset=${nextOffset} to continue; offset and limit are seconds for ${kind}.`);
		}
		if (kind === "video") {
			lines.push(`Tip: pass offset, limit, and optional fps (e.g. 4–60) to inspect fast motion as timestamped frames + stereo audio without 1 fps downsampling.`);
		}
		return {
			content: [text(lines.join("\n")), { type: "image", data: bytes.toString("base64"), mimeType }],
		};
	} finally {
		if (!clips) await cleanup();
	}
}
