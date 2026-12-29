import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveCodexImageModel } from "./codex.js";

/**
 * Resolves direct API keys for OpenAI Images API and Gemini Nano Banana 3.
 *
 * Reads from `auth.json` first, then optional `~/.rubato/imagegen.json`, then process env.
 * Reading from `auth.json` / `imagegen.json` lets AGY ACP threads use Gemini API credits for
 * Nano Banana 3 even though AGY strips `GEMINI_API_KEY` from its own child env to protect the
 * Google AI Ultra subscription login.
 */

function trimmed(value) {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readJsonSafe(filePath) {
	if (!filePath || !existsSync(filePath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function extractApiKeyFromEntry(entry) {
	if (typeof entry === "string") return trimmed(entry);
	if (!entry || typeof entry !== "object") return undefined;
	if (trimmed(entry.key)) return trimmed(entry.key);
	if (Array.isArray(entry.slots)) {
		for (const slot of entry.slots) {
			if (!slot || typeof slot !== "object") continue;
			if (slot.disabled === true) continue;
			if (trimmed(slot.key)) return trimmed(slot.key);
		}
	}
	return undefined;
}

export function defaultAuthPath(env = process.env) {
	const agentDir = trimmed(env.PI_CODING_AGENT_DIR) ?? trimmed(env.RUBATO_PI_CODING_AGENT_DIR) ?? join(homedir(), ".rubato-pi", "agent");
	return join(agentDir, "auth.json");
}

export function defaultImageGenConfigPath(env = process.env) {
	return trimmed(env.RUBATO_IMAGEGEN_CONFIG) ?? join(homedir(), ".rubato", "imagegen.json");
}

export function defaultVoiceConfigPath(env = process.env) {
	return trimmed(env.RUBATO_VOICE_CONFIG) ?? join(homedir(), ".rubato", "voice.json");
}

export function defaultMemoryEnvPath(env = process.env) {
	const memoryRoot = trimmed(env.RUBATO_MEMORY_ROOT) ?? join(homedir(), ".rubato", "memory");
	return join(memoryRoot, "msearch-state", ".env");
}

export const VALID_DEFAULT_IMAGE_MODELS = Object.freeze(["gpt", "nano-banana-3"]);

function readDotEnvKey(filePath, keyName) {
	if (!filePath || !existsSync(filePath)) return undefined;
	try {
		const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
		const re = new RegExp(`^\\s*(?:export\\s+)?${keyName}\\s*=\\s*(.*)$`);
		for (const line of lines) {
			const match = re.exec(line);
			if (!match) continue;
			let raw = match[1].trim();
			if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
				raw = raw.slice(1, -1);
			}
			const value = trimmed(raw);
			if (value) return value;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function readAuthJsonKey(providerIds, { env = process.env, authPath } = {}) {
	const target = authPath ?? defaultAuthPath(env);
	const data = readJsonSafe(target);
	if (!data) return undefined;
	for (const id of providerIds) {
		const key = extractApiKeyFromEntry(data[id]);
		if (key) return { key, source: `auth.json:${id}` };
	}
	return undefined;
}

function readImageGenConfigKey(fields, { env = process.env, configPath } = {}) {
	const target = configPath ?? defaultImageGenConfigPath(env);
	const data = readJsonSafe(target);
	if (!data) return undefined;
	for (const field of fields) {
		const key = trimmed(data[field]);
		if (key) return { key, source: `imagegen.json:${field}` };
	}
	return undefined;
}

export const OPENAI_KEY_REASON = "OpenAI API key is not configured. Save it in Settings > Models > Image generation (or via rubato_control images/save), or set OPENAI_API_KEY.";
export const GEMINI_KEY_REASON = "Gemini API key is not configured for Nano Banana 3. Save it in Settings > Models > Image generation (or via rubato_control images/save), or set GEMINI_API_KEY.";

export function previewSecret(secret) {
	const value = trimmed(secret);
	if (!value) return null;
	if (value.length <= 8) return `${value.slice(0, 2)}••••`;
	return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function resolveDefaultImageModel(options = {}) {
	const env = options.env ?? process.env;
	const target = options.configPath ?? defaultImageGenConfigPath(env);
	const data = readJsonSafe(target);
	const saved = trimmed(data?.defaultModel);
	return saved && VALID_DEFAULT_IMAGE_MODELS.includes(saved) ? saved : "gpt";
}

export function resolveOpenAiApiKey(options = {}) {
	const env = options.env ?? process.env;
	const fromConfig = readImageGenConfigKey(["openaiApiKey", "openai_api_key"], options);
	if (fromConfig) return { ok: true, apiKey: fromConfig.key, source: "settings" };
	const fromAuth = readAuthJsonKey(["openai"], options);
	if (fromAuth) return { ok: true, apiKey: fromAuth.key, source: "auth" };
	const voicePath = options.voiceConfigPath ?? defaultVoiceConfigPath(env);
	const voiceData = readJsonSafe(voicePath);
	const fromVoice = trimmed(voiceData?.openaiApiKey);
	if (fromVoice) return { ok: true, apiKey: fromVoice, source: "voice" };
	const memoryEnvPath = options.memoryEnvPath ?? defaultMemoryEnvPath(env);
	const fromMemory = readDotEnvKey(memoryEnvPath, "OPENAI_API_KEY");
	if (fromMemory) return { ok: true, apiKey: fromMemory, source: "memory" };
	const fromEnv = trimmed(env.OPENAI_API_KEY);
	if (fromEnv) return { ok: true, apiKey: fromEnv, source: "environment" };
	return { ok: false, reason: OPENAI_KEY_REASON };
}

export function resolveGeminiApiKey(options = {}) {
	const env = options.env ?? process.env;
	const fromConfig = readImageGenConfigKey(["geminiApiKey", "gemini_api_key", "googleApiKey"], options);
	if (fromConfig) return { ok: true, apiKey: fromConfig.key, source: "settings" };
	const fromAuth = readAuthJsonKey(["google", "gemini"], options);
	if (fromAuth) return { ok: true, apiKey: fromAuth.key, source: "auth" };
	const fromGeminiEnv = trimmed(env.GEMINI_API_KEY);
	if (fromGeminiEnv) return { ok: true, apiKey: fromGeminiEnv, source: "environment" };
	const fromGoogleEnv = trimmed(env.GOOGLE_API_KEY);
	if (fromGoogleEnv) return { ok: true, apiKey: fromGoogleEnv, source: "environment" };
	return { ok: false, reason: GEMINI_KEY_REASON };
}

/** Safe status snapshot (never exposes raw API keys). */
export function imageGenSettingsStatus(options = {}) {
	const env = options.env ?? process.env;
	const configPath = options.configPath ?? defaultImageGenConfigPath(env);
	const openai = resolveOpenAiApiKey(options);
	const gemini = resolveGeminiApiKey(options);
	const authData = readJsonSafe(options.authPath ?? defaultAuthPath(env));
	const codexEntry = authData?.["openai-codex"];
	const codexReady = Boolean(
		codexEntry && (
			trimmed(codexEntry.access) ||
			(Array.isArray(codexEntry.slots) && codexEntry.slots.some((slot) => slot && slot.disabled !== true && trimmed(slot.access)))
		),
	);
	return {
		configPath,
		defaultModel: resolveDefaultImageModel(options),
		openaiApiKey: {
			configured: openai.ok,
			source: openai.ok ? openai.source : null,
			preview: openai.ok ? previewSecret(openai.apiKey) : null,
		},
		geminiApiKey: {
			configured: gemini.ok,
			source: gemini.ok ? gemini.source : null,
			preview: gemini.ok ? previewSecret(gemini.apiKey) : null,
		},
		codexFallbackReady: codexReady,
	};
}

/** Updates `~/.rubato/imagegen.json` atomically with 0600 permissions. Pass `null` to clear a saved key. */
export function updateImageGenSettings(patch = {}, options = {}) {
	const env = options.env ?? process.env;
	const configPath = options.configPath ?? defaultImageGenConfigPath(env);
	const existing = readJsonSafe(configPath) ?? {};
	const next = { ...existing };

	if (patch.defaultModel !== undefined) {
		if (patch.defaultModel === null) {
			delete next.defaultModel;
		} else if (typeof patch.defaultModel === "string" && VALID_DEFAULT_IMAGE_MODELS.includes(patch.defaultModel)) {
			next.defaultModel = patch.defaultModel;
		} else {
			throw new Error(`Invalid defaultModel "${patch.defaultModel}". Expected one of: ${VALID_DEFAULT_IMAGE_MODELS.join(", ")}.`);
		}
	}

	if (patch.openaiApiKey !== undefined) {
		if (patch.openaiApiKey === null || (typeof patch.openaiApiKey === "string" && patch.openaiApiKey.trim() === "")) {
			delete next.openaiApiKey;
			delete next.openai_api_key;
		} else if (typeof patch.openaiApiKey === "string") {
			next.openaiApiKey = patch.openaiApiKey.trim();
			delete next.openai_api_key;
		} else {
			throw new Error("openaiApiKey must be a string or null.");
		}
	}

	if (patch.geminiApiKey !== undefined) {
		if (patch.geminiApiKey === null || (typeof patch.geminiApiKey === "string" && patch.geminiApiKey.trim() === "")) {
			delete next.geminiApiKey;
			delete next.gemini_api_key;
			delete next.googleApiKey;
		} else if (typeof patch.geminiApiKey === "string") {
			next.geminiApiKey = patch.geminiApiKey.trim();
			delete next.gemini_api_key;
			delete next.googleApiKey;
		} else {
			throw new Error("geminiApiKey must be a string or null.");
		}
	}

	mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
	const tmpPath = join(dirname(configPath), `.imagegen.json.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
	writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmpPath, configPath);
	return imageGenSettingsStatus(options);
}

/** True when at least one image generation credential (OpenAI API, Gemini API, or Codex OAuth) is available. */
export function hasAnyImageCredential(registry, options = {}) {
	return resolveOpenAiApiKey(options).ok || resolveGeminiApiKey(options).ok || resolveCodexImageModel(registry).ok;
}
