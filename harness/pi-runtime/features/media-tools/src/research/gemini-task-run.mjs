#!/usr/bin/env node
// One-shot runner for Rubato's `gemini_task` tool over `gemini-task-bridge`.
// Zero third-party dependencies so Pi, T3 Code, and agy can invoke it with plain Node.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, readFile } from "node:fs/promises";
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

// `rubato gemini-task` (--cli) prints for a person; the tool path keeps one JSON line.
let human = false;

function emit(obj, exitCode = 0) {
	if (human) {
		if (obj.ok) {
			process.stdout.write(`${obj.answer}\n`);
			process.stderr.write(`(pair: ${obj.pairId}, task: ${obj.taskId}, model: ${obj.model ?? "default"})\n`);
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
			emit({ ok: false, status: "init_failed", reason, error: `gemini_task: failed to create Gemini Task session (${reason})` }, 1);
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
		emit({
			ok: true,
			pairId,
			taskId,
			model: opts.model || null,
			status,
			answer: payload.message,
			receipt: payload.receipt || null,
		}, 0);
	}

	const reason = payload.reason || payload.error || sendRes.stderr.trim() || sendRes.error || status;
	emit({
		ok: false,
		pairId,
		taskId,
		model: opts.model || null,
		status,
		reason,
		error: status === "needs_attention"
			? `gemini_task paused for manual confirmation in Gemini.app (pair: ${pairId}, task: ${taskId}).`
			: `gemini_task did not complete (${reason}).`,
	}, 1);
}

main().catch((error) => {
	emit({ ok: false, error: error instanceof Error ? error.message : String(error) }, 1);
});
