import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { processIdentity, processesAlive } from "./desktop-process.mjs";
import { driverHealth } from "./cua-health.mjs";
import { saveWorkerResult, workerError, requestWorkerStop, watchWorkerStop, workerFiles } from "./worker-control.mjs";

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
export function nativeDriver(env, run = exec, deadline = Infinity) {
	return async (tool, args = {}) => {
		// Cleanup has its own bounded grace period even after execution expires.
		const timeout = tool === "end_session" ? 2500 : Math.min(2500, deadline - Date.now());
		if (timeout <= 0) throw new Error("Desktop deadline exceeded");
		let data, refused = false;
		try {
			const { stdout } = await run("cua-driver", ["call", tool, JSON.stringify(args)], { env, timeout, windowsHide: true });
			data = JSON.parse(stdout);
		} catch (error) {
			try { data = JSON.parse(error.stdout); }
			catch { throw new Error(workerError(error.stderr || error)); }
			refused = Boolean(data?.error || data?.ok === false || data?.effect === "refused" || data?.code || data?.detail || data?.message || data?.reason);
			if (!refused) throw new Error(workerError(error));
		}
		if (!data || refused || data.error || data.ok === false || data.effect === "refused") {
			const message = data?.error?.message ?? data?.message;
			const extra = data?.error?.detail ?? data?.detail;
			const detail = [
				data?.error?.code ?? data?.code,
				message,
				extra && extra !== message ? extra : null,
				typeof data?.error === "string" ? data.error : data?.reason,
				data?.error?.field ?? data?.field,
			].filter(value => typeof value === "string" || typeof value === "number").join(": ");
			throw new Error(workerError("Cua Driver refused " + tool + ": " + detail));
		}
		return data;
	};
}

// Only the holder of desktop.sqlite replaces this ledger. Electron may inspect
// its stamped process identities after a crash. Never end unrelated sessions.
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

const DAEMON_STOPPED_RE = /daemon is not running|cannot connect.*daemon|econnrefused|no such file or directory.*cua-driver\.sock/i;
const HEALTH_UNSUPPORTED_RE = /(?:unknown|unsupported|unrecognized|not supported|no such|method not found|invalid).*(?:tool|method|command|health_report)|health_report.*(?:unknown|unsupported|unrecognized|not supported|not found)/i;
const MAC_DRIVER_APP = "/Applications/CuaDriver.app";

async function checkDriverHealth(call, platform, signal, launchDaemon, wait = sleep) {
	const verify = report => {
		const health = driverHealth(report);
		if (health.incompatible || health.inactive) throw new Error("Cua Driver needs a compatible, active desktop session");
		if (health.accessibilityDenied) throw new Error("Grant Cua Driver Accessibility in Settings > Permissions");
	};
	const attempt = async () => {
		try {
			verify(await call("health_report", {}));
			return;
		} catch (error) {
			if (HEALTH_UNSUPPORTED_RE.test(error.message)) return;
			throw error;
		}
	};
	try {
		await attempt();
		return;
	} catch (error) {
		if (platform !== "darwin" || !DAEMON_STOPPED_RE.test(error.message)) throw error;
		const launcher = launchDaemon ?? (existsSync(MAC_DRIVER_APP)
			? () => exec("/usr/bin/open", ["-g", "-a", MAC_DRIVER_APP], { signal, timeout: 3000 })
			: null);
		if (!launcher) throw error;
		await launcher();
		let lastError = error;
		for (const ms of [150, 300, 600, 1200, 2400]) {
			await wait(ms, undefined, { signal });
			try {
				await attempt();
				return;
			} catch (retryError) {
				lastError = retryError;
				if (!DAEMON_STOPPED_RE.test(retryError.message)) throw retryError;
			}
		}
		throw lastError;
	}
}

const START_OPTION_FIELD_RE = /cursor_(?:motion|badge)|glide_duration_ms|show_session_label|dwell_after_click_ms|arc_size|idle_hide_ms/i;
const START_OPTION_UNSUPPORTED_RE = /unsupported|not supported|unknown|unexpected|unrecognized|additional propert/i;

function isUnsupportedStartOption(error) {
	return START_OPTION_FIELD_RE.test(error.message) && START_OPTION_UNSUPPORTED_RE.test(error.message);
}

async function startSession(call, session, platform, env, signal) {
	if (platform === "darwin") {
		const glide = Number(env.RUBATO_CUA_GLIDE_MS);
		const withBadge = { session, cursor_badge: { show_session_label: false } };
		// cua-driver 0.88.0+ removed cursor_motion from start_session; only send it when explicitly
		// requested via RUBATO_CUA_GLIDE_MS for older drivers, falling back to cursor_badge then bare session.
		const attempts = Number.isInteger(glide) && glide > 0 && glide <= 5000
			? [{
				...withBadge,
				cursor_motion: {
					timing: "fixed",
					glide_duration_ms: glide,
					dwell_after_click_ms: 0,
					arc_size: 0,
					idle_hide_ms: 3000,
				},
			}, withBadge]
			: [withBadge];
		for (const args of attempts) {
			try {
				return await call("start_session", args);
			} catch (error) {
				if (!isUnsupportedStartOption(error)) throw error;
				// start_session creates or returns the same label. Retry with fewer optional visuals.
				signal.throwIfAborted();
			}
		}
	}
	return call("start_session", { session });
}

export async function withDesktop({ root, dir, timeoutMs, deadline = Date.now() + timeoutMs, call, platform = process.platform, env = process.env, tier, wasDispatched, launchDaemon, wait }, run) {
	mkdirSync(root, { recursive: true, mode: 0o700 });
	// Register before queuing: emergency Stop covers the active worker AND waiters.
	// The tray never receives a job path or a command, just an opaque mailbox name.
	const session = "rubato-" + randomUUID().replaceAll("-", "");
	const registry = join(root, "desktop-workers");
	mkdirSync(registry, { recursive: true, mode: 0o700 });
	const entry = join(registry, session + ".json");
	const interrupt = join(registry, session + ".stop");
	const worker = processIdentity(process.pid);
	savePrivateJson(entry, worker);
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
	const remaining = () => Math.max(0, deadline - Date.now());
	const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(remaining())]);
	const ledger = join(root, "desktop-owner.json");
	const pending = join(dir, "desktop-pending");
	const files = workerFiles(dir);
	let lease, owned = false, started = false, result, owner, fenced = false;
	try {
		if (!remaining()) throw new Error("Desktop deadline exceeded");
		lease = await acquireDesktopLease({ lockPath: join(root, "desktop.sqlite"), signal });
		if (existsSync(pending)) return uncertainResult();
		forwardStop();
		if (existsSync(files.stop)) return { ok: false, stopped: true, error: "Desktop worker stopped" };
		await checkDriverHealth(call, platform, signal, launchDaemon, wait);
		const previous = recoverOwner(ledger);
		if (previous) {
			// Revoke the orphan's public session even if its detached provider survived.
			// Do not release a new task onto that desktop until the provider exits.
			await call("end_session", { session: previous.session });
			if (await processesAlive(previous.providers)) throw new Error("Previous desktop provider is still running");
			if (!previous.providers && Number.isSafeInteger(previous.child) && previous.child > 0) {
				try { process.kill(previous.child, 0); throw new Error("Previous desktop worker is still running"); }
				catch (error) { if (error.code !== "ESRCH") throw error; }
			}
			rmSync(ledger);
		}
		signal.throwIfAborted();
		if (existsSync(files.stop)) return { ok: false, stopped: true, error: "Desktop worker stopped" };
		owner = { session, worker, providers: [] };
		savePrivateJson(ledger, owner);
		owned = true;
		await startSession(call, session, platform, env, signal);
		signal.throwIfAborted();
		forwardStop();
		if (existsSync(files.stop)) return { ok: false, stopped: true, error: "Desktop worker stopped" };
		writeFileSync(pending, session, { flag: "wx", mode: 0o600 });
		started = true;
		result = await run(session, (child, tree) => {
			try {
				owner.providers = tree ?? [processIdentity(child)].filter(Boolean);
				savePrivateJson(ledger, owner);
				return owner.providers[0];
			} catch (error) {
				// Never leave a detached provider running when ownership could not be recorded.
				if (child) try { process.kill(child, "SIGKILL"); } catch { /* already gone */ }
				throw error;
			}
		}, remaining);
		if (result.ok) {
			// A verified delivery survives a cleanup error or a crash before stdout flushes.
			// A delivery receipt is not proof that control has been released.
			saveWorkerResult(dir, { ...result, backend: "cua", tier, session, shutdownConfirmed: false });
		}
		if (!result.ok && (result.delivery_uncertain || result.code === "delivery_uncertain" ||
			(wasDispatched?.() ?? Boolean(result.toolCalls || result.partialSteps?.length)))) {
			result = { ...result, ...uncertainResult(result.error) };
		} else rmSync(pending, { force: true });
	} catch (error) {
		if (result?.ok) result.cleanupError = workerError(error);
		else if (started && (wasDispatched?.() ?? true)) result = uncertainResult(workerError(error));
		else if (started) {
			rmSync(pending, { force: true });
			result = { ok: false, error: workerError(error), stopped: stop.signal.aborted };
		}
		else if (stop.signal.aborted) result = { ok: false, stopped: true, error: "Desktop worker stopped" };
		else throw error;
	} finally {
		try {
			if (owned) {
				fenced = true;
				fenced = result?.shutdownConfirmed === false || await processesAlive(owner.providers);
				await call("end_session", { session });
				if (fenced) throw new Error("Desktop provider exit not confirmed");
				rmSync(ledger);
			}
		} catch (error) {
			// Leave the public name for bounded reconciliation on the next lease.
			if (!result?.delivery_uncertain) {
				if (result?.ok) result.cleanupError ??= workerError(error);
				else if (result) result.error = [result.error, workerError(error)].filter(Boolean).join("; ");
			}
		} finally {
			lease?.release();
			clearInterval(timer);
			unwatch();
			process.off("SIGTERM", cancel);
			process.off("SIGINT", cancel);
			if (!fenced) {
				rmSync(entry, { force: true });
				rmSync(interrupt, { force: true });
			}
		}
	}
	return { ...result, session, shutdownConfirmed: !fenced };
}
