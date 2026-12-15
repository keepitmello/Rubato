import { projectObservation } from "./observation.mjs";

function checkBox({ x1, y1, x2, y2, space }) {
	if (space !== "screenshot" || ![x1, y1, x2, y2].every(n => Number.isInteger(n) && n >= 0 && n <= 32768) ||
		x1 >= x2 || y1 >= y2) throw new Error("Expected screenshot pixel corners");
}

// The driver's crop includes padding. Never let the padded image cross a remote viewport.
export function checkRemote(remote, box, frame) {
	checkBox(box);
	const { viewport, landmark, peer } = remote;
	checkBox(viewport);
	const dx = Math.ceil((box.x2 - box.x1) / 5), dy = Math.ceil((box.y2 - box.y1) / 5);
	if (!peer || !landmark || frame.title !== peer || !frame.elements.some(e => e.label === landmark &&
		JSON.stringify(e.screenshot_frame) === JSON.stringify(remote.frame)) ||
		box.x1 - dx < viewport.x1 || box.x2 + dx > viewport.x2 || box.y1 - dy < viewport.y1 || box.y2 + dy > viewport.y2)
		throw new Error("Remote session or viewport changed");
}

export function createVisualSurface({ driver, allowed, clock, remote, check }) {
	let cache, mapping, captures = 0;
	const cooldown = new Map();
	function authorize() {
		check();
		if (!allowed()) { cache = mapping = undefined; throw new Error("Visual crops disabled"); }
	}
	async function geometry(target) {
		const w = (await driver.windows({ pid: target.pid })).find(w => w.pid === target.pid && w.window_id === target.window_id);
		if (!w?.is_on_screen || w.on_current_space === false || !w.bounds) throw new Error("Window not visible");
		return { title: w.title, key: JSON.stringify([w.pid, w.window_id, w.bounds, w.space_ids, w.current_space_id]) };
	}
	async function inspect(target, state, box) {
		authorize();
		if (state.protectedContent || state.modalDepth || state.coverage.walk !== "complete" || state.coverage.projection !== "complete")
			throw new Error("Protected or incomplete window");
		if (box) checkBox(box);
		if (remote && !box) throw new Error("Remote workspace requires a scoped crop");
		const { key, title } = await geometry(target);
		authorize();
		if (cache?.id !== state.id || cache.key !== key) {
			if (clock() - (cooldown.get(target) ?? -Infinity) < 1000) return { signal: "slow_or_loading" };
			if (++captures > 12) throw new Error("Capture budget exceeded");
			cooldown.set(target, clock());
			mapping = undefined;
			const frame = await driver.capture(target);
			authorize();
			const projected = projectObservation(frame);
			if (projected.protectedContent || projected.truncated || frame.modal || !frame.capture_id || frame.display_only)
				throw new Error("Unsafe capture");
			cache = { id: state.id, key, frame };
		}
		const { frame } = cache;
		if (!box) {
			if (!cache.regions) {
				let regions;
				try { regions = await driver.regions(frame.capture_id); } catch { regions = []; }
				authorize();
				cache.regions = (regions ?? []).slice(0, 12).filter(r => !r.protected && !r.secure).map(r => ({
					text: typeof r.text === "string" ? r.text.slice(0, 160) : undefined,
					kind: r.kind === "icon" ? "icon" : "text", bounds: r.bounds ?? r.bbox,
				}));
			}
			return { visual: true, space: "capture", regions: cache.regions, ...(!cache.regions.length ? { next: "zoom" } : {}) };
		}
		if (remote) checkRemote(remote, box, { ...frame, title });
		mapping = undefined;
		const image = await driver.zoom(target, box);
		authorize();
		if (image?.mimeType !== "image/jpeg" || !image.data || image.data.length > 512000) throw new Error("Invalid zoom");
		mapping = { id: state.id, key, title };
		return { visual: true, space: "zoom", image: { type: "image", mimeType: image.mimeType, data: image.data } };
	}
	return {
		inspect, invalidate() { mapping = cache = undefined; },
		async consume(target, state, point) {
			authorize();
			const last = mapping;
			mapping = undefined;
			const { key, title } = await geometry(target);
			authorize();
			if (last?.id !== state.id || key !== last.key || title !== last.title || point.space !== "zoom" ||
				![point.x, point.y].every(n => Number.isInteger(n) && n >= 0 && n < 500)) throw new Error("Stale zoom");
			return { from_zoom: true, x: point.x, y: point.y };
		},
	};
}
