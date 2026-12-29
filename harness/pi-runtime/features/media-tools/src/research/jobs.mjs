import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
	realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { copyFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
	DEFAULT_BROWSER_TIER,
	DEFAULT_EGO_THINKING,
	asideCliSearchDirs,
	normalizeBrowserTier,
	readBrowserAgentSettings,
	resolveEgoCandidates,
	resolveWorkerNode,
} from "./browser-agent-config.mjs";
import { callPeerWorker, discoverWorker } from "./peer-worker.mjs";
import { bundleInputs, withWorkerInputs } from "./worker-inputs.mjs";
import { workers, BROWSER_AGENT, COMPUTER_USE, DEEP_RESEARCH, GEMINI_TASK } from "./worker-capabilities.mjs";
export { BROWSER_AGENT, COMPUTER_USE, DEEP_RESEARCH, GEMINI_TASK };
import { activeAside, stopOwnedAside } from "./aside-session.mjs";
import { importHarnessModule } from "../harness-root.mjs";
let cachedNotifyBrowserMirror;
async function notifyBrowserMirror(...args) {
	if (cachedNotifyBrowserMirror === undefined) {
		try {
			const mod = await importHarnessModule("t3-integration/src/device-client.mjs");
			cachedNotifyBrowserMirror = typeof mod?.notifyBrowserMirror === "function" ? mod.notifyBrowserMirror : null;
		} catch {
			cachedNotifyBrowserMirror = null;
		}
	}
	return cachedNotifyBrowserMirror ? cachedNotifyBrowserMirror(...args) : undefined;
}
let cachedQuotaLoader;
async function defaultReadWorkerPools(env = process.env) {
	if (cachedQuotaLoader === undefined) {
		try {
			const [quotaMod, usageMod] = await Promise.all([
				importHarnessModule("companion/quota.mjs", { env }),
				importHarnessModule("scripts/rubato-usage.mjs", { env }),
			]);
			cachedQuotaLoader = typeof quotaMod?.readQuotaLine === "function" && typeof usageMod?.leadPoolStates === "function"
				? { readQuotaLine: quotaMod.readQuotaLine, leadPoolStates: usageMod.leadPoolStates }
				: null;
		} catch {
			cachedQuotaLoader = null;
		}
	}
	if (!cachedQuotaLoader) return [];
	try {
		let usage = cachedQuotaLoader.readQuotaLine.lastUsage?.() ?? null;
		if (!usage) {
			let timer;
			try {
				await Promise.race([
					cachedQuotaLoader.readQuotaLine({ env }).catch(() => ""),
					new Promise((resolveTimer) => {
						timer = setTimeout(resolveTimer, 150);
						timer.unref?.();
					}),
				]);
			} finally {
				clearTimeout(timer);
			}
			usage = cachedQuotaLoader.readQuotaLine.lastUsage?.() ?? null;
		}
		return usage ? cachedQuotaLoader.leadPoolStates(usage) : [];
	} catch {
		return [];
	}
}
import {
	DEFAULT_COMPUTER_USE_THINKING,
	DEFAULT_COMPUTER_USE_TIER,
	computerUseSupportedOnPlatform,
	resolveComputerUseCandidates,
} from "./computer-use-config.mjs";
import { formatWorkerCandidateSpec, isAgyModel } from "./worker-models.mjs";
import { processIdentity } from "./desktop-process.mjs";
import { cancelInlineDesktop, parseAsideStderrToProgress, piHistory, stopWorker, workerError, workerFiles } from "./worker-control.mjs";

export const WORKER_STOP = "worker_stop";
export const DEEP_RESEARCH_RUNNER = fileURLToPath(new URL("./deep-research-run.mjs", import.meta.url));
export const GEMINI_TASK_RUNNER = fileURLToPath(new URL("./gemini-task-run.mjs", import.meta.url));
export const EGO_BROWSER_RUNNER = fileURLToPath(new URL("./ego-browser-run.mjs", import.meta.url));
export const CUA_WORKER_RUNNER = fileURLToPath(new URL("./cua-worker-run.mjs", import.meta.url));
// Jobs saved before the rename still finish and report under the current name.
const RENAMED = { web_agent: BROWSER_AGENT };
export const RESEARCH_COMPLETION = "rubato:research-completion";
export const researchArtifacts = (sessionFile) => join(`${sessionFile.replace(/\.jsonl$/, "")}-artifacts`, "research");
// A session with no saved transcript has nowhere to deliver a result later, so its jobs
// keep their files here and the tool call waits for the result instead.
export const inlineResearchRoot = () => join(homedir(), ".rubato", "research", "inline");


const recoverableOutpost = new Set(["submitted_pending", "submit_unknown", "submitted_response_unavailable"]);
const isId = (id) => typeof id === "string" && /^[\w-]{8,80}$/.test(id);
const text = (path) => {
	try { return readFileSync(path, "utf8"); }
	catch (error) { if (error.code === "ENOENT") return ""; throw error; }
};
const json = (path) => {
	try { return JSON.parse(text(path)); }
	catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
};
function save(path, value) {
	const tmp = `${path}.${randomUUID()}.tmp`;
	writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
	renameSync(tmp, path);
}

function file(cwd, value) {
	const path = realpathSync(resolve(cwd, value));
	if (!statSync(path).isFile()) throw new Error(`Not a regular file: ${value}`);
	return path;
}
const opt = (name, value) => value ? [`--${name}=${value}`] : [];

function inResearchRoot(root, path) {
	try {
		const child = relative(realpathSync(root), realpathSync(path));
		return !!child && !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
	} catch { return false; }
}

function readContinueContext(run, continueId, expectedBackend) {
	if (typeof continueId !== "string" || !isId(continueId.trim())) return null;
	const prevDir = join(dirname(run), continueId.trim());
	if (!inResearchRoot(dirname(run), workerFiles(prevDir).result)) return null;
	const prevResult = json(workerFiles(prevDir).result);
	// Never attach to a still-running worker or a worker of a different backend.
	if (!prevResult || typeof prevResult !== "object") return null;
	if (prevResult.backend !== expectedBackend) return null;
	if (expectedBackend === "cua" && (prevResult.delivery_uncertain || prevResult.code === "delivery_uncertain" || existsSync(join(prevDir, "desktop-pending")))) {
		throw new Error("delivery_uncertain: verify the desktop before starting a new task; do not replay this job.");
	}
	const prevSessionFile = workerFiles(prevDir).session;
	if (prevResult.ok !== true || typeof prevResult.model !== "string" || !prevResult.model.trim()) return null;
	const model = prevResult.model.trim();
	if (isAgyModel(model)) {
		const agySessionId = typeof prevResult.agySessionId === "string" && prevResult.agySessionId.trim();
		return agySessionId ? { model, agySessionId } : null;
	}
	const history = prevResult.sessionFile || prevSessionFile;
	if (!inResearchRoot(dirname(run), history) || basename(history) !== basename(prevSessionFile)) return null;
	const text = piHistory(history);
	if (!text) return null;
	// Branch the transcript so a failed follow-up cannot corrupt the verified parent.
	const sessionFile = workerFiles(run).session;
	writeFileSync(sessionFile, text, { flag: "wx", mode: 0o600 });
	return { model, sessionFile };
}

function continuationCandidates(resumed, baseCandidates, explicitModel, explicitEffort) {
	if (resumed && explicitModel && explicitModel !== resumed.model) throw new Error("Cannot continue with another model; use the original provider history.");
	return resumed
		? [{ model: resumed.model, effort: explicitEffort ?? baseCandidates.find(c => c.model === resumed.model)?.effort ?? null }]
		: baseCandidates;
}

const exec = promisify(execFile);
async function packEvidence(run, attachments) {
	if (!attachments.length) return [];
	const archive = join(run, "evidence.zip");
	if (attachments.length === 1 && /\.zip$/i.test(attachments[0])) {
		await copyFile(attachments[0], archive);
		return [archive];
	}
	const staging = join(run, "evidence-input");
	mkdirSync(staging, { mode: 0o700 });
	try {
		const names = [];
		for (const [i, source] of attachments.entries()) {
			const name = `${i + 1}-${basename(source)}`;
			await copyFile(source, join(staging, name));
			names.push(name);
		}
		await exec("zip", ["-q", archive, "--", ...names], { cwd: staging, timeout: 60_000 });
		return [archive];
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

async function asideSession(command, job, id, workerHost) {
	const { stdout } = await exec("aside", ["session", command, "--json", ...job.target, ...(id ? [id] : [])], {
		cwd: job.cwd, env: workerEnv("aside", workerHost), timeout: 5_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
	});
	return JSON.parse(stdout);
}

export async function prepareResearch(name, params, cwd, run, options = {}) {
	const readPools = typeof options.readPools === "function" ? options.readPools : defaultReadWorkerPools;
	if (name === BROWSER_AGENT) {
		const prompt = params.prompt.trim();
		if (!prompt) throw new Error("A browser task is required.");
		const backend = options.browserBackend ?? readBrowserAgentSettings().effectiveBackend;
		const tier = normalizeBrowserTier(params.tier, DEFAULT_BROWSER_TIER);
		if (backend === "ego") {
			const resumed = readContinueContext(run, params.continue_id, "ego");
			if (typeof params.continue_id === "string" && params.continue_id.trim() && !resumed) {
				throw new Error(`Cannot continue browser_agent worker "${params.continue_id.trim()}": finished ego worker session not found.`);
			}
			const promptFile = join(run, "prompt.md");
			writeFileSync(promptFile, prompt, { mode: 0o600 });
			writeFileSync(workerFiles(run).progress, "", { mode: 0o600 });
			const explicitModel = typeof params.model === "string" && params.model.trim() ? params.model.trim() : "";
			const explicitEffort = typeof params.effort === "string" && params.effort.trim() ? params.effort.trim() : undefined;
			const pools = explicitModel ? [] : await Promise.resolve(readPools()).catch(() => []);
			const baseCandidates = resolveEgoCandidates({
				tier,
				pools,
				explicitModel: explicitModel || undefined,
				explicitEffort,
			});
			const candidates = continuationCandidates(resumed, baseCandidates, explicitModel, explicitEffort);
			const model = candidates[0]?.model || undefined;
			const effort = candidates[0]?.effort || explicitEffort || DEFAULT_EGO_THINKING;
			const fallbackModels = !explicitModel && candidates.length > 1
				? candidates.slice(1).map(formatWorkerCandidateSpec).filter(Boolean).join(",")
				: "";
			const workerNode = resolveWorkerNode();
			return {
				command: workerNode.command,
				stripElectronNode: workerNode.stripElectronNode,
				args: [
					EGO_BROWSER_RUNNER,
					"--prompt-file", promptFile,
					"--tier", tier,
					...opt("model", model),
					...opt("fallback-models", fallbackModels),
					...opt("session-file", resumed?.sessionFile),
					...opt("agy-session-id", resumed?.agySessionId),
					...opt("effort", effort),
				],
				recovery: { backend: "ego", tier, model, effort },
			};
		}
		const target = [...opt("account", params.account), ...opt("host", params.host)];
		if (["openai/gpt-5.6-sol", "cursor/gpt-5.6-sol"].includes(params.model)) {
			throw new Error("That model is not available on the configured Aside account.");
		}
		if (typeof params.continue_id === "string" && params.continue_id.trim()) {
			throw new Error("continue_id is only supported on the ego browser worker backend, not Aside.");
		}
		writeFileSync(workerFiles(run).progress, "", { mode: 0o600 });
		const asideEffort = params.effort || undefined;
		const asideTitle = `Rubato-${basename(run)}`;
		return {
			command: "aside",
			args: ["exec", "--json", "--timeout=45m", `--title=${asideTitle}`, ...target,
				...opt("profile", params.profile), ...opt("effort", asideEffort),
				...opt("model", params.model), "--", prompt],
			recovery: { backend: "aside", tier, target, asideTitle, ...(params.profile && { asideProfile: params.profile }) },
		};
	}
	if (name === COMPUTER_USE) {
		if (!computerUseSupportedOnPlatform(options.platform)) {
			throw new Error("computer_use is only available on macOS and Windows.");
		}
		const prompt = (params.prompt ?? "").trim();
		if (!prompt) throw new Error("A computer-use task is required.");
		const tier = DEFAULT_COMPUTER_USE_TIER;
		const resumed = readContinueContext(run, params.continue_id, "cua");
		if (typeof params.continue_id === "string" && params.continue_id.trim() && !resumed) {
			throw new Error(`Cannot continue computer_use worker "${params.continue_id.trim()}": finished computer_use worker session not found.`);
		}
		const promptFile = join(run, "prompt.md");
		writeFileSync(promptFile, prompt, { mode: 0o600 });
		writeFileSync(workerFiles(run).progress, "", { mode: 0o600 });
		const explicitModel = typeof params.model === "string" && params.model.trim() ? params.model.trim() : "";
		const explicitEffort = typeof params.effort === "string" && params.effort.trim() ? params.effort.trim() : undefined;
		const pools = explicitModel ? [] : await Promise.resolve(readPools()).catch(() => []);
		const baseCandidates = resolveComputerUseCandidates({
			pools,
			explicitModel: explicitModel || undefined,
			explicitEffort,
		});
		const candidates = continuationCandidates(resumed, baseCandidates, explicitModel, explicitEffort);
		const model = candidates[0]?.model || undefined;
		const effort = candidates[0]?.effort || explicitEffort || DEFAULT_COMPUTER_USE_THINKING;
		const fallbackModels = !explicitModel && candidates.length > 1
			? candidates.slice(1).map(formatWorkerCandidateSpec).filter(Boolean).join(",")
			: "";
		const workerNode = resolveWorkerNode();
		return {
			command: workerNode.command,
			stripElectronNode: workerNode.stripElectronNode,
			args: [
				CUA_WORKER_RUNNER,
				"--prompt-file", promptFile,
				"--tier", tier,
				...opt("model", model),
				...opt("fallback-models", fallbackModels),
				...opt("session-file", resumed?.sessionFile),
				...opt("agy-session-id", resumed?.agySessionId),
				...opt("effort", effort),
			],
			recovery: { backend: "cua", tier, model, effort },
		};
	}
	if (name === GEMINI_TASK) {
		const prompt = (params.prompt ?? "").trim();
		if (!prompt) throw new Error("A Gemini Task prompt is required.");
		const promptFile = join(run, "prompt.md");
		writeFileSync(promptFile, prompt, { mode: 0o600 });
		const workspace = params.workspace ? resolve(cwd, params.workspace) : "";
		const workerNode = resolveWorkerNode();
		return {
			command: workerNode.command,
			stripElectronNode: workerNode.stripElectronNode,
			args: [
				GEMINI_TASK_RUNNER,
				"--prompt-file", promptFile,
				...opt("model", params.model),
				...opt("workspace", workspace),
				...opt("pair", params.pair),
				...opt("title", params.title),
				...opt("timeout", params.timeout),
			],
			recovery: { pair: params.pair, model: params.model },
		};
	}
	const question = params.question.trim();
	if (!question) throw new Error("A research question is required.");
	const attachments = [...(params.attachments ?? []), ...(params.files ?? [])].map(path => file(cwd, path));
	const brief = params.packet ? `\n${readFileSync(file(cwd, params.packet), "utf8")}\n` : "";
	const packet = join(run, "packet.md");
	const subject = Array.from(question.split(/\r?\n/, 1)[0].replace(/^#+\s*/, "").trim()).slice(0, 100).join("") || "Research question";
	writeFileSync(packet, `# ${subject}\n\n${question}\n${brief}`, { mode: 0o600 });
	const evidence = await packEvidence(run, attachments);
	const quality = params.quality ?? "pro";
	const backend = options.browserBackend ?? readBrowserAgentSettings().effectiveBackend;
	writeFileSync(workerFiles(run).progress, "", { mode: 0o600 });
	const egoArgs = [];
	if (backend === "ego") {
		const pools = await Promise.resolve(readPools()).catch(() => []);
		const candidates = resolveEgoCandidates({ tier: "light", pools });
		const model = candidates[0]?.model || undefined;
		const effort = candidates[0]?.effort || DEFAULT_EGO_THINKING;
		const fallbackModels = candidates.length > 1
			? candidates.slice(1).map(formatWorkerCandidateSpec).filter(Boolean).join(",")
			: "";
		egoArgs.push(...opt("model", model), ...opt("fallback-models", fallbackModels), ...opt("effort", effort));
	}
	const workerNode = resolveWorkerNode();
	return {
		command: workerNode.command,
		stripElectronNode: workerNode.stripElectronNode,
		args: [
			DEEP_RESEARCH_RUNNER,
			`--run=${run}`,
			`--packet=${packet}`,
			`--quality=${quality}`,
			`--backend=${backend}`,
			...opt("thread", params.follow_up ?? params.thread),
			...evidence.map((path) => `--attach=${path}`),
			...egoArgs,
		],
		recovery: { run, quality, backend },
	};
}

function workerEnv(command, workerHost) {
	const env = { ...process.env };
	delete env.OUTPOST_FORCE;
	if (workerHost && process.platform !== "win32") {
		// The server can be launched without a login shell. Include the same
		// local CLI location as the peer capability probe.
		env.PATH = [env.PATH, join(homedir(), ".local", "bin")].filter(Boolean).join(delimiter);
	}
	if (process.platform === "win32" && command === "aside") {
		const pathKey = Object.keys(env).findLast((k) => k.toUpperCase() === "PATH") ?? "PATH";
		const parts = String(env[pathKey] ?? "").split(";").filter(Boolean);
		for (const dir of [...asideCliSearchDirs({ platform: "win32", env })].reverse()) {
			if (existsSync(dir) && !parts.some((p) => p.toLowerCase() === dir.toLowerCase())) {
				parts.unshift(dir);
			}
		}
		env[pathKey] = parts.join(";");
	}
	return env;
}

// The child retains its output files when the Pi process exits. A reopened
// conversation can wait for that PID or recover from the original engine receipt.
function launch(command, args, cwd, stdout, stderr, done, options = {}) {
	const out = openSync(stdout, "w", 0o600);
	try {
		const err = openSync(stderr, "w", 0o600);
		try {
			const env = workerEnv(command, options?.workerHost);
			if (options?.stripElectronNode) {
				delete env.ELECTRON_RUN_AS_NODE;
			} else if (command === process.execPath && process.versions?.electron) {
				env.ELECTRON_RUN_AS_NODE = "1";
			}
			const child = spawn(command, args, {
				cwd, env, detached: process.platform !== "win32", stdio: ["ignore", out, err],
			});
			child.once("error", (error) => done({ error: error.code ?? error.message }));
			child.once("close", (code, signal) => done({ code, signal }));
			child.unref();
			return child;
		} finally { closeSync(err); }
	} finally { closeSync(out); }
}
function alive(pid) {
	if (!Number.isSafeInteger(pid) || pid < 1) return false;
	try { process.kill(pid, 0); return true; }
	catch (error) { return error.code === "EPERM"; }
}

function asideResult(path, acceptAnswer = () => true) {
	const result = json(path);
	const session = result?.session;
	const sessionId = [session?.id, session, result?.sessionId, result?.session_id].find(isId);
	const status = session?.status ?? result?.status;
	const outcome = typeof result?.outcome === "string"
		? result.outcome : result?.outcome?.status ?? result?.outcome?.type;
	const answer = result?.answer;
	if (typeof answer === "string" && answer.trim() && !result?.error
		&& !activeAside.has(status) && !/fail|error|interrupt|terminat|timeout|cancel/i.test(`${status} ${outcome}`)
		&& acceptAnswer()) {
		return { ok: true, sessionId, answer };
	}
	return { sessionId, active: activeAside.has(status) };
}

function asideId(stderrPath) {
	// Only the initial CLI announcement is authoritative. A later line can be
	// untrusted tool output.
	const lines = text(stderrPath).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trimStart();
	return lines.split(/\r?\n/, 1)[0].match(/^(?:aside\s+)?session(?:\s+id)?\s*[:= ]\s*([\w-]{8,80})\s*$/i)?.[1];
}

function geminiTaskResult(path, acceptAnswer = () => true) {
	const result = json(path);
	if (result?.ok === true && typeof result.answer === "string" && acceptAnswer()) {
		return {
			ok: true,
			answer: result.answer,
			pairId: result.pairId,
			taskId: result.taskId,
			model: result.model,
			effortSetting: result.effortSetting,
		};
	}
	return {
		ok: false,
		pairId: result?.pairId,
		taskId: result?.taskId,
		status: result?.status,
		error: result?.error,
		effortSetting: result?.effortSetting,
	};
}

function egoBrowserResult(path, acceptAnswer = () => true) {
	const result = json(path);
	// The runner omits shutdownConfirmed on a clean exit; missing stdout
	// is not an exit receipt.
	const shutdownConfirmed = result?.shutdownConfirmed ?? (result?.ok === true || result?.stopped === true ? true : undefined);
	if (result?.ok === true && typeof result.answer === "string" && result.answer.trim() && acceptAnswer()) {
		return {
			ok: true,
			backend: "ego",
			shutdownConfirmed,
			tier: result.tier,
			answer: result.answer,
			model: result.model,
			effortSetting: result.effortSetting,
			turns: result.turns,
			usage: result.usage,
			...(result.failedOverFrom ? { failedOverFrom: result.failedOverFrom } : {}),
		};
	}
	return {
		ok: false,
		backend: "ego",
		shutdownConfirmed,
		tier: result?.tier,
		model: result?.model,
		effortSetting: result?.effortSetting,
		error: result?.error,
		stopped: result?.stopped,
		...(result?.partialSteps ? { partialSteps: result.partialSteps } : {}),
		...(result?.attemptedModels ? { attemptedModels: result.attemptedModels } : {}),
	};
}

function cuaWorkerResult(path, acceptAnswer = () => true) {
	const result = json(path);
	if (result?.ok === true && typeof result.answer === "string" && result.answer.trim() && acceptAnswer()) {
		return {
			ok: true,
			backend: "cua",
			tier: result.tier,
			session: result.session,
			cleanupError: result.cleanupError,
			shutdownConfirmed: result.shutdownConfirmed,
			answer: result.answer,
			model: result.model,
			effortSetting: result.effortSetting,
			turns: result.turns,
			usage: result.usage,
			...(result.failedOverFrom ? { failedOverFrom: result.failedOverFrom } : {}),
		};
	}
	return {
		ok: false,
		backend: "cua",
		tier: result?.tier,
		session: result?.session,
		delivery_uncertain: result?.delivery_uncertain,
		shutdownConfirmed: result?.shutdownConfirmed,
		model: result?.model,
		effortSetting: result?.effortSetting,
		error: result?.error,
		stopped: result?.stopped,
		...(result?.partialSteps ? { partialSteps: result.partialSteps } : {}),
		...(result?.attemptedModels ? { attemptedModels: result.attemptedModels } : {}),
	};
}

function outpostResult(job) {
	const receipt = join(job.run, "result.json");
	const result = json(receipt);
	if (!isId(result?.id)) return { receipt };
	if (result.quality !== job.quality) return { receipt, status: "wrong_quality" };
	const response = join(job.run, "response.md");
	if (result.ok === true && result.modelOk === true && existsSync(response) && statSync(response).size > 0) {
		const artifact = join(job.run, "artifact.zip");
		return { ok: true, response, receipt, outpostId: result.id,
			conversationUrl: result.conversationUrl,
			artifact: result.artifactOutput === artifact && existsSync(artifact) ? artifact : undefined };
	}
	return { receipt, outpostId: result.id, status: result.status ?? "unverified_model_or_response" };
}

// Only portable receipt fields cross machines; response and receipt paths are local.
export function workerMetadata(result) {
	const keys = ["ok", "error", "status", "stopped", "shutdownConfirmed", "model", "effortSetting", "tier", "sessionId",
		"session", "pairId", "taskId", "outpostId", "conversationUrl", "delivery_uncertain", "code", "partialSteps", "cleanupError", "turns", "usage", "failedOverFrom", "attemptedModels"];
	return Object.fromEntries(keys.filter(key => result[key] !== undefined).map(key => [key, result[key]]));
}

export function researchJobs({ start = launch, isAlive = alive, now = Date.now, interval = 1_000, inlineRoot = inlineResearchRoot, notifyMirror = notifyBrowserMirror,
	workerHost = false, workerOptions = {}, relay = callPeerWorker,
	queryAside = (command, job, id) => asideSession(command, job, id, workerHost) } = {}) {
	const jobs = new Map();
	const waiters = new Map();
	const asideOwners = new WeakMap();
	const registrations = new WeakMap();
	const detached = new WeakSet();
	let generation = 0;
	let sessionFile;
	let notify;
	let timer;
	const at = (job, filename) => join(job.dir, filename);
	const stdout = (job) => at(job, `${job.phase}.stdout`);
	const stderr = (job) => at(job, `${job.phase}.stderr`);
	const exit = (job) => at(job, `${job.phase}.exit.json`);

	// A peer executes a local worker only. The caller keeps a normal saved job and
	// polls its immutable link + worker reference, including after a session reopen.
	async function prepare(name, params, cwd, dir, hostBackend) {
		const worker = workers.get(name);
		if (!worker) throw new Error("Unknown worker.");
		const local = (input, backend) => prepareResearch(name, input, cwd, dir, {
			browserBackend: backend, platform: workerOptions.platform,
		});
		if (workerHost) return withWorkerInputs(worker, params, dir, input => local(input, hostBackend));
		const previous = params.continue_id?.trim();
		const record = previous && isId(previous) ? join(dirname(dir), previous, "job.json") : null;
		const prior = record && inResearchRoot(dirname(dir), record) ? json(record) : null;
		if (previous && (!worker.resume || prior?.name !== name || prior.backend !== worker.resume || !json(join(dirname(record), "final.json"))?.ok)) {
			throw new Error(`Cannot continue ${name}: completed ${worker.resume} worker session not found in this conversation.`);
		}
		// Follow-ups stay with their original transcript even if local tools changed.
		const backend = previous ? prior.backend : worker.probe(workerOptions);
		if (!prior?.remote && backend) return local(params, backend);
		const input = bundleInputs(worker, { ...params, ...(previous && { continue_id: prior.remote.id }) }, cwd);
		const scope = prior?.remote.scope ?? randomUUID();
		let submitted = false;
		return {
			recovery: { backend: "relay", remote: { scope }, ...worker.recovery?.(dir, params) },
			get submitted() { return submitted; },
			async connect(signal) {
				const { environmentId, backend } = prior?.remote ? { ...prior.remote, backend: prior.backend }
					: await discoverWorker(name, worker, relay, signal);
				signal?.throwIfAborted();
				// Once submitted, wait for the receipt even on abort so we know which job to cancel.
				submitted = true;
				const started = await relay({ action: "start", environmentId, scope, name, backend, params: input });
				if (!isId(started.id)) throw new Error("Worker launch not acknowledged. Check before retrying.");
				return { backend, remote: { environmentId, scope, id: started.id } };
			},
		};
	}

	// Never replay a worker action after an uncertain launch. Keep the pending
	// handshake separate from the watcher so switching conversations cannot lose it.
	const connecting = new Map();
	function launchRequest(job, request) {
		if (!request.connect) {
			spawnPhase(job, "send", request.command, request.args, request.stripElectronNode ? { stripElectronNode: true } : undefined);
			return;
		}
		save(at(job, "job.json"), job);
		const controller = new AbortController();
		const ready = request.connect(controller.signal).then(receipt => {
			Object.assign(job, receipt);
			save(at(job, "job.json"), job);
		}).catch(error => {
			const stopped = controller.signal.aborted && !request.submitted;
			try {
				save(at(job, "final.json"), { ok: false, error: stopped ? "Worker stopped before launch." : error.message,
					shutdownConfirmed: !request.submitted, ...(stopped && { stopped: true }) });
			} catch { /* A deleted transcript can no longer receive a notification. */ }
		}).finally(() => connecting.delete(job.dir));
		connecting.set(job.dir, { ready, controller });
	}

	async function stopRelay(job, signal) {
		const pending = connecting.get(job.dir);
		if (pending) {
			pending.controller.abort();
			await pending.ready;
		}
		const remote = job.remote.id ? job.remote : json(at(job, "job.json"))?.remote;
		if (!remote?.id) {
			if (json(at(job, "final.json"))?.shutdownConfirmed) return { status: "stopped" };
			throw new Error("Worker launch was not acknowledged. Check the peer before taking over.");
		}
		const receipt = await relay({ ...remote, action: "cancel" }, signal);
		if (receipt.shutdownConfirmed !== true) throw new Error("Worker shutdown is not confirmed. Do not take over yet.");
		return receipt;
	}

	const polling = new WeakSet();
	const failures = new WeakMap();
	async function poll(job) {
		if (polling.has(job)) return;
		polling.add(job);
		try {
			const reply = await relay({ ...job.remote, action: "status" });
			if (jobs.get(job.id) !== job) return;
			if (reply.status === "running") { failures.delete(job); return; }
			if (reply.status !== "finished" || typeof reply.result?.ok !== "boolean") throw new Error("Invalid worker response.");
			const { ok, answer } = reply.result;
			const result = workerMetadata(reply.result);
			if (workers.get(job.name).resume) result.backend = job.backend;
			if (reply.result.receipt && typeof reply.result.receipt === "object") {
				result.receipt = at(job, "result.json");
				save(result.receipt, reply.result.receipt);
			}
			if (ok) {
				result.response = at(job, "response.md");
				writeFileSync(result.response, answer, { mode: 0o600 });
			}
			save(at(job, "final.json"), result);
		} catch (error) {
			if (jobs.get(job.id) !== job) return;
			const count = (failures.get(job) ?? 0) + 1;
			failures.set(job, count);
			if (count >= 5) {
				const result = { ok: false, shutdownConfirmed: false, error: `Lost worker connection: ${error.message}. Check the desktop before retrying.` };
				try { save(at(job, "final.json"), result); } catch { /* Retry delivery on the next tick. */ }
			}
		} finally { polling.delete(job); }
	}

	function spawnPhase(job, phase, command, args, options) {
		if (workerHost) options = { ...options, workerHost };
		job.phase = phase;
		job.pid = null;
		job.started = now();
		save(at(job, "job.json"), job);
		const exitPath = exit(job);
		const done = (value) => {
			if (existsSync(exitPath)) return;
			try { save(exitPath, value); }
			catch (error) { if (error.code !== "ENOENT") throw error; }
			// Saved jobs outlive their watcher. End a completed preview without
			// delivering the answer to whichever conversation is open now.
			if (detached.has(job) && !jobs.has(job.id)) {
				const parse = job.backend === "ego" ? egoBrowserResult : asideResult;
				const result = parse(stdout(job), () => value.code === 0);
				if (job.backend === "ego" || result.ok) stopMirror(job, result);
			}
			tick();
		};
		const child = options
			? start(command, args, job.cwd, stdout(job), stderr(job), done, options)
			: start(command, args, job.cwd, stdout(job), stderr(job), done);
		job.pid = child?.pid ?? (typeof child === "number" ? child : null);
		if (job.name === BROWSER_AGENT && job.backend === "aside" && phase === "send") asideOwners.set(job, {});
		if (asideOwners.has(job)) asideOwners.get(job).client = child;
		save(at(job, "job.json"), job);
	}

	async function cancelAside(job) {
		// Killing `aside exec` only disconnects the CLI. Stop this invocation's session
		// on its original account/host, never a guessed active tab or a replayed job.
		const { client } = asideOwners.get(job);
		try {
			const sent = asideResult(at(job, "send.stdout"));
			if (sent.ok) return;
			await stopOwnedAside(job, queryAside, sent.sessionId);
		} catch {
			throw new Error("Aside session shutdown is not confirmed. Wait for it to finish before taking over the browser.");
		} finally {
			// ChildProcess tracks exit; never signal a stale numeric PID or the shared app.
			if (client?.exitCode === null && client.signalCode === null) client.kill();
		}
	}

	function advance(job) {
		const ended = json(exit(job));
		if (job.backend === "aside" && job.dir) {
			const parsedSteps = parseAsideStderrToProgress(text(stderr(job)));
			if (parsedSteps.length > (job.asideStepCount ?? 0)) {
				const nextSteps = parsedSteps.slice(job.asideStepCount ?? 0);
				job.asideStepCount = parsedSteps.length;
				const lines = nextSteps.map((s) => `${JSON.stringify({ time: new Date(now()).toISOString(), ...s })}\n`).join("");
				try {
					const progressPath = workerFiles(job.dir).progress;
					const prev = text(progressPath);
					writeFileSync(progressPath, prev + lines, { mode: 0o600 });
				} catch { /* best-effort */ }
			}
		}
		if (!ended && (isAlive(job.pid) || (job.pid === null && now() - job.started < 5_000))) return;
		if (job.name === DEEP_RESEARCH) {
			const result = outpostResult(job);
			if (result.ok) return result;
			if (job.phase === "send" && recoverableOutpost.has(result.status)) {
				const workerNode = resolveWorkerNode();
				spawnPhase(
					job, "recover", workerNode.command,
					[DEEP_RESEARCH_RUNNER, "--recover", result.receipt],
					{ stripElectronNode: workerNode.stripElectronNode },
				);
				return;
			}
			return { ...result, ok: false, diagnostic: stderr(job),
				error: ended?.error ?? result.status ?? "Outpost left no verified receipt. Nothing was resent." };
		}
		if (job.name === GEMINI_TASK) {
			const result = geminiTaskResult(stdout(job), () => ended?.code === 0 || !ended);
			if (result.ok) {
				const response = at(job, "response.md");
				writeFileSync(response, result.answer, { mode: 0o600 });
				return {
					ok: true,
					response,
					pairId: result.pairId ?? job.pair,
					taskId: result.taskId,
					model: result.model ?? job.model,
					effortSetting: result.effortSetting,
				};
			}
			return {
				ok: false,
				pairId: result.pairId ?? job.pair,
				taskId: result.taskId,
				status: result.status,
				diagnostic: stderr(job),
				error: result.error ?? ended?.error ?? "Gemini Task did not return a final answer.",
			};
		}
		if (job.name === COMPUTER_USE || job.backend === "cua") {
			const receipt = workerFiles(job.dir).result;
			const result = existsSync(receipt) ? cuaWorkerResult(receipt) : cuaWorkerResult(stdout(job), () => ended?.code === 0 || !ended);
			if (!result.ok && (result.delivery_uncertain || existsSync(join(job.dir, "desktop-pending")))) {
				return { ok: false, backend: "cua", code: "delivery_uncertain", delivery_uncertain: true, shutdownConfirmed: result.shutdownConfirmed,
					error: ["Desktop delivery uncertain. Inspect the application before taking over; do not replay the previous action.", result.error && workerError(result.error)].filter(Boolean).join(" ") };
			}
			if (result.ok) {
				const response = at(job, "response.md");
				writeFileSync(response, result.answer, { mode: 0o600 });
				return {
					ok: true,
					backend: "cua",
					tier: result.tier ?? job.tier,
					session: result.session,
					shutdownConfirmed: result.shutdownConfirmed,
					...(result.cleanupError && { cleanupError: result.cleanupError }),
					response,
					model: result.model ?? job.model,
					effortSetting: result.effortSetting ?? job.effort,
					turns: result.turns,
					usage: result.usage,
					...(result.failedOverFrom ? { failedOverFrom: result.failedOverFrom } : {}),
				};
			}
			return {
				ok: false,
				backend: "cua",
				tier: result.tier ?? job.tier,
				session: result.session,
				shutdownConfirmed: result.shutdownConfirmed,
				model: result.model ?? job.model,
				effortSetting: result.effortSetting ?? job.effort,
				diagnostic: stderr(job),
				error: result.error ?? ended?.error ?? "computer_use worker did not return a final answer.",
				stopped: result.stopped,
				...(result.partialSteps ? { partialSteps: result.partialSteps } : {}),
				...(result.attemptedModels ? { attemptedModels: result.attemptedModels } : {}),
			};
		}
		if (job.backend === "ego") {
			const result = egoBrowserResult(stdout(job), () => ended?.code === 0 || !ended);
			if (result.ok) {
				const response = at(job, "response.md");
				writeFileSync(response, result.answer, { mode: 0o600 });
				return {
					ok: true,
					backend: "ego",
					shutdownConfirmed: result.shutdownConfirmed,
					tier: result.tier ?? job.tier,
					response,
					model: result.model ?? job.model,
					effortSetting: result.effortSetting ?? job.effort,
					turns: result.turns,
					usage: result.usage,
					...(result.failedOverFrom ? { failedOverFrom: result.failedOverFrom } : {}),
				};
			}
			return {
				ok: false,
				backend: "ego",
				shutdownConfirmed: result.shutdownConfirmed,
				tier: result.tier ?? job.tier,
				model: result.model ?? job.model,
				effortSetting: result.effortSetting ?? job.effort,
				diagnostic: stderr(job),
				error: result.error ?? ended?.error ?? "ego (lite) browser worker did not return a final answer.",
				stopped: result.stopped,
				...(result.partialSteps ? { partialSteps: result.partialSteps } : {}),
				...(result.attemptedModels ? { attemptedModels: result.attemptedModels } : {}),
			};
		}
		const result = asideResult(stdout(job), () => ended?.code === 0 || !ended);
		if (result.ok) {
			const response = at(job, "response.md");
			writeFileSync(response, result.answer, { mode: 0o600 });
			return { ok: true, response, sessionId: result.sessionId ?? job.sessionId };
		}
		const id = job.sessionId ?? result.sessionId ?? asideId(stderr(job));
		const inspecting = job.phase.startsWith("inspect-");
		if (id && (job.phase === "send" || (inspecting && result.active && now() < job.inspectUntil))) {
			if (inspecting && now() - job.started < 5_000) return;
			job.sessionId = id;
			job.inspectUntil ??= now() + 45 * 60_000;
			const attempt = inspecting ? Number(job.phase.slice("inspect-".length)) + 1 : 1;
			spawnPhase(job, `inspect-${attempt}`, "aside", ["session", "inspect", "--json", ...job.target, id]);
			return;
		}
		const timeoutWithoutId = !id && job.phase === "send" && now() - job.started >= 45 * 60_000;
		if ((inspecting && result.active) || timeoutWithoutId) {
			// `aside exec --timeout` stops waiting, not working. Only the live owner
			// may stop a session; a reopened transcript could refer to a resumed one.
			const owner = asideOwners.get(job);
			if (owner && (timeoutWithoutId || result.sessionId === id)) {
				if (!owner.stop) {
					owner.stop = cancelAside(job);
					void owner.stop.then(() => { owner.stopped = true; }, () => { owner.stopped = false; }).then(tick);
				}
				if (owner.stopped === undefined) return;
			}
			return { ok: false, sessionId: id, stopped: !!owner?.stopped, shutdownConfirmed: !!owner?.stopped,
				error: "Aside exceeded its recovery deadline." };
		}
		return { ok: false, sessionId: id, diagnostic: stderr(job),
			error: ended?.error ?? "Aside did not return a final answer. No second browser task was started." };
	}

	function tick() {
		for (const [id, job] of jobs) {
			let result;
			try {
				result = json(at(job, "final.json"));
				if (!result) {
					if (job.remote) {
						if (connecting.has(job.dir)) continue;
						if (!job.remote.id) Object.assign(job, json(at(job, "job.json")));
						if (!job.remote.id) throw new Error("Worker launch was interrupted. Check the peer before retrying.");
						void poll(job);
						continue;
					}
					result = advance(job);
					if (!result) continue;
					save(at(job, "final.json"), result);
				}
			} catch (error) {
				result = { ok: false, error: error.message };
				try { save(at(job, "final.json"), result); } catch { /* Still release the waiter and mirror. */ }
			}
			// Drop it before notification, which can synchronously ask about pending work.
			jobs.delete(id);
			stopMirror(job, result);
			const waiting = waiters.get(id);
			if (waiting) { waiters.delete(id); waiting.done({ job, result }); }
			else notify?.(job, result);
		}
		unwatchIfIdle();
	}

	function unwatchIfIdle() {
		if (!jobs.size) {
			clearInterval(timer);
			timer = undefined;
		}
	}

	async function mirror(action, payload) {
		try { await notifyMirror(action, payload); }
		catch { /* A disconnected preview must not lose the worker or its receipt. */ }
	}

	function track(job, params, ownerSessionId) {
		jobs.set(job.id, job);
		watch();
		if (job.remote || job.name !== BROWSER_AGENT || !notifyMirror) return;
		registrations.set(job, mirror("session-start", {
			id: job.id,
			...(ownerSessionId && { ownerSessionId }),
			backend: job.backend ?? "aside",
			prompt: typeof params?.prompt === "string" ? params.prompt : "",
			workerDir: job.dir,
			...(job.pid ? { workerPid: job.pid } : {}),
			...(job.backend === "aside" ? { snapshotTabs: true } : {}),
		}));
	}

	function stopMirror(job, result) {
		if (job.remote || job.name !== BROWSER_AGENT || !notifyMirror) return;
		const payload = {
			id: job.id,
			status: result?.stopped ? "stopped" : result?.ok ? "completed" : "failed",
			asideSessionId: result?.sessionId ?? job.sessionId,
			error: result?.error,
		};
		// A fast exit can race the bridge. Order notifications without holding up delivery.
		const started = registrations.get(job);
		if (started) void started.then(() => mirror("session-stop", payload));
		else void mirror("session-stop", payload);
	}

	function watch() {
		if (!timer && jobs.size) {
			timer = setInterval(tick, interval);
			timer.unref?.();
		}
	}

	return {
		get active() { return jobs.size; },
		async stop(id, signal) {
			signal?.throwIfAborted();
			if (!isId(id)) throw new Error("A valid worker job id is required.");
			const missing = "No browser or computer-use worker with that id belongs to this conversation.";
			const dir = sessionFile ? join(researchArtifacts(sessionFile), id) : waiters.has(id) ? jobs.get(id)?.dir : undefined;
			if (!dir) throw new Error(missing);
			const files = workerFiles(dir);
			const record = join(dir, "job.json");
			const final = join(dir, "final.json");
			for (const path of [dirname(dirname(dir)), dirname(dir), dir, record, files.result, final]) {
				if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(missing);
			}
			const job = jobs.get(id) ?? json(record);
			if (job?.id !== id || job.dir !== dir || ![BROWSER_AGENT, COMPUTER_USE].includes(job.name)
				|| !(["ego", "cua", "aside"].includes(job.backend) || (job.remote && job.backend === "relay"))) throw new Error(missing);
			// A final error can mean the runner lost its child. Only a receipt, an
			// explicit shutdown confirmation or a completed Aside answer permits takeover.
			let result;
			if (job.remote) {
				const receipt = await stopRelay(job, signal);
				return { id, status: receipt.status, shutdownConfirmed: true };
			}
			if (job.backend === "aside") {
				if (workerHost && asideOwners.has(job) && !existsSync(final)) {
					await cancelAside(job);
					if (!existsSync(final)) save(final, { ok: false, stopped: true, shutdownConfirmed: true, error: "Browser worker stopped." });
					tick();
				}
				result = json(final);
				if (result?.ok !== true && result?.shutdownConfirmed !== true) throw new Error("This tool cannot stop a live Aside session. Wait for its completion before taking over the browser.");
			} else if (!existsSync(files.result) && existsSync(final)) {
				result = json(final);
				if (result?.shutdownConfirmed !== true) result = { shutdownConfirmed: false };
			} else {
				const ego = job.backend === "ego";
				result = await stopWorker(dir, { signal, keepBrowser: ego, ...(ego && { timeoutMs: 65_000 }) });
			}
			const shutdownConfirmed = result.shutdownConfirmed !== false;
			const status = !shutdownConfirmed ? "unconfirmed" : result.stopped ? "stopped" : result.ok ? "completed" : "failed";
			return { id, status, shutdownConfirmed, progress: files.progress };
		},
		close() {
			clearInterval(timer);
			timer = undefined;
			generation++;
			const cleanup = Array.from(waiters.values(), waiting => waiting.cancel());
			for (const job of jobs.values()) if (job.name === BROWSER_AGENT) detached.add(job);
			jobs.clear();
			sessionFile = undefined;
			notify = undefined;
			return Promise.all(cleanup);
		},
		open(path, deliver, announced = new Set()) {
			this.close();
			if (!path) return;
			sessionFile = path;
			notify = deliver;
			const root = researchArtifacts(path);
			if (existsSync(root)) {
				for (const id of readdirSync(root)) {
					if (!isId(id) || announced.has(id)) continue;
					const job = json(join(root, id, "job.json"));
					if (job && RENAMED[job.name]) job.name = RENAMED[job.name];
					if (job?.id === id && job.dir === join(root, id) && workers.has(job.name)) jobs.set(id, job);
				}
			}
			watch();
		},
		async submit(path, name, params, cwd, toolCallId, signal, ownerSessionId, browserBackend) {
			if (!path || path !== sessionFile) throw new Error("Open a saved Rubato conversation to start research.");
			const id = (name === DEEP_RESEARCH || name === COMPUTER_USE) && toolCallId
				? createHash("sha256").update(toolCallId).digest("hex").slice(0, 32) : randomUUID();
			const dir = join(researchArtifacts(path), id);
			const existing = json(join(dir, "job.json"));
			if (existing?.id === id) {
				return { id, ...(existing.run ? { run: existing.run } : {}), existing: true };
			}
			mkdirSync(researchArtifacts(path), { recursive: true, mode: 0o700 });
			try { mkdirSync(dir, { mode: 0o700 }); }
			catch (error) {
				if (error.code === "EEXIST") throw new Error(`Rubato already reserved this research request: ${id}. It will not be resent.`);
				throw error;
			}
			let request;
			try {
				request = await prepare(name, params, cwd, dir, browserBackend);
				signal?.throwIfAborted();
				if (path !== sessionFile) throw new Error("The originating Rubato conversation changed before submission.");
			}
			catch (error) {
				rmSync(dir, { recursive: true, force: true });
				throw error;
			}
			const job = { id, name, dir, cwd, ...request.recovery };
			launchRequest(job, request);
			track(job, params, ownerSessionId);
			if (job.remote) return { id, ...(job.run && { run: job.run }) };
			return { id, ...(job.run ? { run: job.run } : {}), ...(job.backend === "aside" ? { backend: job.backend } : {}),
				...(["ego", "cua", "aside"].includes(job.backend) ? { progress: workerFiles(dir).progress } : {}) };
		},
		// For a session without a transcript: run the job and resolve with { job, result }.
		async run(name, params, cwd, signal, ownerSessionId) {
			const owner = generation;
			signal?.throwIfAborted();
			const id = randomUUID();
			const dir = join(inlineRoot(), id);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			let request;
			try {
				request = await prepare(name, params, cwd, dir);
				signal?.throwIfAborted();
				if (owner !== generation) throw new Error("The Rubato session closed before the research started.");
			}
			catch (error) { rmSync(dir, { recursive: true, force: true }); throw error; }
			const job = { id, name, dir, cwd, ...request.recovery };
			launchRequest(job, request);
			let identity;
			if ((name === COMPUTER_USE || job.backend === "ego") && job.pid) {
				try { identity = processIdentity(job.pid); }
				catch { /* Still track the worker; without identity, only cooperative stop is safe. */ }
			}
			return new Promise((done, fail) => {
				const detach = () => signal?.removeEventListener("abort", cancel);
				async function cancel() {
					if (!waiters.delete(id)) return;
					detach();
					jobs.delete(id);
					unwatchIfIdle();
					const result = { ok: false, stopped: name === COMPUTER_USE || name === BROWSER_AGENT, error: signal?.aborted
						? "The research was cancelled." : "The Rubato session closed before the research finished." };
					try {
						if (job.remote && workers.get(name).resume) await stopRelay(job);
						else if (name === COMPUTER_USE) await cancelInlineDesktop(dir, identity);
						else if (name === BROWSER_AGENT && job.backend === "ego") {
							// Terminating the outer runner skips shared Ego app lease release on Windows.
							const exited = () => Boolean(job.pid) && !isAlive(job.pid);
							await cancelInlineDesktop(dir, identity, { timeoutMs: 90_000, exited, kind: "Browser" });
						}
						if (asideOwners.has(job)) await (asideOwners.get(job).stop ?? cancelAside(job));
					} catch (error) {
						result.stopped = false;
						result.error = error.message;
						result.shutdownConfirmed = false;
					} finally {
						if (name === COMPUTER_USE || name === BROWSER_AGENT) {
								try { save(at(job, "final.json"), result); } catch { /* Still close the preview. */ }
							}
						stopMirror(job, result);
					}
					if (signal?.aborted) fail(result.shutdownConfirmed === false ? new Error(result.error) : signal.reason);
					else done({ job, result });
				}
				waiters.set(id, { done(value) { detach(); done(value); }, cancel });
				signal?.addEventListener("abort", cancel, { once: true });
				track(job, params, ownerSessionId);
				if (signal?.aborted) void cancel();
			});
		},
	};
}
