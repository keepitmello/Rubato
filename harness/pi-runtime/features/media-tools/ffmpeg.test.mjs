import assert from "node:assert/strict";
import test from "node:test";
import {
	WINGET_FFMPEG_ID,
	ensureFfmpeg,
	ffmpegInstallHint,
	findFfmpegPair,
} from "./src/read-media/ffmpeg.mjs";
import { readMediaFile, usesNativeFileRead } from "./src/read-media/index.mjs";

test("findFfmpegPair locates freshly installed WinGet ffmpeg even when PATH is empty", () => {
	const wingetBin = "C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0-full_build\\bin";
	const files = new Set([
		"C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages",
		`${wingetBin}\\ffmpeg.exe`,
		`${wingetBin}\\ffprobe.exe`,
	]);
	const dirs = new Map([
		["C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages", ["Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe"]],
		["C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe", ["ffmpeg-9.0-full_build"]],
	]);
	const pair = findFfmpegPair({
		platform: "win32",
		env: { PATH: "", USERPROFILE: "C:\\Users\\alice", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
		exists: (p) => files.has(p),
		readdir: (d) => dirs.get(d) ?? [],
	});
	assert.deepEqual(pair, {
		ffmpeg: `${wingetBin}\\ffmpeg.exe`,
		ffprobe: `${wingetBin}\\ffprobe.exe`,
	});
});

test("ensureFfmpeg installs via winget on Windows and resolves the installed binaries without restart", async () => {
	const installed = new Set();
	const calls = [];
	const links = "C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Links";
	const result = await ensureFfmpeg({
		platform: "win32",
		env: { PATH: "", USERPROFILE: "C:\\Users\\alice", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
		exists: (p) => installed.has(p),
		readdir: () => [],
		exec: async (cmd, args) => {
			calls.push([cmd, args]);
			installed.add(`${links}\\ffmpeg.exe`);
			installed.add(`${links}\\ffprobe.exe`);
			return { stdout: "", stderr: "" };
		},
	});
	assert.equal(result.ok, true);
	assert.equal(result.installed, true);
	assert.equal(result.method, "winget");
	assert.equal(result.ffmpeg, `${links}\\ffmpeg.exe`);
	assert.equal(result.ffprobe, `${links}\\ffprobe.exe`);
	assert.equal(calls.length, 1);
	assert.equal(calls[0][0], "winget");
	assert.ok(calls[0][1].includes(WINGET_FFMPEG_ID));
});

test("ensureFfmpeg falls back to direct Windows archive download when winget fails", async () => {
	const installed = new Set();
	const downloaded = [];
	const result = await ensureFfmpeg({
		platform: "win32",
		env: { PATH: "", USERPROFILE: "C:\\Users\\alice", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
		exists: (p) => installed.has(p),
		readdir: () => [],
		exec: async () => {
			throw new Error("winget unavailable");
		},
		downloadWindowsZip: async (targetDir) => {
			downloaded.push(targetDir);
			installed.add(`${targetDir}\\ffmpeg.exe`);
			installed.add(`${targetDir}\\ffprobe.exe`);
		},
	});
	assert.equal(result.ok, true);
	assert.equal(result.installed, true);
	assert.equal(result.method, "download");
	assert.deepEqual(downloaded, ["C:\\Users\\alice\\.rubato\\runtime\\ffmpeg\\bin"]);
	assert.equal(result.ffmpeg, "C:\\Users\\alice\\.rubato\\runtime\\ffmpeg\\bin\\ffmpeg.exe");
});

test("ensureFfmpeg installs via Homebrew on macOS and returns hint when install fails", async () => {
	const installed = new Set(["/opt/homebrew/bin/brew"]);
	const calls = [];
	const ok = await ensureFfmpeg({
		platform: "darwin",
		env: { PATH: "/usr/bin", HOME: "/Users/alice" },
		exists: (p) => installed.has(p),
		readdir: () => [],
		exec: async (cmd, args) => {
			calls.push([cmd, args]);
			installed.add("/opt/homebrew/bin/ffmpeg");
			installed.add("/opt/homebrew/bin/ffprobe");
			return { stdout: "", stderr: "" };
		},
	});
	assert.equal(ok.ok, true);
	assert.equal(ok.method, "brew");
	assert.deepEqual(calls, [["/opt/homebrew/bin/brew", ["install", "ffmpeg"]]]);

	const failed = await ensureFfmpeg({
		platform: "win32",
		env: { PATH: "", USERPROFILE: "C:\\Users\\alice", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
		exists: () => false,
		readdir: () => [],
		exec: async () => { throw new Error("offline"); },
		downloadWindowsZip: async () => { throw new Error("network down"); },
	});
	assert.equal(failed.ok, false);
	assert.equal(failed.hint, ffmpegInstallHint("win32"));
	assert.match(failed.reason, /offline/);
	assert.match(failed.reason, /network down/);
});

test("usesNativeFileRead recognizes ordinary, companion, scheduled and direct AGY nativeRead sessions", () => {
	const nativeBranch = [{ type: "custom", customType: "rubato.companion-agy-session", data: { nativeRead: true } }];
	const sessionManager = { getBranch: () => nativeBranch };
	for (const api of ["rubato-ordinary-acp", "rubato-companion-acp", "rubato-scheduled-acp-daily"]) {
		assert.equal(usesNativeFileRead({ model: { api }, sessionManager }), true, api);
	}
	assert.equal(usesNativeFileRead({ model: { api: "google-vertex" }, sessionManager }), false);
	assert.equal(usesNativeFileRead({
		model: { api: "rubato-ordinary-acp" },
		sessionManager: { [Symbol.for("rubato.agy.nativeRead")]: true, getBranch: () => [] },
	}), true);
});

test("nativeRead media_plan missing ffmpeg guides Gemini to open original video+audio with read_file", async () => {
	const ctx = {
		model: { provider: "agy", api: "rubato-companion-acp", id: "gemini-4-neon" },
		sessionManager: {
			getBranch: () => [{ type: "custom", customType: "rubato.companion-agy-session", data: { nativeRead: true } }],
		},
	};
	const result = await readMediaFile("demo.mp4", ctx.model, {
		estimateOnly: true,
		ctx,
		exec: async () => {
			const err = new Error("spawn ffprobe ENOENT");
			err.code = "ENOENT";
			err.autoInstallReason = "offline";
			throw err;
		},
	});
	assert.match(result.content[0].text, /native read_file/);
	assert.match(result.content[0].text, /frames and audio/);
	assert.match(result.content[0].text, /without ffmpeg/);
});
