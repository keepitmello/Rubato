// One-shot workers keep files, not resumable sessions. A stop request is acknowledged
// only after the child exits; callers must not take over the UI before that receipt.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";
import { terminateTree } from "./desktop-process.mjs";
import { execFileSync } from "node:child_process";

// Keep diagnostics useful without copying credentials, local paths or task text.
export function workerError(error, prompt = "") {
	let message = error instanceof Error ? error.message : String(error);
	if (prompt) message = message.replaceAll(prompt, "[task]");
	return message.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\b(?:basic|bearer)\s+[A-Za-z0-9._~+\/=-]+/gi, "[credential]")
		.replace(/\b((?:[a-z0-9_]+_)?(?:authorization|api[ _-]?key|password|token|secret))["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, "$1=[credential]")
		.replace(/\b(api[ _-]?key|password|secret)\s+(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, "$1=[credential]")
		.replace(/https?:\/\/\S+|\S+@\S+|\bsk-[\w-]+|(?:[a-z]:[\\/]|\/)(?:Users|home)[\\/][^\s]+/gi, "[private]")
		.trim().slice(-1500);
}

export const workerFiles = (dir) => ({
	progress: join(dir, "progress.jsonl"),
	stop: join(dir, "worker-stop"),
	result: join(dir, "worker-result.json"),
	session: join(dir, "worker-session.jsonl"),
});

// Pi treats missing/empty files as a request to start over. Never pass one for a resume.
export function piHistory(path) {
	try {
		const text = readFileSync(path, "utf8");
		const [header, ...entries] = text.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
		if (header?.type === "session" && typeof header.id === "string" && header.id.trim() &&
			entries.some(entry => entry.type === "message" && entry.message?.role === "assistant" && entry.message.content?.length)) return text;
	} catch { /* Missing or malformed history is not a new conversation. */ }
	return null;
}

export function saveWorkerResult(dir, result) {
	const path = workerFiles(dir).result;
	writeFileSync(`${path}.tmp`, JSON.stringify(result), { mode: 0o600 });
	renameSync(`${path}.tmp`, path);
}

export function requestWorkerStop(dir, { keepBrowser = false } = {}) {
	const files = workerFiles(dir);
	if (existsSync(files.result)) return;
	try { writeFileSync(files.stop, keepBrowser ? "keep-browser" : "", { mode: 0o600, flag: "wx" }); }
	catch (error) { if (error.code !== "EEXIST") throw error; }
}

export const UNCONFIRMED_SHUTDOWN = "Worker exit is not confirmed. Do not take over the UI yet.";

export async function stopWorker(dir, { signal, timeoutMs = 10_000, keepBrowser, exited } = {}) {
	const files = workerFiles(dir);
	signal?.throwIfAborted();
	requestWorkerStop(dir, { keepBrowser });
	const deadline = Date.now() + timeoutMs;
	while (!existsSync(files.result)) {
		if (exited?.()) throw new Error("Worker exited without confirming shutdown.");
		if (Date.now() >= deadline) throw new Error("Worker stop is not confirmed. Do not take over its UI yet.");
		await sleep(100, undefined, { signal });
	}
	return JSON.parse(readFileSync(files.result, "utf8"));
}

// On Windows killing the outer PID skips JS cleanup and can orphan a detached
// provider. Give the worker its normal shutdown path before verified escalation.
export async function cancelInlineDesktop(dir, identity, {
	timeoutMs = 10_000, terminate = terminateTree, exited, kind = "Desktop",
} = {}) {
	let receipt;
	try { receipt = await stopWorker(dir, { timeoutMs, exited }); }
	catch (error) {
		if (!identity) throw error;
		await terminate([identity]);
		if (!existsSync(workerFiles(dir).result)) throw new Error(`${kind} worker terminated without a receipt. Verify its state before retrying.`);
		receipt = JSON.parse(readFileSync(workerFiles(dir).result, "utf8"));
	}
	if (receipt.shutdownConfirmed === false) throw new Error(UNCONFIRMED_SHUTDOWN);
	return receipt;
}

export function watchWorkerStop(dir, stop) {
	const timer = setInterval(() => {
		if (existsSync(workerFiles(dir).stop)) stop();
	}, 100);
	timer.unref();
	return () => clearInterval(timer);
}

// Pi's bash tools use detached process groups. Killing only Pi's group can leave
// a tool running after a forced stop, so retain its descendants before it exits.
export function workerProcessCleanup(child) {
	const descendants = new Set();
	return (signal = "SIGTERM") => {
		if (!child.pid) return;
		if (process.platform === "win32") {
			try {
				execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
					["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5_000 });
			} catch { /* already exited */ }
			return;
		}
		if (signal === "SIGTERM") {
			const processes = execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8", timeout: 2_000 })
				.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
			const parents = new Set([child.pid]);
			for (let size = -1; size !== parents.size;) {
				size = parents.size;
				for (const [pid, ppid] of processes) if (parents.has(ppid)) { parents.add(pid); descendants.add(pid); }
			}
		}
		for (const pid of [...descendants, child.pid]) {
			try { process.kill(-pid, signal); } catch { /* not a process-group leader */ }
			try { process.kill(pid, signal); } catch { /* already exited */ }
		}
	};
}

// Only observable actions/results are logged. Never write thinking blocks, images,
// or whole agent_end message arrays (which repeat the entire worker conversation).
export function workerProgress(dir, { onTool } = {}) {
	const path = workerFiles(dir).progress;
	if (!existsSync(path)) writeFileSync(path, "", { mode: 0o600 });
	const decoder = new StringDecoder("utf8");
	let pending = "";
	const record = (event) => {
		let value;
		if (event.type === "tool_execution_start") {
			onTool?.(event.toolName, event.args);
			value = { event: event.type, tool: event.toolName, call: event.toolCallId, args: event.args };
		} else if (event.type === "tool_execution_end") {
			const text = (event.result?.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
			value = { event: event.type, tool: event.toolName, call: event.toolCallId, failed: event.isError, result: text.slice(0, 8_000) };
		} else if (event.type === "turn_end") {
			const message = event.message;
			value = { event: event.type, stopReason: message?.stopReason, error: message?.errorMessage };
		}
		if (value) appendFileSync(path, `${JSON.stringify({ time: new Date().toISOString(), ...value })}\n`, { mode: 0o600 });
	};
	return (chunk) => {
		pending += decoder.write(chunk);
		let newline;
		while ((newline = pending.indexOf("\n")) !== -1) {
			const line = pending.slice(0, newline);
			pending = pending.slice(newline + 1);
			let event;
			try { event = JSON.parse(line); } catch { continue; }
			record(event);
		}
	};
}

export function summarizeWorkerAction(entry) {
	if (!entry || typeof entry !== "object") return "";
	if (typeof entry.summary === "string" && entry.summary.trim()) return entry.summary.trim();
	const tool = typeof entry.tool === "string" ? entry.tool : "";
	const args = entry.args;
	if (tool === "bash" && args && typeof args === "object" && typeof args.command === "string") {
		const cmd = args.command.trim();
		const cuaMatch = cmd.match(/cua-driver\s+call\s+([a-z0-9_-]+)/i);
		if (cuaMatch) return `cua-driver ${cuaMatch[1]}`;
		const egoMatch = cmd.match(/ego-browser\s+([a-z0-9_-]+)/i);
		if (egoMatch) return `ego-browser ${egoMatch[1]}`;
		return cmd.split(/\r?\n/, 1)[0].slice(0, 96);
	}
	if (tool === "read" && args && typeof args === "object" && typeof args.path === "string") {
		return `read ${args.path.split("/").pop()}`;
	}
	if (tool) return tool;
	return "";
}

export function readWorkerProgressSteps(dir, limit = 12) {
	if (!dir) return [];
	const progressPath = workerFiles(dir).progress;
	if (!existsSync(progressPath)) return [];
	let raw = "";
	try { raw = readFileSync(progressPath, "utf8"); } catch { return []; }
	const steps = [];
	for (const line of raw.split(/\r?\n/)) {
		if (!line.trim()) continue;
		let entry;
		try { entry = JSON.parse(line); } catch { continue; }
		if (entry.event === "tool_execution_start" || entry.event === "aside_step") {
			const summary = summarizeWorkerAction(entry);
			if (summary) {
				steps.push({
					time: typeof entry.time === "string" ? entry.time : null,
					tool: typeof entry.tool === "string" ? entry.tool : "step",
					summary,
				});
			}
		} else if (entry.event === "tool_execution_end" && steps.length > 0) {
			steps[steps.length - 1].done = true;
			if (entry.failed) steps[steps.length - 1].failed = true;
		}
	}
	return limit > 0 ? steps.slice(-limit) : steps;
}

export function parseAsideStderrToProgress(stderrText) {
	if (typeof stderrText !== "string" || !stderrText.trim()) return [];
	const clean = stderrText.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
	const steps = [];
	for (const rawLine of clean.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		if (/^(?:aside\s+)?session(?:\s+id)?\s*[:= ]/i.test(line)) continue;
		const toolMatch = line.match(/^(?:▸|•|-|tool(?:_call)?[:\s]+|→)?\s*([a-z_][a-z0-9_.-]{1,40})\s*(?:\((.*)\)|[:\s]+(.*))?$/i);
		if (toolMatch && /^(?:navigate|goto|open|click|type|fill|scroll|search|fetch|screenshot|snapshot|read|eval|browser|page|tab|wait|extract|bash)/i.test(toolMatch[1])) {
			const detail = (toolMatch[2] || toolMatch[3] || "").trim().slice(0, 96);
			steps.push({
				event: "aside_step",
				tool: toolMatch[1],
				summary: detail ? `${toolMatch[1]}: ${detail}` : toolMatch[1],
			});
		}
	}
	return steps;
}
