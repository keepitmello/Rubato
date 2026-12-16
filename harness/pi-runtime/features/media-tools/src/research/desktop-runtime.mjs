import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { driverHealth } from "./cua-health.mjs";
import { requestWorkerStop, watchWorkerStop, workerFiles } from "./worker-control.mjs";

export async function acquireDesktopLease({ lockPath, signal, onWaiting, loadSQLite = () => import("node:sqlite") }) {
	const { DatabaseSync } = await loadSQLite();
	if (typeof DatabaseSync !== "function") throw new Error("Desktop ownership requires node:sqlite");
	const db = new DatabaseSync(lockPath);
	try {
		db.exec("PRAGMA busy_timeout = 0");
		let waiting = false;
		for (;;) {
			signal.throwIfAborted();
			try { db.exec("BEGIN IMMEDIATE"); break; }
			catch (error) {
				if (error.errcode !== 5) throw error;
				if (!waiting) onWaiting?.();
				waiting = true;
				await sleep(125, undefined, { signal });
			}
		}
		if (!db.isOpen || !db.isTransaction) throw new Error("SQLite lease cannot be verified");
		return { get held() { return db.isOpen && db.isTransaction; }, release() { if (db.isOpen) db.close(); } };
	} catch (error) { db.close(); throw error; }
}

const exec = promisify(execFile);
export function nativeDriver(env, run = exec) {
	return async (tool, args = {}) => {
		const { stdout } = await run("cua-driver", ["call", tool, JSON.stringify(args)], { env, timeout: 2500, windowsHide: true });
		const data = JSON.parse(stdout);
		if (!data || data.error || data.ok === false || data.effect === "refused") throw new Error("Cua Driver refused " + tool);
		return data;
	};
}

// Only a process holding desktop.sqlite may read or replace this ledger. A crash
// leaves at most one owned public name; never end the user's unrelated sessions.
function recoverOwner(path) {
	if (!existsSync(path)) return;
	const owner = JSON.parse(readFileSync(path, "utf8"));
	if (!/^rubato-[a-f0-9]{32}$/.test(owner?.session)) throw new Error("Invalid desktop session ledger");
	return owner;
}

export function savePrivateJson(path, value) {
	const temp = path + "." + randomUUID();
	writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
	try { renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
}

export const uncertainResult = (detail) => ({ ok: false, code: "delivery_uncertain", delivery_uncertain: true,
	error: ["Desktop delivery uncertain. Inspect the current application state before starting a new task. Do not replay the previous action.", detail].filter(Boolean).join(" ") });

async function startSession(call, session, platform, env, signal) {
	if (platform === "darwin") {
		const glide = Number(env.RUBATO_CUA_GLIDE_MS);
		try {
			return await call("start_session", {
				session,
				cursor_badge: { show_session_label: false },
				cursor_motion: {
					timing: "fixed",
					glide_duration_ms: Number.isInteger(glide) && glide > 0 && glide <= 5000 ? glide : 30,
					dwell_after_click_ms: 0,
					arc_size: 0,
					idle_hide_ms: 3000,
				},
			});
		} catch {
			// start_session creates or returns the same label. Retry without optional visuals.
			signal.throwIfAborted();
		}
	}
	return call("start_session", { session });
}

export async function withDesktop({ root, dir, timeoutMs, call, platform = process.platform, env = process.env }, run) {
	mkdirSync(root, { recursive: true, mode: 0o700 });
	// Register before queuing: emergency Stop covers the active worker AND waiters.
	// The tray never receives a job path or a command, just an opaque mailbox name.
	const session = "rubato-" + randomUUID().replaceAll("-", "");
	const registry = join(root, "desktop-workers");
	mkdirSync(registry, { recursive: true, mode: 0o700 });
	const entry = join(registry, session + ".json");
	const interrupt = join(registry, session + ".stop");
	savePrivateJson(entry, { pid: process.pid });
	const forwardStop = () => {
		if (!existsSync(interrupt)) return;
		try { requestWorkerStop(dir); }
		catch { process.emit("SIGTERM", "SIGTERM"); }
	};
	const timer = setInterval(forwardStop, 50);
	timer.unref();
	const stop = new AbortController();
	const cancel = () => stop.abort(new Error("Desktop worker stopped"));
	const unwatch = watchWorkerStop(dir, cancel);
	process.once("SIGTERM", cancel);
	process.once("SIGINT", cancel);
	const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]);
	const ledger = join(root, "desktop-owner.json");
	const pending = join(dir, "desktop-pending");
	const files = workerFiles(dir);
	let lease, owned = false, started = false, result;
	try {
		lease = await acquireDesktopLease({ lockPath: join(root, "desktop.sqlite"), signal });
		if (existsSync(pending)) return uncertainResult();
		forwardStop();
		if (existsSync(files.stop)) return { ok: false, stopped: true, error: "Desktop worker stopped" };
		const health = driverHealth(await call("health_report", {}));
		if (health.incompatible || health.inactive) throw new Error("Cua Driver needs a compatible, active desktop session");
		if (health.accessibilityDenied) throw new Error("Grant Cua Driver Accessibility in Settings > Permissions");
		const previous = recoverOwner(ledger);
		if (previous) {
			// Revoke the orphan's public session even if its detached provider survived.
			// Do not release a new task onto that desktop until the provider exits.
			await call("end_session", { session: previous.session });
			if (Number.isSafeInteger(previous.child) && previous.child > 0) {
				try { process.kill(previous.child, 0); throw new Error("Previous desktop worker is still running"); }
				catch (error) { if (error.code !== "ESRCH") throw error; }
			}
			rmSync(ledger);
		}
		signal.throwIfAborted();
		if (existsSync(files.stop)) return { ok: false, stopped: true, error: "Desktop worker stopped" };
		const owner = { session, pid: process.pid };
		savePrivateJson(ledger, owner);
		owned = true;
		await startSession(call, session, platform, env, signal);
		signal.throwIfAborted();
		forwardStop();
		if (existsSync(files.stop)) return { ok: false, stopped: true, error: "Desktop worker stopped" };
		writeFileSync(pending, session, { flag: "wx", mode: 0o600 });
		started = true;
		result = await run(session, child => {
			try { savePrivateJson(ledger, { ...owner, child }); }
			catch (error) {
				// Never leave a detached provider running when ownership could not be recorded.
				if (child) try { process.kill(child, "SIGKILL"); } catch { /* already gone */ }
				throw error;
			}
		});
		if (result.delivery_uncertain || result.code === "delivery_uncertain" || (!result.ok &&
			(result.stopped || result.timedOut || result.toolCalls || result.partialSteps?.length))) {
			result = { ...result, ...uncertainResult(result.error) };
		} else rmSync(pending, { force: true });
	} catch (error) {
		if (started) result = uncertainResult(error.message);
		else if (stop.signal.aborted) result = { ok: false, stopped: true, error: "Desktop worker stopped" };
		else throw error;
	} finally {
		try {
			if (owned) {
				await call("end_session", { session });
				rmSync(ledger);
			}
		} catch (error) {
			// Leave the public name for bounded reconciliation on the next lease.
			if (!result?.delivery_uncertain) {
				if (result?.ok) throw error;
				if (result) result.error = [result.error, error.message].filter(Boolean).join("; ");
			}
		} finally {
			lease?.release();
			clearInterval(timer);
			unwatch();
			process.off("SIGTERM", cancel);
			process.off("SIGINT", cancel);
			rmSync(entry, { force: true });
			rmSync(interrupt, { force: true });
		}
	}
	return result;
}
