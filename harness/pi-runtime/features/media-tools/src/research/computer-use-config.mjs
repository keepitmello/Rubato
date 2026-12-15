import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_WORKER_TIER,
	EFFORTS,
	WORKER_TIERS,
	normalizeWorkerTier,
} from "../../../session-link/agent-allocation.mjs";
import { isAgyModel, resolveUnifiedWorkerCandidates } from "./worker-models.mjs";

export const DEFAULT_COMPUTER_USE_THINKING = "medium";
export const VALID_THINKING_LEVELS = EFFORTS;
export const VALID_COMPUTER_USE_TIERS = WORKER_TIERS;
export const DEFAULT_COMPUTER_USE_TIER = DEFAULT_WORKER_TIER;

export function normalizeComputerUseTier(tier, fallback = DEFAULT_COMPUTER_USE_TIER) {
	return normalizeWorkerTier(tier, fallback);
}

export function computerUseSupportedOnPlatform(platform = process.platform) {
	return platform === "darwin" || platform === "win32";
}

export function resolveComputerUseCandidates({
	tier = DEFAULT_COMPUTER_USE_TIER,
	env = process.env,
	platform = process.platform,
	explicitModel,
	explicitEffort,
	allocation,
	connected,
	pools,
} = {}) {
	if (isAgyModel(explicitModel)) throw new Error("Agy cannot enforce the desktop tool allowlist. Select a Pi provider.");
	return resolveUnifiedWorkerCandidates({
		tier: normalizeComputerUseTier(tier, DEFAULT_COMPUTER_USE_TIER),
		env,
		platform,
		explicitModel,
		explicitEffort,
		allocation,
		connected,
		pools,
	}).filter(({ model }) => !isAgyModel(model));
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
