import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const WINGET_FFMPEG_ID = "Gyan.FFmpeg";
export const WINDOWS_FFMPEG_ZIP_URL = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
const INSTALL_TIMEOUT_MS = 240_000;
const POWERSHELL_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"];

let cachedPair = null;
let inFlightEnsure = null;

export function resetFfmpegCache() {
	cachedPair = null;
}

export function ffmpegInstallHint(platform = process.platform) {
	if (platform === "win32") return `winget install --id ${WINGET_FFMPEG_ID} -e --source winget`;
	if (platform === "darwin") return "brew install ffmpeg";
	return "apt install ffmpeg (or your package manager)";
}

function resolveHome(env, home) {
	if (typeof home === "string" && home) return home;
	const fromEnv = env?.HOME || env?.USERPROFILE;
	return typeof fromEnv === "string" && fromEnv ? fromEnv : homedir();
}

function pathEntries(env, platform) {
	const raw = env?.PATH ?? env?.Path ?? "";
	if (typeof raw !== "string" || !raw) return [];
	const sep = platform === "win32" ? ";" : ":";
	return raw.split(sep).map((entry) => entry.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
}

function wingetFfmpegBins(localAppData, joinPath, exists, readdir) {
	const bins = [];
	const links = joinPath(localAppData, "Microsoft", "WinGet", "Links");
	bins.push(links);
	const packagesDir = joinPath(localAppData, "Microsoft", "WinGet", "Packages");
	if (!exists(packagesDir)) return bins;
	try {
		for (const pkg of readdir(packagesDir)) {
			if (!/^Gyan\.FFmpeg/i.test(pkg)) continue;
			const pkgPath = joinPath(packagesDir, pkg);
			bins.push(joinPath(pkgPath, "bin"));
			try {
				for (const sub of readdir(pkgPath)) {
					bins.push(joinPath(pkgPath, sub, "bin"));
				}
			} catch { /* ignore unreadable subdirs */ }
		}
	} catch { /* ignore unreadable packages dir */ }
	return bins;
}

export function candidateFfmpegDirs({ env = process.env, platform = process.platform, home, exists = existsSync, readdir = readdirSync } = {}) {
	const joinPath = platform === "win32" ? path.win32.join : path.posix.join;
	const userHome = resolveHome(env, home);
	const dirs = [
		...pathEntries(env, platform),
		joinPath(userHome, ".rubato", "runtime", "ffmpeg", "bin"),
	];
	if (platform === "win32") {
		const localAppData = env?.LOCALAPPDATA || joinPath(userHome, "AppData", "Local");
		const programData = env?.ProgramData || env?.PROGRAMDATA || "C:\\ProgramData";
		dirs.push(
			...wingetFfmpegBins(localAppData, joinPath, exists, readdir),
			joinPath(userHome, "scoop", "shims"),
			joinPath(programData, "chocolatey", "bin"),
			"C:\\ffmpeg\\bin",
		);
	} else if (platform === "darwin") {
		dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin");
	} else {
		dirs.push("/usr/local/bin", "/usr/bin");
	}
	return [...new Set(dirs.filter(Boolean))];
}

/**
 * Locates matching ffmpeg and ffprobe executables on PATH or standard install locations
 * (including freshly WinGet-installed packages whose PATH update has not reached this process).
 */
export function findFfmpegPair(options = {}) {
	const { platform = process.platform, exists = existsSync } = options;
	const joinPath = platform === "win32" ? path.win32.join : path.posix.join;
	const ext = platform === "win32" ? ".exe" : "";
	const ffmpegName = `ffmpeg${ext}`;
	const ffprobeName = `ffprobe${ext}`;
	let firstFfmpeg = null;
	let firstFfprobe = null;
	for (const dir of candidateFfmpegDirs(options)) {
		const ffmpeg = joinPath(dir, ffmpegName);
		const ffprobe = joinPath(dir, ffprobeName);
		const hasFfmpeg = exists(ffmpeg);
		const hasFfprobe = exists(ffprobe);
		if (hasFfmpeg && hasFfprobe) return { ffmpeg, ffprobe };
		if (hasFfmpeg && !firstFfmpeg) firstFfmpeg = ffmpeg;
		if (hasFfprobe && !firstFfprobe) firstFfprobe = ffprobe;
	}
	if (firstFfmpeg && firstFfprobe) return { ffmpeg: firstFfmpeg, ffprobe: firstFfprobe };
	return null;
}

function defaultExec(command, args, { env, signal, timeout = INSTALL_TIMEOUT_MS } = {}) {
	return execFileAsync(command, args, {
		env,
		signal,
		timeout,
		windowsHide: true,
		maxBuffer: 16 * 1024 * 1024,
	});
}

function windowsZipDownloadScript(targetBinDir) {
	const escapedDir = targetBinDir.replace(/'/g, "''");
	const escapedUrl = WINDOWS_FFMPEG_ZIP_URL.replace(/'/g, "''");
	return [
		"$ErrorActionPreference = 'Stop'",
		"$ProgressPreference = 'SilentlyContinue'",
		`$target = '${escapedDir}'`,
		"$work = Join-Path ([IO.Path]::GetTempPath()) ('rubato-ffmpeg-' + [guid]::NewGuid().ToString('N'))",
		"$zip = Join-Path $work 'ffmpeg.zip'",
		"$out = Join-Path $work 'extract'",
		"New-Item -ItemType Directory -Force -Path $work, $target | Out-Null",
		"try {",
		`  Invoke-WebRequest -UseBasicParsing -Uri '${escapedUrl}' -OutFile $zip`,
		"  Expand-Archive -LiteralPath $zip -DestinationPath $out -Force",
		"  $ffmpeg = Get-ChildItem -Path $out -Filter 'ffmpeg.exe' -Recurse -File | Select-Object -First 1",
		"  $ffprobe = Get-ChildItem -Path $out -Filter 'ffprobe.exe' -Recurse -File | Select-Object -First 1",
		"  if ($null -eq $ffmpeg -or $null -eq $ffprobe) { throw 'Downloaded archive missing ffmpeg.exe or ffprobe.exe' }",
		"  Copy-Item -LiteralPath $ffmpeg.FullName -Destination (Join-Path $target 'ffmpeg.exe') -Force",
		"  Copy-Item -LiteralPath $ffprobe.FullName -Destination (Join-Path $target 'ffprobe.exe') -Force",
		"} finally {",
		"  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue",
		"}",
	].join("\n");
}

function describeError(error) {
	const raw = error?.stderr || error?.message || String(error ?? "unknown error");
	return String(raw).trim().split(/\r?\n/)[0].slice(0, 200);
}

async function performEnsureFfmpeg(options) {
	const {
		env = process.env,
		platform = process.platform,
		home,
		signal,
		exists = existsSync,
		readdir = readdirSync,
		exec = defaultExec,
		downloadWindowsZip,
	} = options;
	const probeOpts = { env, platform, home, exists, readdir };
	const existing = findFfmpegPair(probeOpts);
	if (existing) return { ok: true, ...existing, installed: false };

	const errors = [];
	if (platform === "win32") {
		const localAppData = env?.LOCALAPPDATA || path.win32.join(resolveHome(env, home), "AppData", "Local");
		const wingetCandidate = path.win32.join(localAppData, "Microsoft", "WindowsApps", "winget.exe");
		const wingetBin = exists(wingetCandidate) ? wingetCandidate : "winget";
		try {
			await exec(wingetBin, [
				"install", "--id", WINGET_FFMPEG_ID, "-e", "--source", "winget",
				"--accept-package-agreements", "--accept-source-agreements", "--silent",
			], { env, signal, timeout: INSTALL_TIMEOUT_MS });
		} catch (error) {
			errors.push(`winget: ${describeError(error)}`);
		}
		const afterWinget = findFfmpegPair(probeOpts);
		if (afterWinget) return { ok: true, ...afterWinget, installed: true, method: "winget" };

		const targetBinDir = path.win32.join(resolveHome(env, home), ".rubato", "runtime", "ffmpeg", "bin");
		try {
			if (downloadWindowsZip) {
				await downloadWindowsZip(targetBinDir, { env, signal });
			} else {
				mkdirSync(targetBinDir, { recursive: true });
				await exec("powershell.exe", [...POWERSHELL_ARGS, windowsZipDownloadScript(targetBinDir)], {
					env, signal, timeout: INSTALL_TIMEOUT_MS,
				});
			}
		} catch (error) {
			errors.push(`download: ${describeError(error)}`);
		}
		const afterZip = findFfmpegPair(probeOpts);
		if (afterZip) return { ok: true, ...afterZip, installed: true, method: "download" };
	} else if (platform === "darwin") {
		const brewCandidates = [
			"/opt/homebrew/bin/brew",
			"/usr/local/bin/brew",
			...pathEntries(env, platform).map((dir) => path.posix.join(dir, "brew")),
		];
		const brewBin = brewCandidates.find((candidate) => exists(candidate));
		if (brewBin) {
			try {
				await exec(brewBin, ["install", "ffmpeg"], { env, signal, timeout: INSTALL_TIMEOUT_MS });
			} catch (error) {
				errors.push(`brew: ${describeError(error)}`);
			}
			const afterBrew = findFfmpegPair(probeOpts);
			if (afterBrew) return { ok: true, ...afterBrew, installed: true, method: "brew" };
		} else {
			errors.push("Homebrew not found");
		}
	} else {
		errors.push(`automatic install not configured for ${platform}`);
	}

	return {
		ok: false,
		installed: false,
		reason: errors.join("; ") || "ffmpeg/ffprobe not found after install",
		hint: ffmpegInstallHint(platform),
	};
}

/**
 * Ensures ffmpeg and ffprobe are available, installing them automatically when missing.
 * Deduplicates concurrent default calls so parallel media reads only install once.
 */
export async function ensureFfmpeg(options = {}) {
	const isDefaultHostCall = options.env === undefined && options.platform === undefined &&
		options.home === undefined && options.exists === undefined &&
		options.readdir === undefined && options.exec === undefined &&
		options.downloadWindowsZip === undefined;
	if (!isDefaultHostCall) return performEnsureFfmpeg(options);
	if (cachedPair && existsSync(cachedPair.ffmpeg) && existsSync(cachedPair.ffprobe)) {
		return { ok: true, ...cachedPair, installed: false };
	}
	if (!inFlightEnsure) {
		inFlightEnsure = performEnsureFfmpeg(options).then((result) => {
			if (result.ok) cachedPair = { ffmpeg: result.ffmpeg, ffprobe: result.ffprobe };
			return result;
		}).finally(() => {
			inFlightEnsure = null;
		});
	}
	return inFlightEnsure;
}

/**
 * Resolves `ffmpeg` or `ffprobe` to an executable path, triggering one automatic install
 * if not already present on PATH or standard install locations.
 */
export async function resolveFfmpegCommand(command, options = {}) {
	if (command !== "ffmpeg" && command !== "ffprobe") return command;
	const useCache = options.env === undefined && options.platform === undefined &&
		options.home === undefined && options.exists === undefined &&
		options.readdir === undefined && options.exec === undefined &&
		options.downloadWindowsZip === undefined;
	if (useCache && cachedPair && existsSync(cachedPair[command])) {
		return cachedPair[command];
	}
	const found = findFfmpegPair(options);
	if (found) {
		if (useCache) cachedPair = found;
		return found[command];
	}
	const ensured = await ensureFfmpeg(options);
	if (ensured.ok) return ensured[command];
	const error = new Error(`Could not find or install ${command}: ${ensured.reason}`);
	error.code = "ENOENT";
	error.autoInstallReason = ensured.reason;
	error.installHint = ensured.hint;
	throw error;
}
