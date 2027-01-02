import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { feature as parityGapsFeature } from "../parity-gaps/feature.mjs";
import { toolExecutionFeature } from "../tool-execution/index.mjs";
import { feature, patches } from "./patches.mjs";
import { installImageLimit, readImageDimensions } from "./src/host/image-limit.mjs";
import {
	AUDIO_MIME_TYPE,
	MAX_REQUEST_VIDEOS,
	MEDIA_BYTE_LIMIT,
	MEDIA_SHORT_SIDE,
	NATIVE_VIDEO_INLINE_BYTE_LIMIT,
	VIDEO_MIME_TYPE,
	VIDEO_OMITTED_TEXT,
	watchesVideoViaFrames,
	frameVideoFps,
	hearsAudio,
	installVideoLimit,
	limitRequestVideos,
	losslessVideoArgs,
	mediaKind,
	readMediaFile,
	supportsMediaKind,
	watchesMedia,
} from "./src/read-media/index.mjs";

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const packages = (root) => resolvePiRuntime({ root }).packages;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const gemini = (api = "google-vertex", id = "gemini-3.8-flash") => ({
	provider: api, api, id, name: id, input: ["text", "image"], reasoning: true,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1_048_576, maxTokens: 65_536,
});
const claude = { ...gemini("anthropic-messages", "claude-opus-5-5"), provider: "anthropic" };
const codex = (id = "gpt-6.3-astra", input = ["text", "image"]) => ({
	...gemini("openai-codex-responses", id),
	provider: "openai-codex",
	input,
});

function ffprobe(path) {
	return JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", path], { encoding: "utf8" }));
}

function fixtures(t) {
	const dir = mkdtempSync(join(tmpdir(), "read-media-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const video = join(dir, "clip.MOV");
	execFileSync("ffmpeg", [
		"-hide_banner", "-loglevel", "error",
		"-f", "lavfi", "-i", "testsrc2=size=2560x1440:rate=30:duration=4",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=4",
		"-ac", "2", "-shortest", "-c:v", "libx264", "-c:a", "aac", video,
	]);
	const audio = join(dir, "voice.wav");
	execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=3", "-ac", "2", audio]);
	return { dir, video, audio };
}

function decode(block, dir, name) {
	const path = join(dir, name);
	writeFileSync(path, Buffer.from(block.data, "base64"));
	return ffprobe(path);
}

test("media files are recognised by extension, other files fall through", () => {
	assert.equal(mediaKind("/a/b/Screen Recording.MOV"), "video");
	assert.equal(mediaKind("x.webm"), "video");
	assert.equal(mediaKind("x.m4a"), "audio");
	assert.equal(mediaKind("report.PDF"), "pdf");
	assert.equal(mediaKind("x.png"), undefined);
	assert.equal(mediaKind("x.ts"), undefined);
});

test("only Gemini on the google-shared encoders watches media", () => {
	assert.equal(watchesMedia(gemini("google-vertex", "gemini-4-argon")), true);
	assert.equal(watchesMedia(gemini("google-generative-ai")), true);
	assert.equal(watchesMedia(gemini("google-gemini-cli")), true);
	assert.equal(watchesMedia(gemini("rubato-ordinary-acp", "gemini-4-neon")), true);
	assert.equal(watchesMedia(gemini("rubato-companion-acp", "gemini-4-neon")), true);
	assert.equal(watchesMedia(gemini("rubato-scheduled-acp-daily", "gemini-4-carbon")), true);
	assert.equal(watchesMedia(gemini("google-gemini-cli", "claude-sonnet-5-5")), false);
	assert.equal(watchesMedia(gemini("rubato-ordinary-acp", "claude-sonnet-5-5")), false);
	assert.equal(watchesMedia(gemini("cursor-agent", "gemini-3.8-flash")), false);
	assert.equal(watchesMedia(claude), false);
	assert.equal(watchesMedia(undefined), false);
});

test("OpenAI Codex Astra 6.3+ reads video (frames+audio) and native audio, older Codex models do not, and PDF stays Gemini-only", () => {
	assert.equal(hearsAudio(codex("gpt-6.3-astra")), true);
	assert.equal(watchesVideoViaFrames(codex("gpt-6.3-astra")), true);
	assert.equal(supportsMediaKind(codex("gpt-6.3-astra"), "audio"), true);
	assert.equal(supportsMediaKind(codex("gpt-6.3-astra"), "video"), true);
	assert.equal(supportsMediaKind(codex("gpt-6.3-astra"), "pdf"), false);
	assert.equal(supportsMediaKind(codex("gpt-6.2-astra"), "video"), false);
	assert.equal(frameVideoFps(0.8, 60), 60);
	assert.equal(frameVideoFps(0.8, 30), 30);
	assert.equal(frameVideoFps(1.5, 60), 15);
	assert.equal(frameVideoFps(3, 60), 6);
	assert.equal(frameVideoFps(6, 60), 2);
	assert.equal(frameVideoFps(16, 60), 1);
	assert.equal(hearsAudio(codex("gpt-6.4-astra")), true);
	assert.equal(hearsAudio(codex("gpt-6-astra")), false);
	assert.equal(hearsAudio(codex("gpt-6.2-astra")), false);
	assert.equal(hearsAudio(codex("gpt-6.2-sol")), false);
	assert.equal(hearsAudio(codex("gpt-6.1-terra")), false);
	assert.equal(hearsAudio(codex("gpt-6-luna")), false);
	assert.equal(hearsAudio(codex("custom-model", ["text", "image", "audio"])), true);
	assert.equal(hearsAudio(claude), false);
});

test("video is re-encoded to 1 fps, capped short side and mono audio", async (t) => {
	const { dir, video } = fixtures(t);
	const { content } = await readMediaFile(video, gemini());
	assert.equal(content.length, 2);
	assert.match(content[0].text, /^Read video file \[video\/mp4\] clip\.MOV: 0:00–0:04 of 0:04/);
	assert.equal(content[1].type, "image");
	assert.equal(content[1].mimeType, VIDEO_MIME_TYPE);
	const probe = decode(content[1], dir, "out.mp4");
	const v = probe.streams.find((s) => s.codec_type === "video");
	const a = probe.streams.find((s) => s.codec_type === "audio");
	assert.equal(v.r_frame_rate, "1/1");
	assert.equal(Math.min(v.width, v.height), MEDIA_SHORT_SIDE);
	assert.equal(v.width / v.height, 16 / 9);
	assert.equal(a.channels, 1);
});

test("offset and limit are seconds and the clip says where it starts", async (t) => {
	const { dir, video } = fixtures(t);
	const { content } = await readMediaFile(video, gemini(), { offset: 1, limit: 2 });
	assert.match(content[0].text, /0:01–0:03 of 0:04/);
	assert.match(content[0].text, /start at 0:00, which is 0:01 in the file/);
	assert.match(content[0].text, /Use offset=3 to continue/);
	const duration = Number(decode(content[1], dir, "cut.mp4").format.duration);
	assert.ok(duration > 1.5 && duration < 2.6, `clip lasts ${duration}s`);
	await assert.rejects(readMediaFile(video, gemini(), { offset: 10 }), /beyond the end/);
});

test("audio re-encoding preserves stereo channels and higher bitrate", async (t) => {
	const { dir, audio } = fixtures(t);
	const { content } = await readMediaFile(audio, gemini());
	assert.equal(content[1].mimeType, AUDIO_MIME_TYPE);
	const probe = decode(content[1], dir, "out.mp3");
	assert.equal(probe.streams[0].codec_name, "mp3");
	assert.equal(probe.streams[0].channels, 2);
	assert.ok(Number(probe.streams[0].bit_rate) >= 128_000, `bit_rate=${probe.streams[0].bit_rate}`);
});

test("full mp3 and ogg files pass through original bytes without re-encoding for Astra 6.3", async (t) => {
	const { dir, audio } = fixtures(t);
	const mp3 = join(dir, "track.mp3");
	execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", audio, "-ac", "2", "-c:a", "libmp3lame", "-b:a", "192k", mp3]);
	const expectedBytes = readFileSync(mp3);

	const { content } = await readMediaFile(mp3, codex("gpt-6.3-astra"));
	assert.equal(content.length, 2);
	assert.match(content[0].text, /Read audio file \[audio\/mp3\] track\.mp3.*original audio passthrough/);
	assert.equal(content[1].mimeType, "audio/mp3");
	assert.deepEqual(Buffer.from(content[1].data, "base64"), expectedBytes);

	const ogg = join(dir, "base.ogg");
	execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", audio, "-ac", "2", "-c:a", "libopus", ogg]);
	const expectedOgg = readFileSync(ogg);
	const oggRes = await readMediaFile(ogg, codex("gpt-6.3-astra"));
	assert.equal(oggRes.content[1].mimeType, "audio/ogg");
	assert.deepEqual(Buffer.from(oggRes.content[1].data, "base64"), expectedOgg);
});

test("Codex passes WAV through byte-for-byte and slices stereo PCM without a lossy round trip", async (t) => {
	const { dir, audio } = fixtures(t);
	execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i",
		"aevalsrc=sin(440*2*PI*t)|sin(660*2*PI*t):s=48000:d=3", "-c:a", "pcm_s24le", audio]);
	const original = await readMediaFile(audio, codex());
	assert.equal(original.content[1].mimeType, "audio/wav");
	assert.equal(original.content[1].data, readFileSync(audio).toString("base64"));
	const { content } = await readMediaFile(audio, codex("gpt-6.3-astra"), { offset: 0.5, limit: 1.25 });
	assert.equal(content.length, 2);
	assert.equal(content[1].mimeType, "audio/wav");
	assert.match(content[0].text, /0:00\.500–0:01\.750 of 0:03\.000/);
	assert.match(content[0].text, /Timestamps in this clip start at 0:00\.000, which is 0:00\.500 in the file\./);
	assert.match(content[0].text, /Use offset=1\.75 to continue/);
	const probe = decode(content[1], dir, "slice.wav");
	assert.equal(probe.streams[0].channels, 2);
	assert.equal(probe.streams[0].codec_name, "pcm_s24le");
	const samples = (file) => execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-c:a", "copy", "-f", "s24le", "-"]);
	const bytesPerSecond = 48000 * 2 * 3;
	assert.deepEqual(samples(join(dir, "slice.wav")), samples(audio).subarray(bytesPerSecond * 0.5, bytesPerSecond * 1.75));
});

test("Codex samples the picture visible at the stated time, including a seek just before a cut", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "read-media-timing-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "cuts.mp4");
	execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=60:duration=2", "-c:v", "libx264", path]);
	const reference = await readMediaFile(path, codex(), { fps: 60 });
	const frames = reference.content.slice(1);
	assert.equal(frames.length, 120);
	assert.notEqual(frames[0].data, frames[29].data);
	for (const [offset, fps, indices] of [[0, 1, [0, 60]], [0.245, 2, [14, 44, 74, 104]], [0.25, 1, [15, 75]]]) {
		const result = await readMediaFile(path, codex(), { offset, fps });
		assert.deepEqual(result.content.slice(1).map((f) => sha256(f.data)), indices.map((i) => sha256(frames[i].data)));
	}
	const partial = await readMediaFile(path, codex(), { fps: 1, limit: 1.01 });
	assert.equal(partial.content.length, 3, "both 0s and 1s lie inside the requested interval");
});

test("WAV longer than one read continues at the very next PCM sample", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "read-media-long-wav-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "long.wav");
	const byteRate = 48000 * 2 * 2;
	execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
		`aevalsrc=sin(440*2*PI*t)|sin(660*2*PI*t):s=48000:d=${Math.ceil(MEDIA_BYTE_LIMIT / byteRate) + 1}`, "-c:a", "pcm_s16le", path]);
	const { content } = await readMediaFile(path, codex());
	const offset = Number(content[0].text.match(/Use offset=([\d.]+)/)[1]);
	const next = await readMediaFile(path, codex(), { offset });
	const sum = createHash("sha256");
	for (const block of [content[1], next.content[1]]) {
		assert.equal(block.mimeType, "audio/wav");
		const bytes = Buffer.from(block.data, "base64");
		assert.ok(bytes.length <= MEDIA_BYTE_LIMIT);
		sum.update(bytes.subarray(bytes.indexOf("data") + 8));
	}
	const bytes = readFileSync(path);
	assert.equal(sum.digest("hex"), sha256(bytes.subarray(bytes.indexOf("data") + 8)));
});

test("planning probes only metadata, distinguishes source/preview, and reports the current window before paging", async () => {
	const calls = [];
	const exec = async (cmd) => {
		calls.push(cmd);
		return JSON.stringify({ format: { duration: "4" }, streams: [
			{ codec_type: "video", width: 1920, height: 1080, avg_frame_rate: "60/1" },
			{ codec_type: "audio", channels: 2, sample_rate: "48000", codec_name: "aac" },
		] });
	};
	const plan = async (resolution) => {
		const { content } = await readMediaFile("x.mp4", codex(), { exec, fps: 60, resolution, audioFormat: "wav",
			estimateOnly: true, budget: { remaining: 42000, remainingBytes: 1024 * 1024 } });
		assert.equal(content.length, 1);
		assert.match(content[0].text, /240 frames/);
		assert.match(content[0].text, /42000 tokens.*1\.0MB/);
		const [, low, high] = content[0].text.match(/~(\d+)–(\d+) tokens/);
		assert.ok(Number(low) < Number(high));
		return Number(high);
	};
	const full = await plan("source");
	assert.ok(full > 570000 && full < 630000);
	assert.ok(await plan("low") < full / 4);
	assert.deepEqual(calls, ["ffprobe", "ffprobe"]);
});

test("model picks layers and audio format independently on Codex and the ACP fallback", async (t) => {
	const { video, audio, dir } = fixtures(t);
	for (const model of [codex(), gemini("rubato-companion-acp"), gemini("rubato-ordinary-acp")]) {
		const opts = { offset: 0.25, limit: 0.5, layers: "audio", audioFormat: "wav" };
		const sound = await readMediaFile(video, model, opts);
		assert.deepEqual(sound.content.slice(1).map(b => b.mimeType), ["audio/wav"]);
		const wav = decode(sound.content[1], dir, "audio.wav");
		assert.equal(wav.streams[0].channels, 2);
		assert.equal(Number(wav.format.duration), 0.5);
		const compressed = await readMediaFile(audio, model, { audioFormat: "mp3" });
		assert.equal(compressed.content[1].mimeType, "audio/mp3");
		const videoOnly = await readMediaFile(video, model, { layers: "frames", resolution: "low", limit: 0.25, fps: 4 });
		assert.equal(videoOnly.content.length, 2);
		assert.deepEqual(readImageDimensions(Buffer.from(videoOnly.content[1].data, "base64")), { width: 640, height: 360 });
	}
});

test("a page keeps source pixels and rate even with tight token or serialized request space", async (t) => {
	const { video, audio } = fixtures(t);
	const result = await readMediaFile(video, codex(), { resolution: "source", fps: 30, layers: "frames", budget: { remaining: 6000 } });
	assert.equal(result.content.length, 2);
	assert.match(result.content[0].text, /offset=0\.033333/);
	assert.deepEqual(readImageDimensions(Buffer.from(result.content[1].data, "base64")), { width: 2560, height: 1440 });
	const handlers = {};
	installImageLimit({ on(event, handler) { handlers[event] = handler; } });
	const messages = [{ role: "toolResult", toolName: "read", ...result }];
	assert.equal(await handlers.context({ messages }, { model: codex() }), undefined);
	const page = await readMediaFile(audio, codex(), { budget: { remainingBytes: 256 * 1024 } });
	assert.equal(page.content[1].mimeType, "audio/wav");
	assert.ok(page.content[1].data.length < 256 * 1024);
	assert.match(page.content[0].text, /Use offset=/);
	const none = await readMediaFile(video, codex(), { resolution: "source", budget: { remaining: 100 } });
	assert.equal(none.content.length, 1);
	assert.match(none.content[0].text, /remaining/i);
});

test("large Codex reads page lossless frames and audio together without skipping the next picture", async (t) => {
	const { video, dir } = fixtures(t);
	const quality = { resolution: "high", audioFormat: "wav" };
	const { content } = await readMediaFile(video, codex(), { fps: 30, ...quality });
	const frames = content.filter((b) => b.mimeType === "image/png");
	assert.ok(frames.length > 0 && frames.length < 120);
	assert.ok(content.slice(1).reduce((sum, b) => sum + Buffer.byteLength(b.data, "base64"), 0) <= MEDIA_BYTE_LIMIT);
	const offset = Number(content[0].text.match(/Use offset=([\d.]+)/)[1]);
	assert.ok(Math.abs(offset - frames.length / 30) < 0.00001);
	const audio = decode(content.at(-1), dir, "page.wav");
	assert.ok(Math.abs(Number(audio.format.duration) - offset) < 0.001);
	const next = await readMediaFile(video, codex(), { offset, fps: 30, limit: 0.1, ...quality });
	const ref = await readMediaFile(video, codex(), { offset: frames.length / 30, fps: 1, limit: 0.1, ...quality });
	assert.equal(sha256(next.content[1].data), sha256(ref.content[1].data));
});

test("Astra 6.3 reads video with adaptive defaults and unrestricted native fps (up to 60 fps)", async (t) => {
	const { dir, video } = fixtures(t);
	// A detailed clip may fill one page before the end of the requested window.
	const full = await readMediaFile(video, codex("gpt-6.3-astra"));
	assert.match(full.content[0].text, /PNG frames \(6 fps of 30 fps source/);
	const pngBlocks = full.content.filter((b) => b.mimeType === "image/png");
	const audioBlocks = full.content.filter((b) => b.mimeType === "audio/mp3");
	assert.equal(readImageDimensions(Buffer.from(pngBlocks[0].data, "base64")).height, 768);
	assert.ok(pngBlocks.length > 0 && pngBlocks.length <= 24);
	if (pngBlocks.length < 24) assert.match(full.content[0].text, /Use offset=/);
	assert.equal(audioBlocks.length, 1);
	const audioProbe = decode(audioBlocks[0], dir, "astra-vid-audio.mp3");
	assert.equal(audioProbe.streams[0].channels, 2);
	assert.equal(audioProbe.streams[0].sample_rate, ffprobe(video).streams.find((s) => s.codec_type === "audio").sample_rate);

	// Native 60fps clip with explicit fps=60 returns all ~60 frames for a 1s slice with zero downsampling
	const clip60 = join(dir, "fast60.mp4");
	execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=60:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "2", "-shortest", "-c:v", "libx264", "-c:a", "aac", clip60]);
	const native60 = await readMediaFile(clip60, codex("gpt-6.3-astra"), { offset: 0.25, limit: 1, fps: 60 });
	assert.match(native60.content[0].text, /0:00\.250–0:01\.250 of 0:02\.000, \d+ PNG frames \(60 fps native/);
	const frames60 = native60.content.filter((b) => b.mimeType === "image/png");
	assert.equal(frames60.length, 60);

	// Explicit low fps=2 lets the model skim cheaply when it wants
	const skim = await readMediaFile(clip60, codex("gpt-6.3-astra"), { offset: 0, limit: 2, fps: 2 });
	assert.match(skim.content[0].text, /2 fps of 60 fps source/);
	const skimFrames = skim.content.filter((b) => b.mimeType === "image/png");
	assert.ok(skimFrames.length >= 3 && skimFrames.length <= 5, `expected ~4 skim frames, got ${skimFrames.length}`);

	// Silent video omits audio block cleanly
	const silent = join(dir, "silent.mp4");
	execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=green:s=320x240:r=10:d=2", "-c:v", "libx264", silent]);
	const silentRes = await readMediaFile(silent, codex("gpt-6.3-astra"));
	assert.match(silentRes.content[0].text, /\(no audio track\)/);
	assert.equal(silentRes.content.filter((b) => b.mimeType?.startsWith("audio/")).length, 0);
	assert.equal(silentRes.content.filter((b) => b.mimeType === "image/png").length, 20);
});

test("Gemini video read keeps native 1fps mp4 by default and unlocks native 60fps frames + stereo audio when fps is passed", async (t) => {
	const { dir, video } = fixtures(t);
	const defRes = await readMediaFile(video, gemini());
	assert.equal(defRes.content[1].mimeType, VIDEO_MIME_TYPE);
	assert.match(defRes.content[0].text, /optional fps \(e\.g\. 4–60\)/);

	const clip60 = join(dir, "gem60.mp4");
	execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=60:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "2", "-shortest", "-c:v", "libx264", "-c:a", "aac", clip60]);
	const hi = await readMediaFile(clip60, gemini(), { offset: 0.5, limit: 1, fps: 60 });
	assert.match(hi.content[0].text, /Read video file \[frames\+audio\] gem60\.mp4: 0:00\.500–0:01\.500 of 0:02\.000, \d+ JPEG frames \(60 fps native/);
	assert.match(hi.content[0].text, /\+ 192kbps stereo audio/);
	const frames = hi.content.filter((b) => b.mimeType === "image/jpeg");
	const audio = hi.content.filter((b) => b.mimeType === AUDIO_MIME_TYPE);
	assert.ok(frames.length >= 55 && frames.length <= 63, `expected ~60 native frames for Gemini, got ${frames.length}`);
	assert.equal(audio.length, 1);
	const audioProbe = decode(audio[0], dir, "gem-vid-audio.mp3");
	assert.equal(audioProbe.streams[0].channels, 2);
});

test("staged read + openai-responses-shared sends Astra video as input_text + input_image frames + input_audio", async (t) => {
	const { dir } = fixtures(t);
	const scratch = mkdtempSync(join(tmpdir(), "read-media-astra-video-stage-"));
	t.after(() => rmSync(scratch, { recursive: true, force: true }));
	const outputRoot = join(scratch, "engine");
	await stagePiRuntime({ sourceRoot: runtimeRoot, outputRoot, features: [toolExecutionFeature, parityGapsFeature, feature] });
	const staged = packages(outputRoot);
	const { createReadToolDefinition } = await import(pathToFileURL(join(staged["@earendil-works/pi-coding-agent"].dir, "dist/core/tools/read.js")).href);
	const { convertResponsesMessages } = await import(pathToFileURL(join(staged["@earendil-works/pi-ai"].dir, "dist/api/openai-responses-shared.js")).href);

	const read = createReadToolDefinition(dir);
	const model = codex("gpt-6.3-astra");
	for (const name of ["resolution", "layers", "audioFormat", "estimateOnly"]) assert.ok(read.parameters.properties[name]);
	const watched = await read.execute("call-v", { path: "clip.MOV", offset: 1, limit: 2, fps: 5, resolution: "high", audioFormat: "wav" }, undefined, undefined, { cwd: dir, model });
	const handlers = {};
	installImageLimit({ on(event, handler) { handlers[event] = handler; } });
	const stored = await handlers.tool_result({ toolName: "read", input: { path: "clip.MOV" }, ...watched }, { model });
	assert.equal(stored, undefined, "the screenshot compactor must leave budgeted frames intact");
	const { AgentSession } = await import(pathToFileURL(join(staged["@earendil-works/pi-coding-agent"].dir, "dist/core/agent-session.js")).href);
	const afterRead = (result) => AgentSession.prototype._afterToolCall.call({
		_extensionRunner: { hasHandlers: () => true, emitToolResult: handlers.tool_result },
		_limitsModel: () => model, settingsManager: { getImageAutoResize: () => true },
	}, { toolCall: { name: "read" }, result });
	assert.equal(await afterRead(watched), undefined);
	// A detailed frame can exceed Pi's per-screenshot byte limit even at 1080p.
	execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
		"nullsrc=size=1920x1080:rate=1:duration=1,geq=random(1)*255:random(2)*255:random(3)*255", "-c:v", "ffv1", join(dir, "noise.mkv")]);
	const noise = await read.execute("noise", { path: "noise.mkv", resolution: "source" }, undefined, undefined, { cwd: dir, model });
	assert.equal((await afterRead(noise))?.content?.[1]?.mimeType ?? noise.content[1].mimeType, "image/png");
	const context = {
		messages: [
			{ role: "user", content: [{ type: "text", text: "watch" }], timestamp: 1 },
			{
				role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse", timestamp: 2,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				content: [{ type: "toolCall", id: "call_v|fc_v", name: "read", arguments: { path: "clip.MOV", offset: 1, limit: 2 } }],
			},
			{ role: "toolResult", toolCallId: "call_v|fc_v", toolName: "read", content: watched.content, isError: false, timestamp: 3 },
		],
	};
	const converted = convertResponsesMessages(model, context, new Set(["openai-codex"]));
	const toolOut = converted.find((m) => m.type === "function_call_output");
	assert.equal(toolOut.output[0].type, "input_text");
	const imgParts = toolOut.output.filter((p) => p.type === "input_image");
	const audParts = toolOut.output.filter((p) => p.type === "input_audio");
	assert.ok(imgParts.length >= 9 && imgParts.length <= 12, `expected ~10 input_image parts at fps=5, got ${imgParts.length}`);
	assert.equal(audParts.length, 1);
	assert.match(audParts[0].audio_url, /^data:audio\/wav;base64,/);
	assert.match(imgParts[0].image_url, /^data:image\/png;base64,/);
	assert.deepEqual(readImageDimensions(Buffer.from(imgParts[0].image_url.split(",")[1], "base64")), { width: 1920, height: 1080 });

	// Switching to Sol keeps the frames and cleanly omits only the audio block.
	const sol = convertResponsesMessages(codex("gpt-6.2-sol"), context, new Set(["openai-codex"]));
	const solOut = sol.find((m) => m.type === "function_call_output").output;
	assert.equal(solOut.filter((p) => p.type === "input_image").length, imgParts.length);
	assert.equal(solOut.filter((p) => p.type === "input_audio").length, 0);
});

test("models without media input get a note instead of bytes", async (t) => {
	const { video } = fixtures(t);
	const { content } = await readMediaFile(video, claude);
	assert.equal(content.length, 1);
	assert.match(content[0].text, /clip\.MOV is video\. anthropic\/claude-opus-5-5 cannot take video input/);
});

test("clips over the byte limit return a shorter range to read", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "read-media-big-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const exec = async (command, args) => {
		if (command === "ffprobe") return JSON.stringify({ format: { duration: "600.0" } });
		writeFileSync(args.at(-1), Buffer.alloc(MEDIA_BYTE_LIMIT * 2));
		return "";
	};
	const { content } = await readMediaFile(join(dir, "long.mp4"), gemini(), { exec });
	assert.equal(content.length, 1);
	assert.match(content[0].text, /over the 12\.0MB limit/);
	assert.match(content[0].text, /offset=0 limit=270/);
});

test("missing ffmpeg is reported, not thrown", async () => {
	const exec = async () => {
		throw Object.assign(new Error("spawn ffprobe ENOENT"), { code: "ENOENT" });
	};
	const { content } = await readMediaFile("/x/a.mp4", gemini(), { exec });
	assert.match(content[0].text, /needs ffmpeg/);
});

const videoRead = (n) => ({
	role: "toolResult",
	toolCallId: `read-${n}`,
	content: [
		{ type: "text", text: `Read video file [video/mp4] clip-${n}.mp4: 0:00–0:10 of 0:10` },
		{ type: "image", data: Buffer.from(`clip-${n}`).toString("base64"), mimeType: VIDEO_MIME_TYPE },
	],
});
const videosIn = (messages) => messages.flatMap((message) => message.content)
	.filter((block) => block.type === "image" && block.mimeType === VIDEO_MIME_TYPE)
	.map((block) => Buffer.from(block.data, "base64").toString());
const transcript = (count) => Array.from({ length: count }, (_, i) => [
	{ role: "user", content: [{ type: "text", text: `turn ${i + 1}` }] },
	videoRead(i + 1),
]).flat();

test("up to the video cap the request is sent unchanged", () => {
	const messages = transcript(MAX_REQUEST_VIDEOS);
	assert.equal(limitRequestVideos(messages), messages);
});

test("the video past the cap drops every older video and only the newest stays", () => {
	const messages = transcript(MAX_REQUEST_VIDEOS + 1);
	const limited = limitRequestVideos(messages);
	assert.deepEqual(videosIn(limited), [`clip-${MAX_REQUEST_VIDEOS + 1}`]);
	const first = limited[1];
	assert.equal(first.content[0].text, messages[1].content[0].text, "the read note naming the file stays");
	assert.deepEqual(first.content[1], { type: "text", text: VIDEO_OMITTED_TEXT });
	assert.equal(videosIn(messages).length, MAX_REQUEST_VIDEOS + 1, "the session history keeps every clip");
});

test("dropped videos stay dropped, so later requests keep the same prefix until the cap is reached again", () => {
	const atDrop = limitRequestVideos(transcript(MAX_REQUEST_VIDEOS + 1));
	for (let count = MAX_REQUEST_VIDEOS + 1; count <= 2 * MAX_REQUEST_VIDEOS; count += 1) {
		const limited = limitRequestVideos(transcript(count));
		assert.deepEqual(limited.slice(0, atDrop.length), atDrop, `request with ${count} videos`);
		assert.equal(videosIn(limited).length, count - MAX_REQUEST_VIDEOS);
	}
	const again = limitRequestVideos(transcript(2 * MAX_REQUEST_VIDEOS + 1));
	assert.deepEqual(videosIn(again), [`clip-${2 * MAX_REQUEST_VIDEOS + 1}`]);
});

test("videos in one message count one by one, and audio and images are not videos", () => {
	const many = { role: "user", content: Array.from({ length: MAX_REQUEST_VIDEOS + 2 }, (_, i) =>
		({ type: "image", data: Buffer.from(`clip-${i + 1}`).toString("base64"), mimeType: VIDEO_MIME_TYPE })) };
	const others = { role: "user", content: [
		{ type: "image", data: "YXVkaW8=", mimeType: AUDIO_MIME_TYPE },
		{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
	] };
	const limited = limitRequestVideos([many, others]);
	assert.deepEqual(videosIn(limited), [`clip-${MAX_REQUEST_VIDEOS + 1}`, `clip-${MAX_REQUEST_VIDEOS + 2}`]);
	assert.equal(limited[1], others);
});

test("the installed context hook returns the limited request only when it changes", async () => {
	const handlers = {};
	installVideoLimit({ on(event, handler) { handlers[event] = handler; } });
	assert.equal(await handlers.context({ messages: transcript(MAX_REQUEST_VIDEOS) }), undefined);
	const result = await handlers.context({ messages: transcript(MAX_REQUEST_VIDEOS + 1) });
	assert.deepEqual(videosIn(result.messages), [`clip-${MAX_REQUEST_VIDEOS + 1}`]);
});

test("stock targets match the media patch preimages", () => {
	const byId = Object.fromEntries(patches.map((patch) => [patch.id, patch]));
	const piAi = packages(runtimeRoot)["@earendil-works/pi-ai"].dir;
	const agent = packages(runtimeRoot)["@earendil-works/pi-coding-agent"].dir;
	for (const id of ["google-shared-media", "read-media", "tool-execution-media"]) {
		const patch = byId[id];
		const root = patch.packageName === "@earendil-works/pi-ai" ? piAi : agent;
		assert.equal(sha256(readFileSync(join(root, patch.path))), patch.preimageSha256, id);
	}
});

test("staged read sends video to Gemini as a high-resolution user turn after the function responses", async (t) => {
	const { dir, video } = fixtures(t);
	const scratch = mkdtempSync(join(tmpdir(), "read-media-stage-"));
	t.after(() => rmSync(scratch, { recursive: true, force: true }));
	const outputRoot = join(scratch, "engine");
	await stagePiRuntime({ sourceRoot: runtimeRoot, outputRoot, features: [toolExecutionFeature, parityGapsFeature, feature] });
	const staged = packages(outputRoot);
	const { createReadToolDefinition } = await import(pathToFileURL(join(staged["@earendil-works/pi-coding-agent"].dir, "dist/core/tools/read.js")).href);
	const { convertMessages } = await import(pathToFileURL(join(staged["@earendil-works/pi-ai"].dir, "dist/api/google-shared.js")).href);

	const read = createReadToolDefinition(dir);
	assert.match(read.description, /OpenAI Codex Astra 6\.3\+: video.*audio/);
	const native = {
		cwd: dir, model: gemini("rubato-ordinary-acp", "gemini-4-neon"),
		sessionManager: { getBranch: () => [{ type: "custom", customType: "rubato.companion-agy-session", data: { nativeRead: true } }] },
	};
	await assert.rejects(read.execute("cell", { path: "clip.MOV", fps: 8 }, undefined, undefined, native), /read_file/);
	native.getContextUsage = () => ({ tokens: 2000, contextWindow: 100000 });
	const plan = await read.execute("plan", { path: "clip.MOV", estimateOnly: true, offset: 0.5, limit: 1, fps: 8,
		resolution: "high", layers: "frames" }, undefined, undefined, native);
	assert.equal(plan.content.length, 1);
	assert.match(plan.content[0].text, /98000 tokens/);
	assert.match(plan.content[0].text, /"StartTime":500,"EndTime":1500,"FPS":8,"MediaResolution":"high","ContentLayers":\["frames"\]/);
	const transient = new Set();
	native.sessionManager[Symbol.for("rubato.agy.audioClips")] = transient;
	t.after(() => Promise.all([...transient].map(remove => remove())));
	for (const format of ["mp3", "wav"]) {
		const prepared = await read.execute("sound", { path: "clip.MOV", offset: 0.25, limit: 0.5,
			layers: "audio", audioFormat: format }, undefined, undefined, native);
		assert.equal(prepared.content.length, 1);
		const { Path } = JSON.parse(prepared.content[0].text.split("read_file ")[1]);
		const probe = ffprobe(Path);
		assert.equal(probe.streams[0].channels, 2);
		assert.equal(probe.streams[0].codec_name, format === "wav" ? "pcm_s16le" : "mp3");
		assert.ok(Math.abs(Number(probe.format.duration) - 0.5) < 0.08);
	}
	assert.equal(transient.size, 2);
	const videoClip = await read.execute("video-clip", { path: "clip.MOV", offset: 0.25, limit: 0.75, fps: 2,
		resolution: "high", prepareVideo: true }, undefined, undefined, native);
	assert.equal(videoClip.content.length, 1);
	assert.match(videoClip.content[0].text, /lossless MP4 clip for this turn; clip 0s = original 0:00\.250/);
	assert.match(videoClip.content[0].text, /More follows at offset=1\./);
	const clipCall = JSON.parse(videoClip.content[0].text.split("read_file ")[1]);
	assert.equal(clipCall.VideoOptions.StartTime, 0);
	assert.equal(clipCall.VideoOptions.EndTime, 750);
	assert.equal(clipCall.VideoOptions.FPS, 2);
	assert.equal(clipCall.VideoOptions.MediaResolution, "high");
	const clipProbe = ffprobe(clipCall.Path);
	assert.equal(clipProbe.streams.some(s => s.codec_type === "video" && s.codec_name === "h264"), true);
	assert.equal(transient.size, 3);
	const clipArgs = losslessVideoArgs({ input: "in.mp4", output: "out.mp4", start: 60, duration: 90 });
	assert.ok(clipArgs.includes("-c") && clipArgs.includes("copy") && clipArgs.includes("-movflags"));
	const bigPath = join(dir, "big.mp4");
	writeFileSync(bigPath, "");
	truncateSync(bigPath, NATIVE_VIDEO_INLINE_BYTE_LIMIT + 10 * 1024 * 1024);
	const bigProbe = JSON.stringify({
		format: { duration: "200.0" },
		streams: [{ codec_type: "video", width: 720, height: 1280, avg_frame_rate: "30/1" }, { codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "44100" }],
	});
	const bigPlan = await readMediaFile(bigPath, gemini("rubato-ordinary-acp", "gemini-4-neon"),
		{ estimateOnly: true, ctx: native, exec: async () => bigProbe });
	assert.match(bigPlan.content[0].text, /over the ~30\.0MB native inline limit/);
	assert.match(bigPlan.content[0].text, /"prepareVideo":true/);
	assert.doesNotMatch(bigPlan.content[0].text, /read_file \{"Path":/);
	await assert.rejects(readMediaFile("sound.mp3", gemini("rubato-ordinary-acp", "gemini-4-neon"),
		{ prepareVideo: true, ctx: native }), /prepareVideo requires a video file/);
	writeFileSync(join(dir, "source.ts"), "export const tag = 'batch';");
	await assert.rejects(read.execute("plan", { path: "source.ts", estimateOnly: true }, undefined, undefined, native), /video or audio/);
	assert.match((await read.execute("cell", { path: "source.ts" }, undefined, undefined, native)).content[0].text, /batch/);
	const model = gemini("google-vertex", "gemini-4-argon");
	const watched = await read.execute("call-1", { path: "clip.MOV" }, undefined, undefined, { cwd: dir, model });
	assert.equal(watched.content[1].mimeType, VIDEO_MIME_TYPE);
	const refused = await read.execute("call-x", { path: "clip.MOV" }, undefined, undefined, { cwd: dir, model: claude });
	assert.equal(refused.content.length, 1);

	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
	const context = {
		messages: [
			{ role: "user", content: "watch it", timestamp: 1 },
			{
				role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse", timestamp: 2,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				content: [
					{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "clip.MOV" } },
					{ type: "toolCall", id: "call-2", name: "read", arguments: { path: "shot.png" } },
				],
			},
			{ role: "toolResult", toolCallId: "call-1", toolName: "read", content: watched.content, isError: false, timestamp: 3 },
			{ role: "toolResult", toolCallId: "call-2", toolName: "read", isError: false, timestamp: 4,
				content: [{ type: "text", text: "Read image file [image/png]" }, { type: "image", data: png, mimeType: "image/png" }] },
		],
	};
	const contents = convertMessages(model, context);
	const at = contents.findIndex((content) => content.parts.some((part) => part.functionResponse));
	assert.equal(contents.filter((content) => content.parts.some((part) => part.functionResponse)).length, 1,
		"both function responses share one user turn");
	const [first, second] = contents[at].parts;
	assert.equal(first.functionResponse.name, "read");
	assert.equal(first.functionResponse.parts, undefined, "video is not nested in the function response");
	assert.equal(second.functionResponse.parts[0].inlineData.mimeType, "image/png", "images still nest");
	// Vertex rejects video placed after a functionResponse in the same turn.
	assert.equal(contents[at].parts.length, 2);
	const media = contents[at + 1];
	assert.equal(media.role, "user");
	assert.equal(media.parts[0].text, "Tool result media:");
	assert.equal(media.parts[1].inlineData.mimeType, VIDEO_MIME_TYPE);
	assert.deepEqual(media.parts[1].mediaResolution, { level: "MEDIA_RESOLUTION_HIGH" });
	assert.equal(contents.length, at + 2, "nothing follows the media turn");

	// A request after switching to Codex must not relabel Gemini media as images.
	const { convertResponsesMessages } = await import(pathToFileURL(join(staged["@earendil-works/pi-ai"].dir, "dist/api/openai-responses-shared.js")).href);
	writeFileSync(join(dir, "sample.pdf"), "%PDF-1.4\n%%EOF\n");
	const pdf = await read.execute("call-pdf", { path: "sample.pdf" }, undefined, undefined, { cwd: dir, model });
	const followUp = { role: "user", content: [{ type: "text", text: "Compare this PDF" }, pdf.content[1]], timestamp: 5 };
	const switched = convertResponsesMessages(codex(), { messages: [...context.messages, followUp] }, new Set(["openai-codex"]));
	const outputs = switched.filter((item) => item.type === "function_call_output");
	assert.deepEqual(outputs[0].output.map((part) => part.type), ["input_text", "input_text"]);
	assert.match(outputs[1].output[1].image_url, /^data:image\/png;/);
	assert.deepEqual(switched.at(-1).content.map((part) => part.type), ["input_text", "input_text"]);
	assert.deepEqual(convertMessages(model, context), contents, "switching back still sends the original video");
});

test("PDF files are returned directly as application/pdf for Gemini models and rejected for non-Gemini", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rubato-read-pdf-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const pdfPath = join(dir, "sample.pdf");
	const bytes = Buffer.from("%PDF-1.4\n%%EOF\n", "utf8");
	writeFileSync(pdfPath, bytes);

	const { content } = await readMediaFile(pdfPath, gemini("rubato-ordinary-acp", "gemini-4-neon"));
	assert.equal(content.length, 2);
	assert.match(content[0].text, /^Read PDF file \[application\/pdf\] sample\.pdf/);
	assert.equal(content[1].type, "image");
	assert.equal(content[1].mimeType, "application/pdf");
	assert.deepEqual(Buffer.from(content[1].data, "base64"), bytes);

	const denied = await readMediaFile(pdfPath, claude);
	assert.equal(denied.content.length, 1);
	assert.match(denied.content[0].text, /anthropic\/claude-opus-5-5 cannot take PDF input/);
});

test("staged read + openai-responses-shared sends audio as input_audio in tool results and user turns", async (t) => {
	const { dir, audio } = fixtures(t);
	const scratch = mkdtempSync(join(tmpdir(), "read-media-openai-stage-"));
	t.after(() => rmSync(scratch, { recursive: true, force: true }));
	const outputRoot = join(scratch, "engine");
	await stagePiRuntime({ sourceRoot: runtimeRoot, outputRoot, features: [toolExecutionFeature, parityGapsFeature, feature] });
	const staged = packages(outputRoot);
	const { createReadToolDefinition } = await import(pathToFileURL(join(staged["@earendil-works/pi-coding-agent"].dir, "dist/core/tools/read.js")).href);
	const { convertResponsesMessages } = await import(pathToFileURL(join(staged["@earendil-works/pi-ai"].dir, "dist/api/openai-responses-shared.js")).href);

	const read = createReadToolDefinition(dir);
	const model = codex("gpt-6.3-astra");
	const heard = await read.execute("call-a", { path: "voice.wav", offset: 0.25, limit: 1.5 }, undefined, undefined, { cwd: dir, model });
	assert.equal(heard.content.length, 2);
	assert.equal(heard.content[1].mimeType, "audio/wav");

	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
	const context = {
		messages: [
			{
				role: "user",
				content: [
					{ type: "text", text: "listen" },
					heard.content[1],
					{ type: "image", data: png, mimeType: "image/png" },
				],
				timestamp: 1,
			},
			{
				role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse", timestamp: 2,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				content: [
					{ type: "toolCall", id: "call_a|fc_a", name: "read", arguments: { path: "voice.wav", offset: 0.25, limit: 1.5 } },
				],
			},
			{ role: "toolResult", toolCallId: "call_a|fc_a", toolName: "read", content: heard.content, isError: false, timestamp: 3 },
		],
	};
	const converted = convertResponsesMessages(model, context, new Set(["openai-codex"]));
	const userMsg = converted.find((m) => m.role === "user");
	assert.equal(userMsg.content[1].type, "input_audio");
	assert.match(userMsg.content[1].audio_url, /^data:audio\/wav;base64,/);
	assert.equal(userMsg.content[2].type, "input_image");
	assert.match(userMsg.content[2].image_url, /^data:image\/png;base64,/);

	const toolOut = converted.find((m) => m.type === "function_call_output");
	assert.ok(Array.isArray(toolOut.output));
	assert.equal(toolOut.output[0].type, "input_text");
	assert.equal(toolOut.output[1].type, "input_audio");
	assert.match(toolOut.output[1].audio_url, /^data:audio\/wav;base64,/);

	// Switch models in the same thread: keep text and images, but never replay audio to Sol.
	const sol = convertResponsesMessages(codex("gpt-6.2-sol"), context, new Set(["openai-codex"]));
	const userParts = sol.find((m) => m.role === "user").content;
	const toolParts = sol.find((m) => m.type === "function_call_output").output;
	assert.deepEqual(userParts.map((p) => p.type), ["input_text", "input_text", "input_image"]);
	assert.deepEqual(toolParts.map((p) => p.type), ["input_text", "input_text"]);
	assert.match(toolParts[1].text, /audio omitted/);
	assert.doesNotMatch(JSON.stringify(sol), /data:audio/);
	assert.deepEqual(convertResponsesMessages(model, context, new Set(["openai-codex"])), converted);
});
