import { workerProcessCleanup } from "../worker-control.mjs";
import { actionRequest } from "./actions.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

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
	let connected = false, calls = 0;
	let baseline;
	async function call(name, params, options = {}) {
		if (name !== "end_session" && ++calls > 160) throw new Error("Driver budget exceeded");
		const result = await client.callTool({ name, arguments: { ...params, session } }, undefined,
			{ timeout: 4500, signal, ...options });
		const normalized = normalizeDriverResult(result);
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
			const matches = list.filter((a) => a && a.running !== false && Number.isInteger(a.pid)
				&& (a.name?.toLowerCase() === needle || a.bundle_id?.toLowerCase() === needle));
			return matches.length === 1 ? matches[0] : null;
		} catch { return null; }
	}
	return {
		windows,
		async connect() {
			await client.connect(transport, { timeout: 5000, signal });
			connected = true;
		},
		async discoverTarget({ app, title }) {
			if (!app || /securityagent|keychain|consent\.exe|password|loginwindow/i.test(app)) throw new Error("Protected or missing target");
			const matchedApp = await resolveApp(app);
			const found = matchedApp
				? (await windows({ pid: matchedApp.pid })).filter((w) => w.pid === matchedApp.pid
					&& (!title || w.title === title) && (w.layer ?? 0) === 0)
				: (await windows({ app })).filter((w) => w.app_name?.toLowerCase() === app.toLowerCase()
					&& (!title || w.title === title) && (w.layer ?? 0) === 0);
			if (matchedApp && /securityagent|keychain|consent\.exe|loginwindow/i.test(`${matchedApp.name} ${matchedApp.bundle_id}`))
				throw new Error("Protected target");
			const visible = found.filter(w => w.is_on_screen && w.on_current_space !== false);
			const pool = visible.length ? visible : found;
			const titled = pool.filter(w => typeof w.title === "string" && w.title.trim().length > 0);
			const narrowed = pool.length === 1 ? pool : titled.length === 1 ? titled : pool;
			const [w] = narrowed;
			if (narrowed.length !== 1 || !Number.isInteger(w.pid) || !Number.isInteger(w.window_id)) throw new Error("Unique target window required");
			return { bounds: w.bounds, space_ids: w.space_ids, on_current_space: w.on_current_space, pid: w.pid, window_id: w.window_id, title: w.title, app: matchedApp?.name || w.app_name, displayApp: w.app_name, bundleId: matchedApp?.bundle_id };
		},
		async capture({ pid, window_id }) {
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
		perform({ pid, window_id }, action, requestSignal = signal) {
			const [name, params] = actionRequest({ pid, window_id }, action);
			return call(name, params, { signal: requestSignal });
		},
		verify({ pid, window_id }, expect) {
			return call("verify_state", { pid, window_id, expect, include_screenshot: false });
		},
		async endSession() {
			if (connected) await call("end_session", {}, { timeout: 2000, signal: undefined });
		},
		async close() { connected = false; baseline = undefined; await closeDriverTransport(client, transport, { platform }); },
	};
}
