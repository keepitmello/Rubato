#!/usr/bin/env node
// One-shot runner for Rubato's `gemini_task` tool over `gemini-task-bridge`.
// Zero third-party dependencies so Pi, T3 Code, and agy can invoke it with plain Node.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, appendFile, mkdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const VALID_MODELS = new Set(["hydrogen", "neon", "carbon"]);

function parseArgs(argv) {
	const opts = {
		prompt: "",
		promptFile: "",
		model: "",
		workspace: "",
		pair: "",
		title: "",
		timeout: 1200,
		cli: false,
		json: false,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--") {
			opts.prompt = argv.slice(i + 1).join(" ");
			break;
		}
		const eq = arg.indexOf("=");
		const key = eq > 0 ? arg.slice(0, eq) : arg;
		const next = () => (eq > 0 ? arg.slice(eq + 1) : argv[++i] ?? "");
		switch (key) {
			case "--cli": opts.cli = true; break;
			case "--json": opts.json = true; break;
			case "--prompt-file": opts.promptFile = next(); break;
			case "--prompt": opts.prompt = next(); break;
			case "--model": opts.model = next().trim().toLowerCase(); break;
			case "--workspace": opts.workspace = next().trim(); break;
			case "--pair": opts.pair = next().trim(); break;
			case "--title": opts.title = next().trim(); break;
			case "--timeout": opts.timeout = Math.max(30, Math.min(1800, Number(next()) || 1200)); break;
			default: break;
		}
	}
	return opts;
}

async function findBridge(env = process.env) {
	const home = env.HOME || homedir();
	const candidates = [
		env.GEMINI_TASK_BRIDGE_BIN,
		...(env.PATH || "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, "gemini-task-bridge")),
		path.join(home, ".local", "bin", "gemini-task-bridge"),
	].filter(Boolean);
	for (const candidate of candidates) {
		try {
			await access(candidate, constants.X_OK);
			return candidate;
		} catch { /* try next */ }
	}
	return null;
}

function parseJsonLoose(text) {
	const raw = String(text || "").trim();
	if (!raw) return null;
	try { return JSON.parse(raw); } catch { /* fall through */ }
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start >= 0 && end > start) {
		try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* ignore */ }
	}
	return null;
}

async function runBridge(bin, args, timeoutMs = 180_000) {
	try {
		const { stdout, stderr } = await execFileAsync(bin, args, {
			timeout: timeoutMs,
			maxBuffer: 8 * 1024 * 1024,
			env: process.env,
		});
		return { ok: true, code: 0, stdout, stderr, json: parseJsonLoose(stdout) };
	} catch (error) {
		const stdout = String(error.stdout || "");
		const stderr = String(error.stderr || "");
		return {
			ok: false,
			code: typeof error.code === "number" ? error.code : 1,
			stdout,
			stderr,
			json: parseJsonLoose(stdout) || parseJsonLoose(stderr),
			error: error.message,
		};
	}
}

function slugTitle(prompt, model) {
	const firstLine = prompt.split(/\r?\n/, 1)[0].replace(/^#+\s*/, "").trim();
	const clean = firstLine.replace(/[^\p{L}\p{N}\s_-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 36);
	const tag = model ? model[0].toUpperCase() + model.slice(1) : "Task";
	const suffix = randomBytes(2).toString("hex");
	return clean ? `Rubato ${tag}: ${clean} (${suffix})` : `Rubato ${tag} ${suffix}`;
}

// Gemini.app keeps a Task-mode thinking level in its preferences. That is the app's setting,
// not what a Task ran at: Gemini routes each Task by difficulty on its side, and nothing local
// (window, preferences, app log) records the routed level. The setting is logged as context only.
const GEMINI_APP_DOMAIN = "com.google.GeminiMacOS";
const THINKING_LEVELS = { 1: "low", 4: "medium", 2: "high" };

async function readTaskEffort(run = execFileAsync) {
	try {
		const { stdout } = await run("defaults", ["export", GEMINI_APP_DOMAIN, "-"], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
		const found = /<key>([^<]*_remy_com\.google\.Gemini\.selectedThinkingLevel)<\/key>\s*<integer>(\d+)<\/integer>/.exec(String(stdout));
		// No stored value means the app default, which is Low.
		const raw = found ? Number(found[2]) : null;
		return { effort: raw === null ? "low" : THINKING_LEVELS[raw] ?? `level-${raw}`, raw };
	} catch {
		return { effort: "unknown", raw: null };
	}
}

const logFile = () => process.env.RUBATO_GEMINI_TASK_LOG || path.join(homedir(), ".rubato", "logs", "gemini-task.jsonl");

async function logRun(entry) {
	try {
		await mkdir(path.dirname(logFile()), { recursive: true });
		await appendFile(logFile(), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
	} catch { /* the log never fails a run */ }
}

// Adds the effort and writes one log line, then prints the result like emit.
async function finish(obj, exitCode, ctx) {
	const after = await readTaskEffort();
	const effortSetting = after.effort;
	const effortSettingBefore = ctx.before.effort !== effortSetting ? ctx.before.effort : undefined;
	const out = { ...obj, effortSetting, ...(effortSettingBefore ? { effortSettingBefore } : {}) };
	await logRun({
		ok: Boolean(out.ok), status: out.status ?? null, pairId: out.pairId ?? null, taskId: out.taskId ?? null,
		model: out.model ?? null, effortSetting, ...(effortSettingBefore ? { effortSettingBefore } : {}),
		workspace: ctx.workspace || null, promptChars: ctx.promptChars, durationMs: Date.now() - ctx.startedAt,
		...(out.ok ? {} : { reason: out.reason ?? out.error ?? null }),
	});
	emit(out, exitCode);
}

// `rubato gemini-task` (--cli) prints for a person; the tool path keeps one JSON line.
let human = false;

function emit(obj, exitCode = 0) {
	if (human) {
		if (obj.ok) {
			process.stdout.write(`${obj.answer}\n`);
			process.stderr.write(`(pair: ${obj.pairId}, task: ${obj.taskId}, model: ${obj.model ?? "default"}, effort setting: ${obj.effortSetting ?? "unknown"})\n`);
		} else {
			process.stderr.write(`${obj.error}\n`);
		}
	} else {
		process.stdout.write(`${JSON.stringify(obj)}\n`);
	}
	process.exit(exitCode);
}

async function readStdin() {
	let data = "";
	for await (const chunk of process.stdin) data += chunk;
	return data;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	human = opts.cli && !opts.json;
	let prompt = opts.promptFile ? await readFile(opts.promptFile, "utf8") : opts.prompt;
	if (!prompt.trim() && opts.cli && !process.stdin.isTTY) prompt = await readStdin();
	prompt = prompt.trim();
	if (!prompt) emit({ ok: false, error: "gemini_task: prompt is required" }, 2);
	if (opts.model && !VALID_MODELS.has(opts.model)) {
		emit({ ok: false, error: `gemini_task: unsupported model '${opts.model}' (use carbon, neon, or hydrogen)` }, 2);
	}

	const bridge = await findBridge();
	if (!bridge) {
		emit({ ok: false, error: "gemini_task: `gemini-task-bridge` CLI was not found on PATH or ~/.local/bin." }, 1);
	}

	const ctx = { before: await readTaskEffort(), startedAt: Date.now(), workspace: opts.workspace ? path.resolve(opts.workspace) : "", promptChars: prompt.length };
	let pairId = opts.pair;
	if (!pairId) {
		const listRes = await runBridge(bridge, ["pair", "list", "--json"], 20_000);
		const pairs = Array.isArray(listRes.json?.pairs) ? listRes.json.pairs : [];
		if (opts.title) {
			const match = pairs.find((p) => p.enabled && p.adapter === "local" && p.geminiTitle === opts.title);
			if (match) pairId = match.pairId;
		}
	}

	if (!pairId) {
		const suffix = randomBytes(3).toString("hex");
		const newPairId = `rt_${opts.model || "task"}_${suffix}`;
		const title = opts.title || slugTitle(prompt, opts.model);
		const initArgs = ["pair", "init", "--id", newPairId, "--adapter", "local", "--gemini-title", title, "--json"];
		if (opts.workspace) initArgs.push("--workspace", path.resolve(opts.workspace));
		if (opts.model) initArgs.push("--model", opts.model);

		const initRes = await runBridge(bridge, initArgs, 180_000);
		if (!initRes.ok || initRes.json?.ok === false) {
			const reason = initRes.json?.error || initRes.stderr.trim() || initRes.error || "pair_init_failed";
			await finish({ ok: false, status: "init_failed", reason, error: `gemini_task: failed to create Gemini Task session (${reason})` }, 1, ctx);
		}
		pairId = initRes.json?.pair?.pairId || newPairId;
	}

	const sendArgs = [
		"send",
		"--pair", pairId,
		"--wait",
		"--return-on-attention",
		"--timeout", String(opts.timeout),
		"--json",
		"--message", prompt,
	];
	const sendRes = await runBridge(bridge, sendArgs, (opts.timeout + 30) * 1000);
	const payload = sendRes.json || {};
	const taskId = payload.taskId || null;
	const status = payload.status || (sendRes.ok ? "sent" : "failed");

	if (payload.ok === true && payload.completed === true && typeof payload.message === "string") {
		await finish({
			ok: true,
			pairId,
			taskId,
			model: opts.model || null,
			status,
			answer: payload.message,
			receipt: payload.receipt || null,
		}, 0, ctx);
	}

	const reason = payload.reason || payload.error || sendRes.stderr.trim() || sendRes.error || status;
	await finish({
		ok: false,
		pairId,
		taskId,
		model: opts.model || null,
		status,
		reason,
		error: status === "needs_attention"
			? `gemini_task paused for manual confirmation in Gemini.app (pair: ${pairId}, task: ${taskId}).`
			: `gemini_task did not complete (${reason}).`,
	}, 1, ctx);
}

main().catch((error) => {
	emit({ ok: false, error: error instanceof Error ? error.message : String(error) }, 1);
});
