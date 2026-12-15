import { projectObservation } from "./observation.mjs";

function numericBounds(box) {
	if (Array.isArray(box)) return box.length === 4 && box.every(Number.isFinite) ? box : undefined;
	if (box) return Object.fromEntries(Object.entries(box).filter(([k, v]) => ["x", "y", "width", "height"].includes(k) && Number.isFinite(v)));
}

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

function paddedInside(box, frame) {
	if (!frame) return false;
	const { x, y, width, height } = frame;
	const dx = Math.ceil((box.x2 - box.x1) / 5), dy = Math.ceil((box.y2 - box.y1) / 5);
	return [x, y, width, height].every(Number.isFinite) && box.x1 - dx >= x && box.x2 + dx <= x + width &&
		box.y1 - dy >= y && box.y2 + dy <= y + height;
}

function bindRemote(remote, frame, title) {
	const matches = frame.elements.filter(e => e.label === remote.landmark && e.screenshot_frame);
	if (!remote.peer || remote.peer !== title || matches.length !== 1) throw new Error("Remote peer not uniquely identified");
	const bounds = matches[0].screenshot_frame;
	const { x, y, width, height } = bounds;
	const viewport = { space: "screenshot", x1: x, y1: y, x2: x + width, y2: y + height };
	checkBox(viewport);
	return { ...remote, frame: bounds, viewport };
}

export function createVisualSurface({ driver, allowed, clock, remote, check }) {
	let captureDenied;
	let cache, mapping, boundRemote, captures = 0;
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
		if (captureDenied) throw captureDenied;
		if (box) checkBox(box);

		const { key, title } = await geometry(target);
		authorize();
		if (cache?.id !== state.id || cache.key !== key || cache.title !== title) {
			if (clock() - (cooldown.get(target) ?? -Infinity) < 1000) return { signal: "slow_or_loading" };
			if (++captures > 12) throw new Error("Capture budget exceeded");
			cooldown.set(target, clock());
			mapping = undefined;
			let frame;
			try { frame = await driver.capture(target); }
			catch (error) {
				cache = mapping = undefined;
				if (error.desktopCode === "screen_recording_required") captureDenied = error;
				throw error;
			}
			authorize();
			const projected = projectObservation(frame);
			if (projected.protectedContent || projected.truncated || frame.modal || !frame.capture_id || frame.display_only)
				throw new Error("Unsafe capture");
			cache = { id: state.id, key, title, frame };
		}
		const { frame } = cache;
		if (remote) {
			const current = bindRemote(remote, frame, title);
			boundRemote ??= current;
			if (JSON.stringify(current) !== JSON.stringify(boundRemote)) throw new Error("Remote viewport changed");
			if (box) checkRemote(boundRemote, box, { ...frame, title });
		}
		if (!box) {
			if (!cache.regions) {
				let regions;
				try { regions = await driver.regions(frame.capture_id); } catch { regions = []; }
				authorize();
				cache.regions = (Array.isArray(regions) ? regions : []).slice(0, 12).filter(r => !r.protected && !r.secure).map(r => ({
					text: typeof r.text === "string" ? r.text.slice(0, 160) : undefined,
					kind: r.kind === "icon" ? "icon" : "text", bounds: numericBounds(r.bounds ?? r.bbox),
				}));
			}
			const regions = remote ? cache.regions.filter(({ bounds }) => {
				const { x, y, width, height } = bounds ?? {};
				const { x1, y1, x2, y2 } = boundRemote.viewport;
				return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 &&
					x >= x1 && y >= y1 && x + width <= x2 && y + height <= y2;
			}) : cache.regions;
			return { visual: true, space: "capture", viewport: boundRemote?.viewport, regions, ...(!regions.length ? { next: "zoom" } : {}) };
		}
		mapping = undefined;
		const image = await driver.zoom(target, box);
		authorize();
		if (image?.mimeType !== "image/jpeg" || !image.data || image.data.length > 512000) throw new Error("Invalid zoom");
		const after = await geometry(target);
		authorize();
		if (after.key !== key || after.title !== title) throw new Error("Window changed during zoom");
		mapping = { id: state.id, key, title, box, image: image.data, at: clock(), capture: projectObservation(frame) };
		return { visual: true, space: "zoom", image: { type: "image", mimeType: image.mimeType, data: image.data } };
	}
	return {
		inspect,
		async remoteRead(target, state, expected) {
			const result = await inspect(target, state);
			if (result.signal || !result.regions?.length) return null;
			const [surface] = cache.frame.elements.filter(e => e.label === remote.landmark && e.screenshot_frame);
			const current = await geometry(target);
			authorize();
			if (current.key !== cache.key || current.title !== remote.peer) throw new Error("Remote session changed");
			if (!surface?.element_token?.startsWith(cache.frame.snapshot_id + ":")) throw new Error("Unbound remote viewport");
			return { token: surface.element_token, revision: cache.frame.ui_tree_revision,
				found: result.regions.some(r => r.kind === "text" && r.text === expected) };
		},
		binding() {
			if (!mapping) throw new Error("Stale zoom");
			const { key, title, box, image } = mapping;
			return { key, title, box, image };
		},
		invalidate() { mapping = cache = undefined; },
		async consume(target, state, point, control) {
			authorize();
			const last = mapping;
			mapping = undefined;
			const { key, title } = await geometry(target);
			authorize();
			if (last?.id !== state.id || clock() - last.at > 5000 || key !== last.key || title !== last.title || point.space !== "zoom" ||
				![point.x, point.y].every(n => Number.isInteger(n) && n >= 0 && n < 500)) throw new Error("Stale zoom");
			// No coordinate arithmetic against a desktop frame, and no unrestricted click in an opaque surface.
			if (control) {
				const matching = last.capture.controls.filter(c => c.identity === control.identity);
				if (matching.length !== 1 || matching[0].value !== control.value || !paddedInside(last.box, matching[0].pixels))
					throw new Error("Zoom not confined to the authorized control");
			}
			return { from_zoom: true, x: point.x, y: point.y };
		},
	};
}
