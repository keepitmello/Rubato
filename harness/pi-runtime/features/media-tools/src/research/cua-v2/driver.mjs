import { driverHealth } from "./health.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { workerProcessCleanup } from "../worker-control.mjs";
import { actionRequest } from "./actions.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export function captureRefusal(data) {
	const error = data?.screenshot_error ?? data?.error;
	if (error?.code === "direct_capture_consent_required" ||
		(error?.code === "px_capture_unavailable" && /^direct_capture_consent_required(?:\b|:)/.test(error.reason))) {
		return Object.assign(desktopFailure("screen_recording_required"), { reason: "direct_capture_consent_required" });
	}
}

export function desktopFailure(code, message = code, candidates) {
	return Object.assign(new Error(message), { desktopCode: code, candidates });
}

export async function preflight(executable, signal, run = promisify(execFile), wait = delay) {
	const options = { signal, timeout: 3000 };
	async function running() {
		try { return /daemon is running/i.test((await run(executable, ["status"], options)).stdout); }
		catch (error) {
			if (["ENOENT", "EACCES"].includes(error.code)) throw desktopFailure("driver_missing");
			return false;
		}
	}
	try {
		if (!await running()) {
			await run("/usr/bin/open", ["-g", "-a", "/Applications/CuaDriver.app"], options);
			for (const ms of [150, 300, 600, 1200, 2400]) {
				await wait(ms, undefined, { signal });
				if (await running()) break;
				if (ms === 2400) throw desktopFailure("daemon_unavailable");
			}
		}
		const status = JSON.parse((await run(executable, ["permissions", "status", "--json"], options)).stdout);
		const granted = value => value === true || value?.granted === true;
		if (!granted(status.accessibility)) throw desktopFailure("accessibility_required");
		let report;
		try { report = JSON.parse((await run(executable, ["call", "health_report"], options)).stdout); }
		catch { signal?.throwIfAborted(); } // Optional on older drivers; permission status is still mandatory.
		const health = driverHealth(report);
		if (health.incompatible || health.inactive) throw desktopFailure("daemon_unavailable");
		if (health.accessibilityDenied) throw desktopFailure("accessibility_required");
		return !health.screenDenied && (granted(status.screen_recording) || granted(status.screenRecording));
	} catch (error) { throw error.desktopCode ? error : desktopFailure("daemon_unavailable"); }
}

const protectedApp = /securityagent|keychain|consent\.exe|password|loginwindow|authorization|authenticator|coreauth|securityui|systempreferences|system settings|암호|키체인/i;
export function safeLabel(value) {
	return String(value ?? "").replace(/https?:\/\/\S+|\S+@\S+|\d{5,}|\S{24,}|[\p{C}]/gu, "…").slice(0, 56);
}

const effects = new Set(["confirmed", "partial", "unverifiable", "suspected_noop", "refused"]);
export function normalizeDriverResult(result) {
	let data = result.structuredContent;
	if (!data) {
		try { data = JSON.parse(result.content?.find((part) => part.type === "text")?.text); } catch { data = {}; }
	}
	const effect = data?.effect;
	const requiresReadback = /-2520[056]\b/.test(JSON.stringify([data?.error, data?.code, result.isError && result.content]));
	const image = result.content?.find(p => p.type === "image" && p.mimeType === "image/jpeg");
	return { data, image, requiresReadback, effect: effects.has(effect) ? effect : "unknown", failed: !!result.isError || data?.ok === false };
}

// The SDK ends stdin first. On Windows a hard kill of just the parent at
// the SDK's two-second deadline could orphan the MCP-owned runtime.
export async function closeDriverTransport(client, transport, { platform = process.platform, timers = globalThis, cleanup = workerProcessCleanup } = {}) {
	const pid = transport.pid;
	if (platform !== "win32" || !pid) return client.close();
	const terminateTree = cleanup({ pid }, { platform });
	const watchdog = timers.setTimeout(terminateTree, 1750);
	try { await client.close(); }
	finally { timers.clearTimeout(watchdog); }
}

export function createCuaDriver({ executable = "cua-driver", args = ["mcp"], session, signal, platform = process.platform }) {
	const client = new Client({ name: "rubato-computer-use", version: "2" });
	const transport = new StdioClientTransport({ command: executable, args, stderr: "ignore" });
	let visualAllowed = true;
	let connected = false, calls = 0;
	let baseline;
	async function call(name, params, options = {}) {
		if (name !== "end_session" && ++calls > 160) throw new Error("Driver budget exceeded");
		const result = await client.callTool({ name, arguments: { ...params, session: params.session ?? session } }, undefined,
			{ timeout: 4500, signal, ...options });
		const normalized = normalizeDriverResult(result);
		if (params.include_screenshot) {
			const refusal = captureRefusal(normalized.data);
			if (refusal) throw refusal;
		}
		if (normalized.failed && !normalized.requiresReadback && !normalized.data?.effect &&
			(normalized.data?.error?.code ?? normalized.data?.code) === "background_unavailable") normalized.effect = "refused";
		if (normalized.failed && !normalized.requiresReadback && normalized.effect !== "refused") throw new Error("Driver request failed: " + name);
		return normalized;
	}
	async function windows(filter) {
		const { data } = await call("list_windows", { ...filter, on_screen_only: false });
		const list = Array.isArray(data) ? data : data?.windows;
		if (!Array.isArray(list)) throw new Error("Missing structured window list");
		return list.filter((w) => w.kind !== "window_sharing_indicator");
	}
	async function resolveApp(app) {
		try {
			const { data } = await call("list_apps", {});
			const list = Array.isArray(data) ? data : data?.apps;
			if (!Array.isArray(list)) return null;
			const needle = app.toLowerCase();
			const matches = list.filter((a) => a
				&& (a.name?.toLowerCase() === needle || a.bundle_id?.toLowerCase() === needle));
			if (matches.length > 1) throw desktopFailure("target_ambiguous");
			return matches[0];
		} catch (error) { if (error.desktopCode) throw error; return null; }
	}
	return {
		windows,
		async connect() {
			if (platform === "darwin" && args[0] === "mcp") visualAllowed = await preflight(executable, signal);
			try { await client.connect(transport, { timeout: 5000, signal }); }
			catch (error) { throw desktopFailure(error.code === "ENOENT" ? "driver_missing" : "daemon_unavailable"); }
			connected = true;
		},
		async startSession() {
			// Preserve the installed theme and its reduced-motion preference (auto by default).
			const result = await call("start_session", platform === "darwin" ? {
				cursor_badge: { show_session_label: false }, cursor_motion: { idle_hide_ms: 3000 },
			} : {});
			if (result.failed || result.effect === "refused") throw desktopFailure("daemon_unavailable");
			if (platform === "darwin") {
				try { await call("set_agent_cursor_enabled", { enabled: true }); }
				catch { signal?.throwIfAborted(); } // Cursor overlay is optional; AX is independent.
			}
		},
		async reconcileSession(previous) {
			try {
				const result = await call("end_session", { session: previous }, { timeout: 1500 });
				return !result.failed && result.effect !== "refused";
			} catch { return false; }
		},
		async checkBoundary(target, foreground) {
			const current = (await windows({ pid: target.pid })).find(w => w.pid === target.pid && w.window_id === target.window_id);
			if (!current || current.on_current_space === false || current.is_on_screen === false ||
				(target.current_space_id != null && target.current_space_id !== current.current_space_id) ||
				JSON.stringify(target.space_ids) !== JSON.stringify(current.space_ids) ||
				JSON.stringify(target.bounds) !== JSON.stringify(current.bounds)) throw desktopFailure("target_changed");
			if (foreground) {
				const { data } = await call("list_apps", {});
				const active = (Array.isArray(data) ? data : data.apps)?.find(app => app.active === true);
				if (active?.pid !== target.pid) throw desktopFailure("target_changed");
			}
		},
		async discoverTarget({ app, title, launchIfClosed = false }) {
			if (!app || protectedApp.test(app)) throw desktopFailure("target_changed");
			let matchedApp = await resolveApp(app);
			if (matchedApp && protectedApp.test(`${matchedApp.name} ${matchedApp.bundle_id}`)) throw desktopFailure("target_changed");
			const closed = !!matchedApp && (matchedApp.running === false || !matchedApp.pid);
			const bundle = matchedApp?.bundle_id;
			if (closed) {
				if (!launchIfClosed || platform !== "darwin" || !/^[\w-]+(?:\.[\w-]+)+$/.test(bundle)) throw desktopFailure("app_not_running");
				try { await call("launch_app", { bundle_id: bundle }); }
				catch { throw desktopFailure("app_not_running"); }
			}
			let found = [];
			for (const ms of closed ? [150, 300, 600, 1200, 2400] : [0]) {
				if (closed) {
					await delay(ms, undefined, { signal });
					matchedApp = await resolveApp(bundle);
					if (matchedApp?.bundle_id !== bundle || !matchedApp.pid || matchedApp.running === false) continue;
				}
				found = (await windows(matchedApp ? { pid: matchedApp.pid } : { app })).filter(w =>
					(matchedApp ? w.pid === matchedApp.pid : w.app_name?.toLowerCase() === app.toLowerCase()) &&
					(!title || w.title === title) && (w.layer ?? 0) === 0 && !protectedApp.test(w.app_name));
				if (found.length) break;
			}
			if (!found.length) throw desktopFailure(title ? "target_changed" : "app_not_running");
			const visible = found.filter(w => w.is_on_screen && w.on_current_space !== false);
			const pool = visible.length ? visible : found;
			const titled = pool.filter(w => typeof w.title === "string" && w.title.trim().length > 0);
			const narrowed = pool.length === 1 ? pool : titled.length === 1 ? titled : pool;
			const [w] = narrowed;
			if (narrowed.length !== 1 || !Number.isInteger(w.pid) || !Number.isInteger(w.window_id)) throw desktopFailure("target_ambiguous", "Unique target window required", narrowed.slice(0, 5).map(w => ({ title: safeLabel(w.title), windowId: w.window_id })));
			return { current_space_id: w.current_space_id, bounds: w.bounds, space_ids: w.space_ids, on_current_space: w.on_current_space, pid: w.pid, window_id: w.window_id, title: w.title, app: matchedApp?.name || w.app_name, displayApp: w.app_name, bundleId: matchedApp?.bundle_id };
		},
		async capture({ pid, window_id }) {
			if (!visualAllowed) throw desktopFailure("screen_recording_required");
			const { data } = await call("get_window_state", { pid, window_id, tree_format: "elements", max_elements: 500,
				max_depth: 35, timeout_ms: 1500, include_screenshot: true, display_only: false });
			if (!data.capture_id || data.display_only || data.screenshot_error || data.screenshot_frame_valid === false ||
				(data.pid != null && data.pid !== pid) || (data.window_id != null && data.window_id !== window_id)) throw new Error("Invalid capture");
			return data;
		},
		async regions(capture_id) {
			const { data } = await call("parse_visual_regions", { capture_id, options: { max_regions: 12 } });
			return data.regions;
		},
		async zoom({ pid, window_id }, { x1, y1, x2, y2 }) {
			const { image } = await call("zoom", { pid, window_id, x1, y1, x2, y2 });
			return image;
		},
		async observe(target, { wait = false, query, expanded, incremental = false, signal: requestSignal = signal } = {}) {
			const { pid, window_id } = target;
			const [max_elements, max_depth, timeout_ms] = query ? [24, 30, 400] : expanded ? [500, 35, 1500] : wait ? [80, 12, 200] : [250, 25, 800];
			const profile = { pid, window_id, include_screenshot: false, tree_format: "elements", query, max_elements, max_depth, timeout_ms };
			const key = JSON.stringify(profile);
			const previous = incremental && baseline?.key === key ? baseline.data : undefined;
			async function fetch(since) {
				const { data } = await call("get_window_state", { ...profile, since }, { signal: requestSignal });
				if (!data?.snapshot_id || !Array.isArray(data.elements) || data.degraded_reason || data.modal || data.screen_locked || data.locked ||
					(data.pid != null && data.pid !== pid) || (data.window_id != null && data.window_id !== window_id)) throw new Error("Invalid target snapshot");
				return data;
			}
			let data = await fetch(previous?.snapshot_id);
			if (previous && data.since_status === "no_change" && data.elements.length === 0 && !/reindexed:/.test(data.tree_diff)) {
				// Passive polling only. Never invent current element tokens from previous row numbers.
				data = { ...previous, ...data, elements: previous.elements.map(e => ({ ...e, element_token: undefined })) };
			} else if (["diff", "no_change"].includes(data.since_status)) {
				// Changed rows do not establish deletion/reindex coverage. Reground before evaluating the target.
				data = await fetch();
			}
			baseline = { key, data };
			return { ...data, pid, window_id, query };
		},
		perform({ pid, window_id }, action, requestSignal = signal, foreground = false) {
			// Never fall through to typing into the globally focused element.
			if (["type", "fill"].includes(action.op) && !action.token) throw desktopFailure("target_changed");
			const [name, params] = actionRequest({ pid, window_id }, action, foreground);
			return call(name, params, { signal: requestSignal });
		},
		verify({ pid, window_id }, expect) {
			return call("verify_state", { pid, window_id, expect, include_screenshot: false });
		},
		async endSession() {
			if (!connected) return;
			const result = await call("end_session", {}, { timeout: 2000, signal: undefined });
			if (result.failed || result.effect === "refused") throw desktopFailure("daemon_unavailable");
		},
		async close() { connected = false; baseline = undefined; await closeDriverTransport(client, transport, { platform }); },
	};
}
