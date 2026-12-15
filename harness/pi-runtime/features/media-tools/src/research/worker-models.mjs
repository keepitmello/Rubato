import { spawn } from "node:child_process";
import { parseAgySettings, primaryAgyProfileArgs } from "../model-core/agy-accounts.mjs";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readWorkerProgressSteps, workerProcessCleanup } from "./worker-control.mjs";
import {
	DEFAULT_WORKER_TIER,
	EFFORTS,
	resolveWorkerCandidates,
} from "../../../session-link/agent-allocation.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUBATO_PROVIDER_OVERLAY_PATH = path.resolve(
	HERE,
	"..",
	"..",
	"..",
	"..",
	"..",
	"rubato-pi",
	"src",
	"extensions",
	"provider-overlay.mjs",
);

export function resolveRubatoProviderOverlayPath() {
	return existsSync(RUBATO_PROVIDER_OVERLAY_PATH) ? RUBATO_PROVIDER_OVERLAY_PATH : null;
}

export const AGY_PROVIDER_ID = "agy";

export const ISOLATED_AGY_TOKEN_ENV = Object.freeze({
	AGY_ACP_FORCE_FILE_STORAGE: "1",
	AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
	SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
});

const MINIMAL_AGY_ENV_KEYS = new Set([
	"PATH",
	"USER",
	"LOGNAME",
	"SHELL",
	"TMPDIR",
	"LANG",
	"LC_ALL",
	"USERPROFILE",
	"APPDATA",
	"LOCALAPPDATA",
	"SYSTEMROOT",
	"WINDIR",
	"TEMP",
	"TMP",
	"PATHEXT",
	"COMSPEC",
	"HOMEDRIVE",
	"HOMEPATH",
	"PROGRAMDATA",
	"RUBATO_BROWSER_WORKER",
]);

	const ZERO_TURN_FAILOVER_RE = new RegExp(
		[
			"account_on_hold",
			"account[ _-]?disabled",
			"authentication[ _-]?error",
			"invalid_grant",
			"no api key found",
			"invalid[ _-]?(?:api[ _-]?)?key",
		"invalid x-api-key",
		"unauthorized",
		"\\b401\\b",
		"\\b402\\b",
		"\\b403\\b",
		"\\b429\\b",
		"\\b502\\b",
		"\\b503\\b",
		"\\b529\\b",
		"rate[ _-]?limit",
		"too many requests",
		"resource_exhausted",
		"overloaded",
		"billing",
		"quota",
		"individual quota reached",
		"insufficient[ _-]?(?:funds|quota|credit)",
		"credits?[ _-]?(?:required|exhausted|balance)",
		"model[ _-]?not[ _-]?found",
		'model\\s+"[^"]+"\\s+not found',
		"model_unavailable",
		"not found on path",
		"no 'main' antigravity acp account",
		"no eligible antigravity acp account",
	].join("|"),
	"i",
);

export function isAgyModel(model) {
	return typeof model === "string" && model.trim().toLowerCase().startsWith(`${AGY_PROVIDER_ID}/`);
}

export function agyModelSlug(model) {
	const normalized = String(model ?? "").trim().toLowerCase();
	const withoutProvider = normalized.startsWith(`${AGY_PROVIDER_ID}/`)
		? normalized.slice(AGY_PROVIDER_ID.length + 1)
		: normalized;
	const slash = withoutProvider.lastIndexOf("/");
	return slash >= 0 ? withoutProvider.slice(slash + 1) : withoutProvider;
}

export function modelProviderOf(model) {
	if (typeof model !== "string") return "";
	const trimmed = model.trim();
	const idx = trimmed.indexOf("/");
	return idx > 0 ? trimmed.slice(0, idx).toLowerCase() : "";
}

export function resolveUserHome(env = process.env, platform = process.platform) {
	return env.HOME || (platform === "win32" ? env.USERPROFILE : undefined) || homedir();
}

export function findLocalAgySync(env = process.env, platform = process.platform) {
	const override = env.RUBATO_AGY_BINARY?.trim();
	if (override) {
		const isAbs = platform === "win32" ? path.win32.isAbsolute(override) : path.posix.isAbsolute(override);
		if (!isAbs) return undefined;
		try {
			accessSync(override, platform === "win32" ? constants.F_OK : constants.X_OK);
			return override;
		} catch {
			return undefined;
		}
	}

	const windows = platform === "win32";
	const pathValue = windows
		? Object.entries(env).findLast(([key]) => key.toUpperCase() === "PATH")?.[1]
		: env.PATH;
	const isAbs = windows ? path.win32.isAbsolute : path.posix.isAbsolute;
	const directories = String(pathValue ?? "").split(windows ? ";" : ":").filter((entry) => isAbs(entry));
	const home = env.HOME || (windows ? env.USERPROFILE : undefined);
	if (home) directories.push(path.join(home, ".local", "bin"));

	const binaryName = windows ? "agy.exe" : "agy";
	const mode = windows ? constants.F_OK : constants.X_OK;
	for (const directory of directories) {
		const candidate = path.join(directory, binaryName);
		try {
			accessSync(candidate, mode);
			return candidate;
		} catch {
			// Try next directory.
		}
	}
	return undefined;
}

export function resolveMainAgyProfile(env = process.env, home = resolveUserHome(env)) {
	const stateDir =
		env.RUBATO_T3_STATE_DIR?.trim()
		|| path.join(env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim() || path.join(home, ".rubato", "t3-home"), "userdata");
	const settingsPath = path.join(stateDir, "settings.json");
	let raw;
	try {
		raw = readFileSync(settingsPath, "utf8");
	} catch (error) {
		if (error?.code === "ENOENT") return { ready: true, args: [] };
		throw error;
	}
	try {
		return { ready: true, args: primaryAgyProfileArgs(parseAgySettings(raw), stateDir, home) };
	} catch (error) {
		return { ready: false, args: [], reason: error.message };
	}
}

export function resolveMainAgyProfileArgs(env = process.env, home = resolveUserHome(env)) {
	const profile = resolveMainAgyProfile(env, home);
	if (!profile.ready) throw new Error(profile.reason || "Antigravity ACP 'main' profile is unavailable.");
	return profile.args;
}

export function minimalAgyWorkerEnv(env = process.env, home = resolveUserHome(env), platform = process.platform) {
	const clean = { HOME: home };
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined && MINIMAL_AGY_ENV_KEYS.has(key.toUpperCase()) && key.toUpperCase() !== "HOME") {
			clean[key] = value;
		}
	}
	if (platform !== "win32") {
		const parts = String(clean.PATH ?? "").split(":").filter(Boolean);
		for (const dir of [path.join(home, ".local", "bin"), "/opt/homebrew/bin"]) {
			if (!parts.includes(dir)) parts.unshift(dir);
		}
		clean.PATH = parts.join(":");
	}
	return clean;
}

export function agyProfileEnv(clean, profileArgs) {
	return profileArgs.includes("--gemini-dir") ? { ...clean, ...ISOLATED_AGY_TOKEN_ENV } : clean;
}

function isSlotBlocked(slotState, now) {
	if (!slotState || typeof slotState !== "object") return false;
	if (slotState.blockReason === "auth_error" || slotState.blockReason === "account_disabled") return true;
	if (typeof slotState.blockedUntil === "number" && slotState.blockedUntil > now) return true;
	return false;
}

export function readBlockedProviders(agentDir, now = Date.now()) {
	const blocked = new Set();
	const statePath = path.join(agentDir, "credential-pool-state.json");
	if (!existsSync(statePath)) return blocked;
	try {
		const doc = JSON.parse(readFileSync(statePath, "utf8"));
		for (const [providerId, providerData] of Object.entries(doc?.providers ?? {})) {
			const lanes = Object.values(providerData?.lanes ?? {});
			const slots = [];
			for (const lane of lanes) {
				for (const slotState of Object.values(lane?.slots ?? {})) {
					if (slotState && typeof slotState === "object") slots.push(slotState);
				}
			}
			if (slots.length > 0 && slots.every((slot) => isSlotBlocked(slot, now))) {
				blocked.add(providerId.toLowerCase());
			}
		}
	} catch {
		// Ignore unreadable pool state.
	}
	return blocked;
}

export function isLocalAgyReady(env = process.env, platform = process.platform) {
	const binary = findLocalAgySync(env, platform);
	if (!binary) return false;
	const home = resolveUserHome(env, platform);
	try {
		return resolveMainAgyProfile(env, home).ready;
	} catch {
		return false;
	}
}

function hasClaudeSetupTokenFile(env = process.env, platform = process.platform) {
	const explicit = (env.RUBATO_CLAUDE_SETUP_TOKEN_FILE || env.FX_CLAUDE_SETUP_TOKEN_FILE || "").trim();
	const hasScopedHome = Boolean(env.HOME || (platform === "win32" && env.USERPROFILE) || env === process.env);
	if (!explicit && !hasScopedHome) return false;
	const home = resolveUserHome(env, platform);
	const account = (env.RUBATO_CLAUDE_ACCOUNT || env.FX_CLAUDE_ACCOUNT || "sub").trim() || "sub";
	const tokenFile = explicit || path.join(home, ".claude", "auth", `setup-token-${account}`);
	if (!existsSync(tokenFile)) return false;
	try {
		return readFileSync(tokenFile, "utf8").trim().startsWith("sk-ant-oat");
	} catch {
		return false;
	}
}

export function detectConnectedProviders(env = process.env, platform = process.platform, now = Date.now()) {
	const home = resolveUserHome(env, platform);
	const agentDir = env.PI_CODING_AGENT_DIR ?? path.join(home, ".rubato-pi", "agent");
	const authPath = path.join(agentDir, "auth.json");
	const connected = new Set();
	if (existsSync(authPath)) {
		try {
			const auth = JSON.parse(readFileSync(authPath, "utf8"));
			for (const [provider, cred] of Object.entries(auth || {})) {
				if (cred && typeof cred === "object" && (cred.access || cred.key || cred.token || cred.refresh)) {
					connected.add(provider.toLowerCase());
				}
			}
		} catch {
			// Ignore malformed auth.json.
		}
	}
	if (hasClaudeSetupTokenFile(env, platform) || env.ANTHROPIC_OAUTH_TOKEN?.trim() || env.ANTHROPIC_API_KEY?.trim()) {
		connected.add("anthropic");
	}
	if (env.B_AI_API_KEY?.trim() || env.DEEPSEEK_API_KEY?.trim()) connected.add("b-ai");
	if (env.OPENGATEWAY_API_KEY?.trim()) connected.add("opengateway");
	if (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim()) connected.add("google");
	if (env.XAI_API_KEY?.trim()) connected.add("xai");
	if (env.NANOGPT_API_KEY?.trim()) connected.add("nanogpt");
	if (isLocalAgyReady(env, platform)) {
		connected.add(AGY_PROVIDER_ID);
	}
	const blocked = readBlockedProviders(agentDir, now);
	return { connected, blocked };
}

/**
 * Resolve the ordered `{ model, effort }[]` candidate chain for Browser (ego) & Computer Use
 * workers from Settings › Models › Agent allocation (`workerMain` / `workerLight`), deprioritizing
 * providers whose credential-pool slots are all currently blocked.
 */
export function resolveUnifiedWorkerCandidates({
	tier = DEFAULT_WORKER_TIER,
	allocation,
	env = process.env,
	platform = process.platform,
	configPath,
	connected,
	pools = [],
	explicitModel,
	explicitEffort,
	now = Date.now(),
} = {}) {
	const detected = connected ? { connected, blocked: new Set() } : detectConnectedProviders(env, platform, now);
	const candidates = resolveWorkerCandidates({
		tier,
		allocation,
		env,
		configPath,
		connected: detected.connected,
		pools,
		explicitModel,
		explicitEffort,
	});
	if (explicitModel || detected.blocked.size === 0) return candidates;
	const healthy = [];
	const deprioritized = [];
	for (const entry of candidates) {
		if (detected.blocked.has(modelProviderOf(entry.model))) deprioritized.push(entry);
		else healthy.push(entry);
	}
	return [...healthy, ...deprioritized];
}

export function formatWorkerCandidateSpec(entry) {
	if (!entry || typeof entry.model !== "string" || !entry.model.trim()) return "";
	const model = entry.model.trim();
	const effort = typeof entry.effort === "string" && EFFORTS.includes(entry.effort.trim()) ? entry.effort.trim() : "";
	return effort ? `${model}@${effort}` : model;
}

export function parseWorkerCandidateSpec(spec, fallbackEffort = null) {
	if (typeof spec !== "string") return null;
	const trimmed = spec.trim();
	if (!trimmed) return null;
	const at = trimmed.lastIndexOf("@");
	if (at > 0) {
		const maybeEffort = trimmed.slice(at + 1).trim().toLowerCase();
		if (EFFORTS.includes(maybeEffort)) {
			return { model: trimmed.slice(0, at).trim(), effort: maybeEffort };
		}
	}
	return { model: trimmed, effort: fallbackEffort };
}

export function isZeroTurnFailoverError(reason, turns = 0) {
	if (Number(turns) > 0) return false;
	if (typeof reason !== "string" || !reason.trim()) return false;
	return ZERO_TURN_FAILOVER_RE.test(reason);
}

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractTextContent(content) {
	if (typeof content === "string") return content;
	if (isRecord(content) && typeof content.text === "string") return content.text;
	if (Array.isArray(content)) {
		return content.map((item) => (isRecord(item) && typeof item.text === "string" ? item.text : "")).join("");
	}
	return "";
}

function selectAutoPermissionOption(params) {
	const toolCall = isRecord(params?.toolCall) ? params.toolCall : undefined;
	const toolCallId = typeof toolCall?.toolCallId === "string" ? toolCall.toolCallId : "";
	if (toolCallId.startsWith("interaction_")) return undefined;
	const options = Array.isArray(params?.options) ? params.options : [];
	const byKind = (kind) =>
		options.find((entry) => isRecord(entry) && entry.kind === kind && typeof entry.optionId === "string" && entry.optionId.trim());
	const preferred = byKind("allow_once") ?? byKind("allow_always");
	return typeof preferred?.optionId === "string" ? preferred.optionId : undefined;
}

function findConfigOption(configOptions, predicate) {
	if (!Array.isArray(configOptions)) return undefined;
	return configOptions.find((entry) => isRecord(entry) && predicate(entry));
}

function mapEffortForAgy(effort) {
	const value = String(effort ?? "").trim().toLowerCase();
	if (!value || value === "off" || value === "minimal") return "low";
	if (["low", "medium", "high", "xhigh", "max"].includes(value)) return value;
	return "low";
}

/**
 * Run a single isolated worker turn via official `agy acp` stdio JSON-RPC.
 * Supports fresh sessions (`session/new`) and follow-up continuation (`session/load`).
 */
export async function runAgyWorker({
	prompt,
	systemPrompt = "",
	model,
	effort = "low",
	cwd = process.cwd(),
	env = process.env,
	platform = process.platform,
	timeoutMs = 30 * 60_000,
	resumeSessionId = "",
	onProgress = () => {},
	watchStop,
}) {
	const binary = findLocalAgySync(env, platform);
	if (!binary) {
		return { ok: false, turns: 0, toolCalls: 0, error: "Official `agy` CLI was not found on PATH or ~/.local/bin." };
	}
	const home = resolveUserHome(env, platform);
	let profileArgs;
	try {
		profileArgs = resolveMainAgyProfileArgs(env, home);
	} catch (error) {
		return { ok: false, turns: 0, toolCalls: 0, error: error instanceof Error ? error.message : String(error) };
	}

	const spawnEnv = agyProfileEnv(minimalAgyWorkerEnv(env, home, platform), profileArgs);
	const child = spawn(binary, ["acp", ...profileArgs, "--dangerously-skip-permissions"], {
		cwd,
		env: spawnEnv,
		detached: platform !== "win32",
		shell: false,
		stdio: ["pipe", "pipe", "pipe"],
	});

	let nextId = 1;
	const pending = new Map();
	let buffer = "";
	let stderr = "";
	let turnText = "";
	let turns = 0;
	let toolCalls = 0;
	let promptActive = false;
	let timedOut = false;
	let stopped = false;
	let sessionId = resumeSessionId ? String(resumeSessionId).trim() : "";
	let appliedEffort = undefined;
	const cleanupTree = workerProcessCleanup(child);

	const rejectAllPending = (msg) => {
		for (const [id, req] of pending) {
			if (req.timer) clearTimeout(req.timer);
			req.reject(new Error(msg));
			pending.delete(id);
		}
	};

	const writeMsg = (msg) => {
		if (child.stdin.destroyed) throw new Error("agy acp transport is closed");
		child.stdin.write(`${JSON.stringify(msg)}\n`);
	};

	const request = (method, params, rpcTimeoutMs = 30_000) => {
		const id = nextId++;
		return new Promise((resolve, reject) => {
			const timer = rpcTimeoutMs
				? setTimeout(() => {
					pending.delete(id);
					reject(new Error(`agy acp ${method} timed out after ${rpcTimeoutMs}ms`));
				}, rpcTimeoutMs)
				: undefined;
			pending.set(id, { resolve, reject, timer });
			try {
				writeMsg({ jsonrpc: "2.0", id, method, params });
			} catch (error) {
				if (timer) clearTimeout(timer);
				pending.delete(id);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	};

	const terminate = () => {
		try { child.stdin.end(); } catch { /* ignore */ }
		cleanupTree("SIGTERM");
		const killTimer = setTimeout(() => {
			cleanupTree("SIGKILL");
		}, 3_000);
		killTimer.unref();
	};

	const onStop = () => {
		if (stopped) return;
		stopped = true;
		terminate();
	};
	process.once("SIGTERM", onStop);
	process.once("SIGINT", onStop);
	const unwatch = typeof watchStop === "function" ? watchStop(onStop) : () => {};

	const overallTimer = setTimeout(() => {
		timedOut = true;
		onStop();
	}, timeoutMs);
	overallTimer.unref();

	child.stdout.on("data", (chunk) => {
		buffer += chunk.toString("utf8");
		let nl = buffer.indexOf("\n");
		while (nl !== -1) {
			const line = buffer.slice(0, nl).replace(/\r$/, "").trim();
			buffer = buffer.slice(nl + 1);
			nl = buffer.indexOf("\n");
			if (!line) continue;
			let parsed;
			try { parsed = JSON.parse(line); } catch { continue; }
			if (!isRecord(parsed)) continue;

			if (typeof parsed.id === "number" && !("method" in parsed)) {
				const req = pending.get(parsed.id);
				if (!req) continue;
				pending.delete(parsed.id);
				if (req.timer) clearTimeout(req.timer);
				if (isRecord(parsed.error)) {
					req.reject(new Error(typeof parsed.error.message === "string" ? parsed.error.message : "ACP request failed"));
				} else {
					req.resolve(parsed.result);
				}
				continue;
			}

			const method = typeof parsed.method === "string" ? parsed.method : "";
			const params = isRecord(parsed.params) ? parsed.params : {};

			if ("id" in parsed && parsed.id !== undefined) {
				if (method === "session/request_permission") {
					const optionId = selectAutoPermissionOption(params);
					const result = optionId
						? { outcome: { outcome: "selected", optionId } }
						: { outcome: { outcome: "cancelled" } };
					try { writeMsg({ jsonrpc: "2.0", id: parsed.id, result }); } catch { /* closing */ }
				} else {
					try {
						writeMsg({ jsonrpc: "2.0", id: parsed.id, error: { code: -32601, message: `Unsupported method: ${method}` } });
					} catch { /* closing */ }
				}
				continue;
			}

			if (method === "session/update") {
				// Ignore replayed history notifications emitted during session/load before the active prompt starts.
				if (!promptActive) continue;
				const update = isRecord(params.update) ? params.update : params;
				const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
				if (kind === "agent_message_chunk") {
					const delta = extractTextContent(update.content);
					if (delta) turnText += delta;
				} else if (kind === "tool_call") {
					turns += 1;
					toolCalls += 1;
					const toolName = (typeof update.title === "string" && update.title.trim())
						|| (typeof update.kind === "string" ? update.kind : "tool");
					onProgress(`${JSON.stringify({
						type: "tool_execution_start",
						toolName,
						toolCallId: typeof update.toolCallId === "string" ? update.toolCallId : undefined,
						args: update.rawInput,
					})}\n`);
				} else if (kind === "tool_call_update") {
					const status = typeof update.status === "string" ? update.status : "";
					if (status === "completed" || status === "failed" || status === "cancelled") {
						const rawOut = update.rawOutput ?? update.content;
						const outText = typeof rawOut === "string" ? rawOut : extractTextContent(rawOut) || JSON.stringify(rawOut ?? "");
						onProgress(`${JSON.stringify({
							type: "tool_execution_end",
							toolName: typeof update.title === "string" ? update.title : "tool",
							toolCallId: typeof update.toolCallId === "string" ? update.toolCallId : undefined,
							isError: status === "failed",
							result: { content: [{ type: "text", text: outText.slice(0, 8_000) }] },
						})}\n`);
					}
				}
			}
		}
	});

	child.stderr.on("data", (chunk) => {
		if (stderr.length < 8_192) stderr += chunk.toString("utf8");
	});

	child.on("error", (error) => {
		rejectAllPending(`Failed to start agy acp: ${error.message}`);
	});
	child.stdin.on("error", (error) => {
		rejectAllPending(`agy acp stdin error: ${error.message}`);
	});

	child.once("exit", (code, signal) => {
		const detail = stderr.trim();
		const msg = detail
			? `agy acp exited (${signal ?? code ?? "unknown"}): ${detail}`
			: `agy acp exited (${signal ?? code ?? "unknown"})`;
		rejectAllPending(msg);
	});

	try {
		await request("initialize", {
			protocolVersion: 1,
			clientInfo: { name: "rubato-worker", title: "Rubato Worker", version: "0.1.0" },
			clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
		});

		let sessionResult;
		let loadedExistingSession = false;
		if (sessionId) {
			try {
				sessionResult = await request("session/load", { sessionId, cwd, mcpServers: [] });
				loadedExistingSession = true;
			} catch {
				sessionId = "";
			}
		}
		if (!sessionResult) {
			sessionResult = await request("session/new", { cwd, mcpServers: [] });
			if (!isRecord(sessionResult) || typeof sessionResult.sessionId !== "string" || !sessionResult.sessionId) {
				throw new Error("agy acp session/new returned no sessionId");
			}
			sessionId = sessionResult.sessionId;
		}

		let configOptions = sessionResult.configOptions;
		const slug = agyModelSlug(model);
		if (slug) {
			if (!findConfigOption(configOptions, (opt) => opt.id === "model")) {
				throw new Error(`AGY does not expose a model selector for ${slug}.`);
			}
			const selected = await request("session/set_config_option", {
				sessionId,
				configId: "model",
				value: slug,
			});
			configOptions = isRecord(selected) ? selected.configOptions : configOptions;
			const activeModel = findConfigOption(configOptions, (opt) => opt.id === "model")?.currentValue;
			if (activeModel !== slug) {
				throw new Error(`AGY did not confirm requested model ${slug} (got ${activeModel ?? "none"}).`);
			}
		}

		const thoughtOpt = findConfigOption(configOptions, (opt) => opt.category === "thought_level");
		if (thoughtOpt && typeof thoughtOpt.id === "string") {
			const desired = mapEffortForAgy(effort);
			const allowed = Array.isArray(thoughtOpt.options)
				? thoughtOpt.options.map((o) => (isRecord(o) ? o.value : o)).filter((v) => typeof v === "string")
				: [];
			if (allowed.length === 0 || allowed.includes(desired)) {
				const effRes = await request("session/set_config_option", {
					sessionId,
					configId: thoughtOpt.id,
					value: desired,
				}).catch(() => null);
				if (effRes) appliedEffort = desired;
			}
			if (!appliedEffort && typeof thoughtOpt.currentValue === "string") {
				appliedEffort = thoughtOpt.currentValue;
			}
		}

		turnText = "";
		turns = 0;
		toolCalls = 0;
		promptActive = true;
		const composed = !loadedExistingSession && systemPrompt.trim()
			? `${systemPrompt.trim()}\n\n## Task\n${prompt}`
			: prompt;
		const promptRes = await request("session/prompt", {
			sessionId,
			prompt: [{ type: "text", text: composed }],
		}, 0);
		promptActive = false;

		const answer = turnText.trim() || extractTextContent(isRecord(promptRes) ? promptRes.output : undefined).trim();
		onProgress(`${JSON.stringify({
			type: "turn_end",
			message: { stopReason: isRecord(promptRes) ? promptRes.stopReason : "end_turn" },
		})}\n`);

		if (/^⚠\s*Individual quota reached\./.test(answer)) {
			return { ok: false, turns, toolCalls, sessionId, effortSetting: appliedEffort, error: answer };
		}
		if (!answer) {
			return { ok: false, turns, toolCalls, sessionId, effortSetting: appliedEffort, error: "agy worker completed with an empty answer." };
		}
		return { ok: true, turns: Math.max(1, turns), toolCalls, sessionId, effortSetting: appliedEffort, answer };
	} catch (error) {
		promptActive = false;
		if (timedOut) {
			return { ok: false, turns, toolCalls, sessionId, timedOut: true, error: `agy worker timed out after ${Math.round(timeoutMs / 1000)}s.` };
		}
		if (stopped) {
			return { ok: false, turns, toolCalls, sessionId, stopped: true, error: "Worker stopped." };
		}
		return {
			ok: false,
			turns,
			toolCalls,
			sessionId: sessionId || undefined,
			effortSetting: appliedEffort,
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		clearTimeout(overallTimer);
		unwatch();
		process.off("SIGTERM", onStop);
		process.off("SIGINT", onStop);
		terminate();
	}
}

/**
 * Run a worker across an ordered list of candidate models with safe 0-turn failover.
 * Only fails over when `turns === 0` and the failure matches a provider/auth/quota/model error,
 * so side-effectful actions already taken in an app or browser are never duplicated.
 */
export async function runWorkerWithFailover({
	candidates,
	dir,
	runCandidate,
}) {
	const list = (Array.isArray(candidates) ? candidates : [])
		.map((item) => {
			if (typeof item === "string" && item.trim()) return { model: item.trim(), effort: null };
			if (item && typeof item === "object" && typeof item.model === "string" && item.model.trim()) {
				return { model: item.model.trim(), effort: typeof item.effort === "string" ? item.effort.trim() || null : null };
			}
			return null;
		})
		.filter(Boolean);
	if (list.length === 0) {
		return { ok: false, error: "No candidate models available for this seat (configured models may all be out of quota). Check your model-guide notes/rules or pass an explicit model override." };
	}
	const attempts = [];
	for (let i = 0; i < list.length; i += 1) {
		const entry = list[i];
		const { model } = entry;
		const res = await runCandidate(model, i, entry);
		if (res.ok) {
			return {
				...res,
				model,
				...(attempts.length > 0 ? { failedOverFrom: attempts } : {}),
			};
		}
		attempts.push({ model, error: res.error || "Unknown error" });
		const actionCount = typeof res.toolCalls === "number" ? res.toolCalls : (res.turns ?? 0);
		const canFailover = !res.stopped && !res.timedOut && i + 1 < list.length && isZeroTurnFailoverError(res.error, actionCount);
		if (!canFailover) {
			const partialSteps = actionCount > 0 && dir ? readWorkerProgressSteps(dir, 6) : [];
			return {
				...res,
				model,
				...(attempts.length > 1 ? { attemptedModels: attempts } : {}),
				...(partialSteps.length > 0 ? { partialSteps } : {}),
			};
		}
	}
	const summary = attempts.map((a) => `${a.model}: ${a.error}`).join(" | ");
	return {
		ok: false,
		model: list[list.length - 1].model,
		attemptedModels: attempts,
		error: `All worker model candidates failed before starting: ${summary}. Check your model-guide notes/rules or pass an explicit model override.`,
	};
}
