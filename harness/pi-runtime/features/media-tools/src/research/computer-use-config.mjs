import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	EFFORTS,
	WORKER_TIERS,
} from "../../../session-link/agent-allocation.mjs";
import { resolveUnifiedWorkerCandidates } from "./worker-models.mjs";

export const DEFAULT_COMPUTER_USE_THINKING = "medium";
export const VALID_THINKING_LEVELS = EFFORTS;
export const VALID_COMPUTER_USE_TIERS = WORKER_TIERS;
// Existing calls may still send either tier, but native desktop work uses one pool.
export const DEFAULT_COMPUTER_USE_TIER = "light";

export function computerUseSupportedOnPlatform(platform = process.platform) {
	return platform === "darwin" || platform === "win32";
}

export function resolveComputerUseCandidates({
	env = process.env,
	platform = process.platform,
	explicitModel,
	explicitEffort,
	allocation,
	connected,
	pools,
} = {}) {
	return resolveUnifiedWorkerCandidates({
		tier: DEFAULT_COMPUTER_USE_TIER,
		env,
		platform,
		explicitModel,
		explicitEffort,
		allocation,
		connected,
		pools,
	});
}

export function computerUseConfigPath(env = process.env) {
	return env.RUBATO_COMPUTER_USE_CONFIG
		?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "computer-use.json");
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

export function readComputerUseSettings({
	configPath,
	platform = process.platform,
	env = process.env,
} = {}) {
	const resolvedPath = configPath ?? computerUseConfigPath(env);
	const supported = computerUseSupportedOnPlatform(platform);
	const { error } = readRaw(resolvedPath);

	return {
		supported,
		configPath: resolvedPath,
		configError: error,
	};
}

export class ComputerUseSettingsError extends Error {
	constructor(code, message, field = undefined, status = 400) {
		super(message);
		this.code = code;
		this.field = field;
		this.status = status;
	}
}

export function buildWorkerEnv(baseEnv = process.env, platform = process.platform) {
	const env = { ...baseEnv, RUBATO_CONTEXT_MODE: "summary" };
	const home = env.HOME ?? env.USERPROFILE ?? homedir();
	if (!env.PI_CODING_AGENT_DIR) {
		env.PI_CODING_AGENT_DIR = join(home, ".rubato-pi", "agent");
	}
	if (platform !== "win32") {
		const localBin = join(home, ".local", "bin");
		const currentPath = env.PATH ?? "";
		if (!currentPath.split(":").includes(localBin)) {
			env.PATH = currentPath ? `${localBin}:${currentPath}` : localBin;
		}
	} else {
		const localAppData = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
		const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
		const current = env[pathKey] ?? "";
		const parts = current ? current.split(";").filter(Boolean) : [];
		const lower = new Set(parts.map((p) => p.toLowerCase()));
		const additions = [
			join(localAppData, "Programs", "Cua", "cua-driver", "bin"),
			join(home, ".cua-driver", "packages", "current"),
			join(localAppData, "cua-driver"),
			join(home, ".local", "bin"),
		].filter((p) => !lower.has(p.toLowerCase()));
		if (additions.length > 0) {
			env[pathKey] = [...additions, ...parts].join(";");
		}
	}
	return env;
}
