// One-shot workers keep files, not resumable sessions. A stop request is acknowledged
// only after the child exits; callers must not take over the UI before that receipt.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";
import { execFileSync } from "node:child_process";

export const workerFiles = (dir) => ({
	progress: join(dir, "progress.jsonl"),
	stop: join(dir, "worker-stop"),
	result: join(dir, "worker-result.json"),
});

export function saveWorkerResult(dir, result) {
	const path = workerFiles(dir).result;
	writeFileSync(`${path}.tmp`, JSON.stringify(result), { mode: 0o600 });
	renameSync(`${path}.tmp`, path);
}

export async function stopWorker(dir, { signal, timeoutMs = 10_000 } = {}) {
	const files = workerFiles(dir);
	signal?.throwIfAborted();
	if (!existsSync(files.result)) writeFileSync(files.stop, "", { mode: 0o600 });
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
export function workerProgress(dir) {
	const path = workerFiles(dir).progress;
	writeFileSync(path, "", { mode: 0o600 });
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
