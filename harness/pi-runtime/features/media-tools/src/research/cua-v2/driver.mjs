import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const effects = new Set(["confirmed", "partial", "unverifiable", "suspected_noop", "refused"]);
export function normalizeDriverResult(result) {
	let data = result.structuredContent;
	if (!data) {
		try { data = JSON.parse(result.content?.find((part) => part.type === "text")?.text); } catch { data = {}; }
	}
	const effect = data?.effect;
	return { data, effect: effects.has(effect) ? effect : "unknown", failed: !!result.isError || data?.ok === false };
}

export function createCuaDriver({ executable = "cua-driver", args = ["mcp", "--text-only"], session, signal }) {
	const client = new Client({ name: "rubato-computer-use", version: "2" });
	const transport = new StdioClientTransport({ command: executable, args, stderr: "ignore" });
	let connected = false;
	async function call(name, params, options = {}) {
		const result = await client.callTool({ name, arguments: { ...params, session } }, undefined,
			{ timeout: 4500, signal, ...options });
		const normalized = normalizeDriverResult(result);
		if (normalized.failed && normalized.effect !== "refused") throw new Error("Driver request failed: " + name);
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
			const [w] = found;
			if (found.length !== 1 || !Number.isInteger(w.pid) || !Number.isInteger(w.window_id)) throw new Error("Unique target window required");
			return { pid: w.pid, window_id: w.window_id, title: w.title, app: matchedApp?.name || w.app_name, displayApp: w.app_name, bundleId: matchedApp?.bundle_id };
		},
		async observe(target, { wait = false, signal: requestSignal = signal } = {}) {
			const { pid, window_id } = target;
			const list = await windows({ pid });
			const expectedAppName = target.displayApp ?? target.app;
			if (!list.some((w) => w.pid === pid && w.window_id === window_id && w.app_name === expectedAppName && w.title === target.title)
				|| list.some((w) => w.is_on_screen !== false && (w.layer === 8 || /sheet|dialog|modal/i.test(w.kind)))) {
				throw new Error("Target changed or modal appeared");
			}
			const { data } = await call("get_window_state", { pid, window_id, include_screenshot: false, tree_format: "elements",
				max_elements: wait ? 80 : 250, max_depth: wait ? 12 : 25, timeout_ms: wait ? 200 : 800 }, { signal: requestSignal });
			if (!data?.snapshot_id || !Array.isArray(data.elements) || data.degraded_reason || data.modal ||
				(data.pid != null && data.pid !== pid) || (data.window_id != null && data.window_id !== window_id)) throw new Error("Invalid target snapshot");
			return data;
		},
		perform({ pid, window_id }, action, requestSignal = signal) {
			const params = { pid, window_id, element_token: action.token };
			if (action.op === "fill") return call("set_value", { ...params, value: action.text }, { signal: requestSignal });
			if (action.op === "click") return call("click", { ...params, delivery_mode: "background" }, { signal: requestSignal });
			throw new Error("Unsupported input");
		},
		verify({ pid, window_id }, expect) {
			return call("verify_state", { pid, window_id, expect, include_screenshot: false });
		},
		async endSession() {
			if (connected) await call("end_session", {}, { timeout: 2000, signal: undefined });
		},
		async close() { connected = false; await client.close(); },
	};
}
