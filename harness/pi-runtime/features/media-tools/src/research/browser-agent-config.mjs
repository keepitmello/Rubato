import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_EGO_MODEL = "xai/grok-4.7";
export const DEFAULT_EGO_THINKING = "low";
export const VALID_BACKENDS = Object.freeze(["aside", "ego"]);
export const VALID_THINKING_LEVELS = Object.freeze(["minimal", "low", "medium", "high"]);

export function browserAgentConfigPath(env = process.env) {
	return env.RUBATO_BROWSER_AGENT_CONFIG
		?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "browser-agent.json");
}

export function asideSupportedOnPlatform(platform = process.platform) {
	return platform !== "win32";
}

export function defaultBackendForPlatform(platform = process.platform) {
	return asideSupportedOnPlatform(platform) ? "aside" : "ego";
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

	const savedModel = typeof config?.egoModel === "string" && config.egoModel.trim()
		? config.egoModel.trim()
		: null;
	const savedThinking = typeof config?.egoThinking === "string" && VALID_THINKING_LEVELS.includes(config.egoThinking)
		? config.egoThinking
		: null;

	return {
		backend: effectiveBackend,
		savedBackend,
		effectiveBackend,
		defaultBackend,
		asideSupported,
		egoModel: savedModel ?? DEFAULT_EGO_MODEL,
		defaultEgoModel: DEFAULT_EGO_MODEL,
		egoThinking: savedThinking ?? DEFAULT_EGO_THINKING,
		defaultEgoThinking: DEFAULT_EGO_THINKING,
		configPath: resolvedPath,
		configError: error,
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
	const asideSupported = asideSupportedOnPlatform(platform);
	const current = readBrowserAgentSettings({ configPath: resolvedPath, platform, env });

	let nextBackend = current.effectiveBackend;
	if (patch.backend !== undefined) {
		if (typeof patch.backend !== "string" || !VALID_BACKENDS.includes(patch.backend)) {
			throw new BrowserAgentSettingsError("invalid-backend", `Backend must be one of: ${VALID_BACKENDS.join(", ")}.`, "backend");
		}
		if (patch.backend === "aside" && !asideSupported) {
			throw new BrowserAgentSettingsError("aside-unsupported", "Aside is only available on macOS.", "backend");
		}
		nextBackend = patch.backend;
	}

	let nextModel = current.egoModel;
	if (patch.egoModel !== undefined) {
		if (typeof patch.egoModel !== "string" || !patch.egoModel.trim()) {
			throw new BrowserAgentSettingsError("invalid-model", "Worker model must be a non-empty provider/model ID.", "egoModel");
		}
		nextModel = patch.egoModel.trim();
	}

	let nextThinking = current.egoThinking;
	if (patch.egoThinking !== undefined) {
		if (typeof patch.egoThinking !== "string" || !VALID_THINKING_LEVELS.includes(patch.egoThinking)) {
			throw new BrowserAgentSettingsError(
				"invalid-thinking",
				`Reasoning effort must be one of: ${VALID_THINKING_LEVELS.join(", ")}.`,
				"egoThinking",
			);
		}
		nextThinking = patch.egoThinking;
	}

	const payload = {
		backend: nextBackend,
		egoModel: nextModel,
		egoThinking: nextThinking,
	};
	mkdirSync(dirname(resolvedPath), { recursive: true, mode: 0o700 });
	const tmp = `${resolvedPath}.${randomUUID()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, resolvedPath);

	return readBrowserAgentSettings({ configPath: resolvedPath, platform, env });
}
