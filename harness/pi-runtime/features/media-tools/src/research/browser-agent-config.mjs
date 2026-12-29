import { accessSync, constants as fsConstants, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
	DEFAULT_WORKER_TIER,
	EFFORTS,
	WORKER_TIERS,
	normalizeWorkerTier,
} from "../../../session-link/agent-allocation.mjs";
import { resolveUnifiedWorkerCandidates } from "./worker-models.mjs";

export const DEFAULT_EGO_THINKING = "medium";
const browserSkills = new Map([["aside", "aside"], ["ego-browser", "ego"]]);
export const BROWSER_SKILL_NAMES = Object.freeze([...browserSkills.keys()]);
export const VALID_BACKENDS = Object.freeze([...browserSkills.values()]);
export const VALID_THINKING_LEVELS = EFFORTS;
export const VALID_BROWSER_TIERS = WORKER_TIERS;
export const DEFAULT_BROWSER_TIER = DEFAULT_WORKER_TIER;

export function browserSkillSelector(env = process.env) {
	const { effectiveBackend } = readBrowserAgentSettings({ env });
	return name => {
		const owner = browserSkills.get(name.toLowerCase());
		return !owner || owner === effectiveBackend;
	};
}

export function inactiveBrowserCommand(command, env = process.env) {
	const name = command.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
	const owner = browserSkills.get(name);
	if (!owner) return false;
	const activeWorker = String(env?.RUBATO_BROWSER_WORKER ?? "").trim().toLowerCase();
	if (activeWorker && activeWorker === owner) return false;
	return !browserSkillSelector(env)(name);
}

export function normalizeBrowserTier(tier, fallback = DEFAULT_BROWSER_TIER) {
	return normalizeWorkerTier(tier, fallback);
}

export function resolveEgoCandidates({
	tier = DEFAULT_BROWSER_TIER,
	env = process.env,
	platform = process.platform,
	explicitModel,
	explicitEffort,
	allocation,
	connected,
	pools,
} = {}) {
	return resolveUnifiedWorkerCandidates({
		tier: normalizeBrowserTier(tier, DEFAULT_BROWSER_TIER),
		env,
		platform,
		explicitModel,
		explicitEffort,
		allocation,
		connected,
		pools,
	});
}

export function browserAgentConfigPath(env = process.env) {
	return env.RUBATO_BROWSER_AGENT_CONFIG
		?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "browser-agent.json");
}

export function asideSupportedOnPlatform(platform = process.platform) {
	void platform;
	return true;
}

export function defaultBackendForPlatform(platform = process.platform) {
	void platform;
	return "ego";
}

export function asideCliSearchDirs({ platform = process.platform, env = process.env } = {}) {
	const home = env.HOME ?? env.USERPROFILE ?? homedir();
	const dirs = [];
	if (platform === "win32") {
		const installDir = typeof env.ASIDE_CLI_INSTALL_DIR === "string" ? env.ASIDE_CLI_INSTALL_DIR.trim() : "";
		if (installDir) {
			dirs.push(join(installDir, "current"), installDir);
		}
		const localAppData = (typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim())
			? env.LOCALAPPDATA.trim()
			: (home ? join(home, "AppData", "Local") : "");
		if (localAppData) {
			dirs.push(join(localAppData, "Aside", "CLI", "current"), join(localAppData, "Aside", "CLI"));
		}
	}
	if (home) {
		dirs.push(join(home, ".local", "bin"));
	}
	return [...new Set(dirs)];
}

export function detectBrowsers({ platform = process.platform, env = process.env } = {}) {
	const windows = platform === "win32";
	const dirs = (env.PATH ?? env.Path ?? "").split(windows ? ";" : ":").filter(Boolean);
	const installed = (name, extra = []) => [...extra, ...dirs].some(dir => {
		try {
			accessSync(join(dir, windows ? `${name}.exe` : name), windows ? fsConstants.F_OK : fsConstants.X_OK);
			return true;
		} catch { return false; }
	});
	const local = join(env.HOME ?? env.USERPROFILE ?? homedir(), ".local", "bin");
	return { aside: installed("aside", asideCliSearchDirs({ platform, env })), ego: installed("ego-browser", [local]) };
}

export function needsBrowserPeer(settings, { platform = process.platform, env = process.env, installed } = {}) {
	if (settings.remotePeer) return true;
	if (platform !== "linux") return false;
	const local = installed ?? detectBrowsers({ platform, env });
	return !local.ego && !local.aside;
}

function validPeer(value) {
	return typeof value === "string" && /^[\w.@:-]{1,512}$/.test(value);
}

function readRaw(configPath) {
	let text;
	try {
		text = readFileSync(configPath, "utf8");
	} catch (error) {
		if (error?.code === "ENOENT") return { config: null, error: null };
		return { config: null, error: "unreadable" };
	}
	try {
		const parsed = JSON.parse(text);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			return { config: null, error: "invalid" };
		}
		return { config: parsed, error: null };
	} catch {
		return { config: null, error: "invalid" };
	}
}

export function readBrowserAgentSettings({
	configPath,
	platform = process.platform,
	env = process.env,
} = {}) {
	const resolvedPath = configPath ?? browserAgentConfigPath(env);
	const asideSupported = asideSupportedOnPlatform(platform);
	const defaultBackend = defaultBackendForPlatform(platform);
	const { config, error } = readRaw(resolvedPath);

	const savedBackend = typeof config?.backend === "string" && VALID_BACKENDS.includes(config.backend)
		? config.backend
		: null;
	const backend = savedBackend ?? defaultBackend;
	const effectiveBackend = !asideSupported && backend === "aside" ? "ego" : backend;

	return {
		backend: effectiveBackend,
		savedBackend,
		remotePeer: validPeer(config?.remotePeer) ? config.remotePeer : null,
		effectiveBackend,
		defaultBackend,
		asideSupported,
		configPath: resolvedPath,
		configError: config?.remotePeer != null && !validPeer(config.remotePeer) ? "invalid-peer" : error,
	};
}

export class BrowserAgentSettingsError extends Error {
	constructor(code, message, field = undefined, status = 400) {
		super(message);
		this.code = code;
		this.field = field;
		this.status = status;
	}
}

export function writeBrowserAgentSettings(patch, {
	configPath,
	platform = process.platform,
	env = process.env,
} = {}) {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
		throw new BrowserAgentSettingsError("invalid-payload", "Settings patch must be an object.");
	}
	const resolvedPath = configPath ?? browserAgentConfigPath(env);
	const current = readBrowserAgentSettings({ configPath: resolvedPath, platform, env });

	let nextBackend = current.savedBackend;
	if (patch.backend !== undefined) {
		if (patch.backend === null || patch.backend === "") {
			nextBackend = null;
		} else if (typeof patch.backend === "string" && VALID_BACKENDS.includes(patch.backend)) {
			nextBackend = patch.backend;
		} else {
			throw new BrowserAgentSettingsError("invalid-backend", `Backend must be one of: ${VALID_BACKENDS.join(", ")}.`, "backend");
		}
	}

	const payload = nextBackend ? { backend: nextBackend } : {};

	const peer = patch.remotePeer === undefined ? current.remotePeer : patch.remotePeer;
	if ((patch.remotePeer === undefined && current.configError === "invalid-peer") || (peer !== null && !validPeer(peer))) {
		throw new BrowserAgentSettingsError("invalid-peer", "remotePeer must be a linked environment ID or null.", "remotePeer");
	}
	if (peer) payload.remotePeer = peer;

	mkdirSync(dirname(resolvedPath), { recursive: true, mode: 0o700 });
	const tmpPath = `${resolvedPath}.${randomUUID()}.tmp`;
	writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
	renameSync(tmpPath, resolvedPath);

	return readBrowserAgentSettings({ configPath: resolvedPath, platform, env });
}

/**
 * When Rubato runs inside packaged Electron (ELECTRON_RUN_AS_NODE=1), spawning detached
 * background workers (ego-browser-run, cua-worker-run, gemini-task-run, or their child pi)
 * on process.execPath (/Applications/Rubato.app/Contents/MacOS/Rubato) can register them in
 * macOS LaunchServices under app.rubato.t3 and block Squirrel ShipIt auto-updates.
 * Prefer a standalone system Node binary when available; otherwise fall back to process.execPath.
 */
export function resolveWorkerNode({
	env = process.env,
	execPath = process.execPath,
	isElectron = Boolean(process.versions?.electron),
	platform = process.platform,
	isExecutable,
} = {}) {
	if (!isElectron) return { command: execPath, stripElectronNode: false };
	const canExec = isExecutable ?? ((candidate) => {
		if (!candidate || candidate === execPath) return false;
		try { accessSync(candidate, fsConstants.X_OK); return true; } catch { return false; }
	});
	const binName = platform === "win32" ? "node.exe" : "node";
	const pathEntries = String(env?.PATH || "").split(delimiter).filter(Boolean).map((dir) => join(dir, binName));
	const candidates = [
		env?.RUBATO_NODE_BIN,
		...(platform === "darwin" ? ["/opt/homebrew/bin/node", "/usr/local/bin/node"] : []),
		...pathEntries,
	];
	for (const candidate of candidates) {
		if (candidate && candidate !== execPath && canExec(candidate)) {
			return { command: candidate, stripElectronNode: true };
		}
	}
	return { command: execPath, stripElectronNode: false };
}
