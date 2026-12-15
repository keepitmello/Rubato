// One-shot workers keep files, not resumable sessions. A stop request is acknowledged
// only after the child exits; callers must not take over the UI before that receipt.
import { rmSync, lstatSync, readdirSync, openSync, fsyncSync, closeSync, appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";
import { execFileSync } from "node:child_process";

export const workerFiles = (dir) => ({
	cuaState: join(dir, "cua-state.json"),
	progress: join(dir, "progress.jsonl"),
	stop: join(dir, "worker-stop"),
	result: join(dir, "worker-result.json"),
	session: join(dir, "worker-session.jsonl"),
});

// Registration is a hint. The server reopens and verifies the job before issuing any handle.
export function announceDesktop(dir, home) {
	let busy = false;
	const announce = async () => {
		if (busy) return;
		busy = true;
		try {
			const { url, token } = JSON.parse(readFileSync(join(home, ".rubato/t3-local-bridge.json"), "utf8"));
			const endpoint = new URL("/rubato/browser-mirror/worker-register", url);
			if (endpoint.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) return;
			await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(1500),
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ dir, pid: process.pid }) });
		} catch { /* Headless reads don't require a bridge. */ }
		finally { busy = false; }
	};
	void announce();
	const startup = setTimeout(announce, 350);
	startup.unref();
	const timer = setInterval(announce, 5000);
	timer.unref();
	return () => { clearTimeout(startup); clearInterval(timer); };
}

export function saveWorkerResult(dir, result) {
	const path = workerFiles(dir).result;
	writeFileSync(`${path}.tmp`, JSON.stringify(result), { mode: 0o600 });
	renameSync(`${path}.tmp`, path);
}

export function readCuaCheckpoint(dir) {
	const file = workerFiles(dir).cuaState;
	if (!existsSync(file)) return null;
	try {
		const state = JSON.parse(readFileSync(file, "utf8"));
		if (state?.version === 1 && typeof state.unresolved === "boolean") return state;
	} catch { /* Corrupt state cannot authorize replay. */ }
	return { unresolved: true };
}

export function saveCuaCheckpoint(dir, state) {
	const file = workerFiles(dir).cuaState;
	writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600, flush: true });
	renameSync(file + ".tmp", file);
	if (process.platform !== "win32") {
		const fd = openSync(dir, "r");
		try { fsyncSync(fd); } finally { closeSync(fd); }
	}
}

export function requestWorkerStop(dir) {
	const files = workerFiles(dir);
	if (existsSync(files.result)) return false;
	try { writeFileSync(files.stop, "", { mode: 0o600, flag: "wx" }); }
	catch (error) { if (error.code !== "EEXIST") throw error; }
	return true;
}

export async function stopWorker(dir, { signal, timeoutMs = 10_000 } = {}) {
	const files = workerFiles(dir);
	signal?.throwIfAborted();
	requestWorkerStop(dir);
	const deadline = Date.now() + timeoutMs;
	while (!existsSync(files.result)) {
		if (Date.now() >= deadline) throw new Error("Worker stop is not confirmed. Do not take over its UI yet.");
		await sleep(100, undefined, { signal });
	}
	return JSON.parse(readFileSync(files.result, "utf8"));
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
export function workerProcessCleanup(child, { platform = process.platform, exec = execFileSync } = {}) {
	const descendants = new Set();
	return (signal = "SIGTERM") => {
		if (!Number.isInteger(child.pid) || child.pid <= 0) return;
		if (platform === "win32") {
			if (child.exitCode != null || child.signalCode != null) return;
			try {
				exec(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
					["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5_000 });
			} catch { child.kill?.(signal); }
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
export function workerProgress(dir) {
	const path = workerFiles(dir).progress;
	if (!existsSync(path)) writeFileSync(path, "", { mode: 0o600 });
	const decoder = new StringDecoder("utf8");
	let pending = "";
	const record = (event) => {
		let value;
		if (event.type === "tool_execution_start") {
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
		if (entry.event === "desktop" && Number.isFinite(entry.since) && typeof entry.app === "string") {
			const { phase, step, planSize, since, seq } = entry;
			const app = entry.app.slice(0, 128);
			const label = { planning: "계획 중", observing: "화면 확인 중", acting: "실행 중", verifying: "결과 확인 중",
				awaiting_approval: "승인 대기", foreground_active: "앞에서 제어 중", waiting: "순서 대기" }[phase] ?? phase;
			const summary = [app, step ? step + "/" + planSize : "", label].filter(Boolean).join(" · ");
			steps.push({ tool: "desktop", time: new Date(since).toISOString(), summary, phase, step, planSize, since, seq, app });
		} else if (entry.event === "tool_execution_start" || entry.event === "aside_step") {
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

export function desktopResolution(state) {
	const resolution = state?.resolution;
	if (!["controller_verified", "user_confirmed", "ended"].includes(resolution)) return;
	return { ok: resolution !== "ended", backend: "cua", resolution, retryAllowed: false,
		answer: resolution === "user_confirmed" ? "User confirmed completion (not controller verified)." :
			resolution === "controller_verified" ? "Controller verified the expected value by readback." : undefined,
		error: resolution === "ended" ? "Task closed without verifying completion. Do not repeat." : undefined };
}

export function uncertainDesktopResult(checkpoint) {
	return { ok: false, backend: "cua", blocked: true, uncertain: true, code: "delivery_uncertain", delivery_uncertain: true, retryAllowed: false,
		lastVerified: checkpoint?.lastVerified?.id, pendingAction: checkpoint?.pending?.id,
		error: "Uncertain desktop effect. Do not repeat or re-delegate this action. Reconcile read-only first." };
}

// Recheck under the desktop lease: two jobs can have been queued before the first lost its reply.
export function unresolvedSibling(dir) {
	if (!/^[a-f0-9-]{36}$/i.test(basename(dir))) return false;
	return readdirSync(dirname(dir), { withFileTypes: true }).some(entry => {
		if (!entry.isDirectory() || entry.name === basename(dir) || !/^[a-f0-9-]{36}$/i.test(entry.name)) return false;
		const state = readCuaCheckpoint(join(dirname(dir), entry.name));
		return !!(state?.pending || state?.unresolved);
	});
}

// Only prune expendable files. Retain checkpoints, resolutions and job identities even after expiry.
export function sweepDesktopArtifacts(dir, now = Date.now()) {
	if (!/^[a-f0-9-]{36}$/i.test(basename(dir))) return;
	const root = dirname(dir);
	try {
		const entries = readdirSync(root, { withFileTypes: true });
		const start = Math.floor(Math.random() * entries.length);
		for (let i = 0; i < Math.min(entries.length, 64); i++) {
			const entry = entries[(start + i) % entries.length];
			if (!entry.isDirectory() || entry.name === basename(dir) || !/^[a-f0-9-]{36}$/i.test(entry.name)) continue;
			const run = join(root, entry.name);
			const files = workerFiles(run);
			try {
				const stat = lstatSync(files.result);
				if (!stat.isFile() || now - stat.mtimeMs < 86400000) continue;
				const result = JSON.parse(readFileSync(files.result, "utf8"));
				if (result.backend !== "cua" || result.uncertain || result.delivery_uncertain) continue;
				const state = JSON.parse(readFileSync(files.cuaState, "utf8"));
				if (state.version !== 1 || state.pending || state.unresolved !== false || state.approval) continue;
				for (const file of [files.progress, files.session, join(run, "prompt.md"), join(run, "response.md")]) rmSync(file, { force: true });
				// Keep the durable duplicate-prevention state. A settled summary never needs an answer or a driver trace.
				if (now - stat.mtimeMs > 7 * 86400000 && !result.compact) {
					saveWorkerResult(run, { backend: "cua", ok: result.ok === true, compact: true,
						stopped: result.stopped === true, lastVerified: state.lastVerified?.id });
				}
			} catch { /* Incomplete, unreadable or concurrent job: leave it alone. */ }
		}
	} catch { /* Cleanup is never a prerequisite for delivery. */ }
}
