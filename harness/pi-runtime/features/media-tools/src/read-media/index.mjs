import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

/**
 * `read` on a video or audio file, for models that take media natively.
 *
 * Codex receives a page of timed PNG frames and matching WAV audio. Gemini's default
 * inline video path uses a 1 fps MP4; an explicit rate selects its frame view instead.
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
/** Gemini's optional frame view is separate from its default video stream. */
const GEMINI_FRAME_SHORT_SIDE = 768;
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
	if (ctx?.model?.api !== "rubato-ordinary-acp") return false;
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

export function frameEncodeArgs({ input, outputPattern, start, duration, fps, nativeFps = false }) {
	const side = GEMINI_FRAME_SHORT_SIDE;
	const scale = `scale='if(lt(iw,ih),min(${side},iw),-2)':'if(lt(iw,ih),-2,min(${side},ih))'`;
	const vf = nativeFps ? scale : `fps=${fps}:start_time=0,${scale}`;
	const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
	if (start > 0) args.push("-ss", String(start));
	args.push(
		"-i", input,
		"-t", String(duration),
		"-an",
		"-vf", vf,
		"-q:v", "4",
	);
	if (nativeFps) args.push("-vsync", "0");
	args.push(outputPattern);
	return args;
}

// Keep the frame visible at each sample time. Rounding input PTS up places the next
// picture on the first grid point at or after its appearance, never half a slot early.
// On seek the decoder needs the picture immediately *before* a fractional cut too.
async function codexFrames({ input, directory, start, duration, fps, nativeFps, audioRate, exec, signal }) {
	const output = join(directory, "frames.bin");
	const index = join(directory, "frames.txt");
	const filters = [];
	if (!nativeFps) filters.push(`fps=${fps}:start_time=0:round=up`, "settb=AVTB");
	filters.push("scale=w='min(iw,if(gte(iw,ih),1920,1080))':h='min(ih,if(gte(iw,ih),1080,1920))':force_original_aspect_ratio=decrease");
	// A single bounded PNG stream avoids decoding a whole long/high-fps movie into
	// temporary files. The packet index preserves actual PTS even for variable fps.
	await exec("ffmpeg", [
		"-hide_banner", "-loglevel", "error", "-nostdin", "-y",
		...(!nativeFps && start > 0 ? ["-noaccurate_seek"] : []),
		"-ss", String(start), "-i", input, "-t", String(duration), "-map", "0:v:0",
		"-vf", filters.join(","), "-fps_mode", "passthrough", "-enc_time_base", "1:1000000",
		"-c:v", "png", "-pred", "mixed", "-stats_mux_pre", index, "-stats_mux_pre_fmt", "{pts} {size}",
		"-f", "image2pipe", "-fs", String(MEDIA_BYTE_LIMIT + 1), output,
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
		if (pos + size + audioSize > MEDIA_BYTE_LIMIT) break;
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
		else args.push("-c:a", "libmp3lame", "-b:a", AUDIO_BITRATE);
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

function run(command, args, signal) {
	return new Promise((resolve, reject) => {
		execFile(command, args, { signal, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
			if (error) {
				error.stderr = String(stderr ?? "");
				reject(error);
				return;
			}
			resolve(String(stdout ?? ""));
		});
	});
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
export async function readMediaFile(path, model, { offset, limit, fps: requestedFps, signal, exec = run } = {}) {
	const kind = mediaKind(path);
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

	const isWholeFile = (offset === undefined || offset === 0) && limit === undefined;
	const extension = extname(String(path)).toLowerCase();
	const codexVideo = kind === "video" && watchesVideoViaFrames(model);
	const codexWav = kind === "audio" && extension === ".wav" && OPENAI_AUDIO_APIS.has(model.api);
	const passthroughMime = codexWav ? WAV_MIME_TYPE : PASSTHROUGH_AUDIO_MIMES.get(extension);
	if (isWholeFile && passthroughMime && (await stat(path)).size <= MEDIA_BYTE_LIMIT) {
		const rawBytes = await readFile(path, { signal });
		if (rawBytes.byteLength <= MEDIA_BYTE_LIMIT) {
			let durationNote = "";
			try {
				const probed = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], signal);
				const parsed = Number.parseFloat(probed.trim());
				if (Number.isFinite(parsed) && parsed > 0) {
					durationNote = `: 0:00.000–${formatTime(parsed, { precise: true })} of ${formatTime(parsed, { precise: true })}`;
				}
			} catch {
				// Passthrough works even without ffprobe on PATH.
			}
			return {
				content: [
					text(`Read audio file [${passthroughMime}] ${name}${durationNote}, original audio passthrough (${formatMegabytes(rawBytes.byteLength)}).`),
					{ type: "image", data: rawBytes.toString("base64"), mimeType: passthroughMime },
				],
			};
		}
	}

	const explicitFps = Number.isFinite(Number(requestedFps)) && Number(requestedFps) > 0 ? Number(requestedFps) : undefined;
	const useFrameVideo = codexVideo || (kind === "video" && watchesMedia(model) && explicitFps !== undefined);
	let duration;
	let hasAudio = true;
	let sourceFps;
	let wavCodec;
	let audioRate;
	try {
		const probeStreams = useFrameVideo || codexWav;
		const probeArgs = probeStreams
			? ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,r_frame_rate,avg_frame_rate,channels,sample_rate,bits_per_sample", "-of", "json", path]
			: ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path];
		const probed = await exec("ffprobe", probeArgs, signal);
		if (probeStreams) {
			try {
				const parsed = JSON.parse(probed);
				duration = Number.parseFloat(parsed?.format?.duration);
				if (Array.isArray(parsed?.streams)) {
					const audio = parsed.streams.find((s) => s?.codec_type === "audio");
					hasAudio = Boolean(audio);
					if (audio && (codexVideo || codexWav)) {
						const pcm = /^pcm_(?:[sf]\d+le|u8)$/.test(audio.codec_name);
						wavCodec = pcm ? audio.codec_name : "pcm_s16le";
						audioRate = Number(audio.sample_rate) * audio.channels * (pcm ? audio.bits_per_sample / 8 : 2);
					}
					const vStream = parsed.streams.find((s) => s?.codec_type === "video");
					sourceFps = parseFrameRate(vStream?.avg_frame_rate) ?? parseFrameRate(vStream?.r_frame_rate);
				}
			} catch {
				duration = Number.parseFloat(probed.trim());
			}
		} else {
			duration = Number.parseFloat(probed.trim());
		}
	} catch (error) {
		if (error?.code === "ENOENT") return { content: [text(`Reading ${kind} needs ffmpeg and ffprobe on PATH (macOS: brew install ffmpeg).`)] };
		throw new Error(`ffprobe could not read ${name}: ${String(error?.stderr || error?.message).trim()}`);
	}
	if (!Number.isFinite(duration) || duration <= 0) throw new Error(`ffprobe found no duration in ${name}`);

	const start = Math.max(0, Number(offset) || 0);
	const minLength = kind === "audio" || useFrameVideo ? 0.1 : 1;
	const precise = codexWav || (kind === "audio" && !isWholeFile) || (useFrameVideo && (!isWholeFile || duration <= 8));
	if (start >= duration) throw new Error(`Offset ${start}s is beyond the end of ${name} (${formatTime(duration, { precise })})`);
	const defaultLength = useFrameVideo ? Math.min(duration - start, ASTRA_VIDEO_DEFAULT_WINDOW) : duration - start;
	const length = limit === undefined ? defaultLength : Math.max(minLength, Number(limit) || 0);
	const wavWindow = audioRate ? Math.floor((MEDIA_BYTE_LIMIT - WAV_HEADER_RESERVE) / audioRate * 1000) / 1000 : Infinity;
	let end = Math.min(duration, start + length, start + wavWindow);

	if (useFrameVideo) {
		const slice = end - start;
		const fps = explicitFps ?? frameVideoFps(slice, sourceFps);
		const nativeFps = Boolean(sourceFps && fps >= sourceFps - 0.05);
		const effectiveFps = nativeFps ? Number(sourceFps.toFixed(3)) : fps;
		const directory = await mkdtemp(join(tmpdir(), "rubato-read-media-"));
		try {
			let frames;
			try {
				if (codexVideo) {
					const page = await codexFrames({ input: path, directory, start, duration: slice, fps: effectiveFps, nativeFps, audioRate, exec, signal });
					frames = page.frames;
					end = start + page.duration;
				} else {
					const outputPattern = join(directory, "frame_%05d.jpg");
					await exec("ffmpeg", frameEncodeArgs({ input: path, outputPattern, start, duration: slice, fps: effectiveFps, nativeFps }), signal);
					const names = (await readdir(directory)).filter((f) => /^frame_\d+\.jpg$/.test(f)).sort();
					frames = await Promise.all(names.map(async (f, i) => ({ time: i / effectiveFps, bytes: await readFile(join(directory, f)) })));
				}
			} catch (error) {
				if (error?.code === "ENOENT") return { content: [text(`Reading ${kind} needs ffmpeg on PATH (macOS: brew install ffmpeg).`)] };
				throw new Error(`ffmpeg could not extract frames from ${name}: ${String(error?.stderr || error?.message).trim()}`);
			}
			if (frames.length === 0) throw new Error(`ffmpeg extracted no frames from ${name}`);
			let audioBytes;
			if (hasAudio) {
				const audioOut = join(directory, wavCodec ? "audio.wav" : "audio.mp3");
				try {
					await exec("ffmpeg", encodeArgs({ input: path, output: audioOut, kind: "audio", start, duration: end - start, wavCodec }), signal);
					audioBytes = await readFile(audioOut);
				} catch (error) {
					if (error?.code === "ENOENT") return { content: [text(`Reading ${kind} needs ffmpeg on PATH (macOS: brew install ffmpeg).`)] };
					throw new Error(`ffmpeg could not extract audio from ${name}: ${String(error?.stderr || error?.message).trim()}`);
				}
			}
			const totalBytes = frames.reduce((sum, frame) => sum + frame.bytes.byteLength, 0) + (audioBytes?.byteLength ?? 0);
			const range = `${formatTime(start, { precise: true })}–${formatTime(end, { precise: true })} of ${formatTime(duration, { precise: true })}`;
			if (totalBytes > MEDIA_BYTE_LIMIT) {
				const fits = Math.max(1, Math.floor((slice * MEDIA_BYTE_LIMIT * 0.9) / totalBytes));
				return {
					content: [text(`${name} ${range} decodes to ${formatMegabytes(totalBytes)}, over the ${formatMegabytes(MEDIA_BYTE_LIMIT)} limit for one read. Read about ${fits} seconds at a time: offset=${Math.floor(start)} limit=${fits}.`)],
				};
			}
			const stampList = frames.map(({ time }, i) => `#${i + 1}=${formatTime(start + time, { precise: true })}`).join(", ");
			const fpsLabel = nativeFps ? `${effectiveFps} fps native` : `${effectiveFps} fps${sourceFps ? ` of ${Number(sourceFps.toFixed(3))} fps source` : ""}`;
			const audioFormat = wavCodec ? "WAV audio (original channels preserved)" : `${AUDIO_BITRATE}bps stereo audio`;
			const audioNote = audioBytes ? `+ ${audioFormat}` : "(no audio track)";
			const lines = [
				`Read video file [frames+audio] ${name}: ${range}, ${frames.length} ${codexVideo ? "PNG" : "JPEG"} frames (${fpsLabel}) ${audioNote} (${formatMegabytes(totalBytes)}).`,
				`Frames in order: ${stampList}.`,
			];
			if (audioBytes && start > 0) {
				lines.push(`Audio timestamps start at 0:00.000, which is ${formatTime(start, { precise: true })} in the file.`);
			}
			if (end < duration) {
				const nextOffset = Number(end.toFixed(6));
				lines.push(`More follows. Use offset=${nextOffset} fps=${effectiveFps} to continue at the same rate.`);
			} else if (!nativeFps && duration > 0.5) {
				lines.push(`Tip: pass offset, limit, and optional fps (up to full source fps${sourceFps ? `, ${Number(sourceFps.toFixed(3))} fps` : ""}) to inspect any segment at full frame rate.`);
			}
			const content = [
				text(lines.join("\n")),
				...frames.map(({ bytes }) => ({ type: "image", data: bytes.toString("base64"), mimeType: codexVideo ? "image/png" : "image/jpeg" })),
			];
			if (audioBytes) {
				content.push({ type: "image", data: audioBytes.toString("base64"), mimeType: wavCodec ? WAV_MIME_TYPE : AUDIO_MIME_TYPE });
			}
			return codexVideo ? { content, details: { videoFrames: true } } : { content };
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	const directory = await mkdtemp(join(tmpdir(), "rubato-read-media-"));
	try {
		const output = join(directory, wavCodec ? "clip.wav" : kind === "audio" ? "clip.mp3" : "clip.mp4");
		try {
			await exec("ffmpeg", encodeArgs({ input: path, output, kind, start, duration: end - start, wavCodec }), signal);
		} catch (error) {
			if (error?.code === "ENOENT") return { content: [text(`Reading ${kind} needs ffmpeg on PATH (macOS: brew install ffmpeg).`)] };
			throw new Error(`ffmpeg could not re-encode ${name}: ${String(error?.stderr || error?.message).trim()}`);
		}
		const bytes = await readFile(output);
		const range = `${formatTime(start, { precise })}–${formatTime(end, { precise })} of ${formatTime(duration, { precise })}`;
		if (bytes.byteLength > MEDIA_BYTE_LIMIT) {
			const fits = Math.max(1, Math.floor(((end - start) * MEDIA_BYTE_LIMIT * 0.9) / bytes.byteLength));
			return {
				content: [text(`${name} ${range} re-encodes to ${formatMegabytes(bytes.byteLength)}, over the ${formatMegabytes(MEDIA_BYTE_LIMIT)} limit for one read. Read about ${fits} seconds at a time: offset=${Math.floor(start)} limit=${fits}.`)],
			};
		}
		const mimeType = wavCodec ? WAV_MIME_TYPE : kind === "audio" ? AUDIO_MIME_TYPE : VIDEO_MIME_TYPE;
		const shape = kind === "audio"
			? `${wavCodec ? "PCM WAV" : AUDIO_BITRATE + "bps"} audio (original channels preserved)`
			: `${MEDIA_FPS} fps, short side up to ${MEDIA_SHORT_SIDE}px, mono audio`;
		const lines = [`Read ${kind} file [${mimeType}] ${name}: ${range}, re-encoded to ${shape} (${formatMegabytes(bytes.byteLength)}).`];
		if (start > 0) lines.push(`Timestamps in this clip start at ${precise ? "0:00.000" : "0:00"}, which is ${formatTime(start, { precise })} in the file.`);
		if (end < duration) {
			const nextOffset = precise ? Number(end.toFixed(3)) : Math.floor(end);
			lines.push(`More follows. Use offset=${nextOffset} to continue; offset and limit are seconds for ${kind}.`);
		}
		if (kind === "video") {
			lines.push(`Tip: pass offset, limit, and optional fps (e.g. 4–60) to inspect fast motion as timestamped frames + stereo audio without 1 fps downsampling.`);
		}
		return {
			content: [text(lines.join("\n")), { type: "image", data: bytes.toString("base64"), mimeType }],
		};
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
