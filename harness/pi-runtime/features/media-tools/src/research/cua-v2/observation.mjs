function visible(control) {
	const { ref, role, name, value } = control;
	return { ref, role, name: name.slice(0, 160), value: value?.slice(0, 512) };
}

// Nested sheets are scoped by ancestry, not dialog text. Unknown owners never inherit the root grant.
export function modalStack(raw) {
	const stack = [];
	const parents = new Map(raw.elements.map((e, i) => [e.element_index ?? i, e]));
	for (const e of raw.elements) {
		if (!/^(AX)?(Sheet|Dialog|AlertDialog)$/.test(e.role)) continue;
		if (e.protected || e.secure || /Alert|Security|Authentication/.test(e.role + e.subrole) || !e.element_token)
			throw new Error("Unexpected modal");
		let parent = parents.get(e.parent_index);
		for (let i = 0; parent && i < raw.elements.length && parent !== stack.at(-1); i++) parent = parents.get(parent.parent_index);
		if (stack.length && parent !== stack.at(-1)) throw new Error("Ambiguous modal");
		stack.push(e);
	}
	return stack;
}

// SwiftUI supplies semantic observations without element tokens. Never turn them into refs.
function nativeEvidence(items) {
	const rows = [];
	let budget = 2048;
	for (const item of Array.isArray(items) ? items.slice(0, 32) : []) {
		if (!item || item.protected || item.secure || item.is_secure ||
			/secure|password|passcode|암호|비밀번호/i.test([item.role, item.subrole, item.label].join(" "))) continue;
		const row = typeof item === "string" ? item.slice(0, 256) : {};
		if (typeof row === "string") {
			if (!row.trim()) continue;
		} else {
			for (const key of ["role", "label", "value", "text"]) {
				const value = item[key];
				if (typeof value === "string" && value.trim()) row[key] = value.slice(0, 256);
				else if (key === "value" && (Number.isFinite(value) || typeof value === "boolean")) row[key] = value;
			}
			if (!row.text && !row.label && row.value === undefined) continue;
		}
		budget -= JSON.stringify(row).length + 1;
		if (budget < 0) break;
		rows.push(row);
		if (rows.length === 8) break;
	}
	return rows;
}

export function projectObservation(raw, previous, { panels = false } = {}) {
	const stack = modalStack(raw);
	if (stack.length && !panels) throw new Error("Unexpected modal");
	const generation = (previous?.generation ?? 0) + 1;
	const controls = [];
	const byIndex = new Map(raw.elements.map((e, i) => [e.element_index ?? i, e]));
	let protectedContent = !!(raw.protected || raw.secure || raw.is_secure);
	if (protectedContent) throw new Error("Protected desktop surface");
	function ancestors(row) {
		const seen = new Set([row]);
		const path = [];
		for (let p = byIndex.get(row.parent_index); p && !seen.has(p); p = byIndex.get(p.parent_index)) {
			seen.add(p);
			if (p.secure || p.is_secure || p.protected || /secure|password|passcode/i.test([p.role, p.subrole, p.label].join(" "))) return null;
			path.push([p.role, p.identifier, /^(AX)?Window$/.test(p.role) ? null : p.label]);
		}
		return path;
	}
	for (const e of raw.elements) {
		const path = ancestors(e);
		if (stack.length && !path?.some(([role]) => role === stack.at(-1).role)) continue;
		if (!path || e.secure || e.is_secure || e.protected || /secure|password|passcode/i.test([e.role, e.subrole, e.label].join(" "))) { protectedContent = true; continue; }
		const token = e.element_token;
		controls.push({ ref: "e" + controls.length, role: String(e.role), name: String(e.label ?? ""),
			value: e.value == null ? undefined : String(e.value), identity: JSON.stringify([e.role, e.identifier, e.label === e.value && /Text/.test(e.role) ? null : e.label, path]),
			pixels: e.screenshot_frame, web: path.some(([role]) => role === "AXWebArea"), terminal: /terminal|console/i.test(e.subrole ?? ""),
			chrome: path.length === 1 && /^(AX)?Window$/.test(path[0][0]),
			disabled: e.enabled === false, composing: !!(e.marked_text || e.is_composing || e.marked_text_range?.length), range: e.selected_text_range,
			selection: JSON.stringify(e.selected_text_range ?? e.selection),
			token: typeof token === "string" && token.startsWith(raw.snapshot_id + ":") && (e.element_index == null || token === `${raw.snapshot_id}:${e.element_index}`) ? token : null });
	}
	const countsKnown = Number.isInteger(raw.total_element_count) && Number.isInteger(raw.returned_element_count);
	const incomplete = raw.elements_complete === false && (!countsKnown || raw.returned_element_count < raw.total_element_count);
	const contentControls = controls.filter(c => !/^(AX)?(Window|Group|WebArea|MenuBar|MenuBarItem|Menu|MenuItem)$/.test(c.role));
	const chromeOnly = contentControls.length > 0 && contentControls.length <= 3
		&& contentControls.every(c => /^(AX)?Button$/.test(c.role) && c.chrome);
	const observations = protectedContent ? [] : nativeEvidence(raw.observations);
	const coverage = {
		walk: raw.degraded_reason ? "unavailable" : raw.truncated ? "partial" : "complete",
		projection: incomplete || raw.query ? "partial" : "complete",
		modelViewLimited: false,
		content: raw.degraded_reason ? "unavailable" : (observations.length || contentControls.length && !chromeOnly) ? "semantic" : "sparse",
	};
	const context = JSON.stringify([raw.pid, raw.window_id, raw.document ?? raw.document_id ?? raw.document_url ?? raw.elements.find(e => e.role === "AXWindow")?.document, raw.modal_id, stack.map(e => [e.role, e.identifier, e.label])]);
	return { observations, modalDepth: stack.length, generation, id: "o" + generation, controls, coverage, protectedContent, context,
		revision: raw.ui_tree_revision, snapshot: raw.snapshot_id, truncated: coverage.walk !== "complete" || coverage.projection !== "complete" };
}

export function actionGuard(state, ref) {
	const { identity, value, selection } = resolveReference(state, state.id, ref);
	return { context: state.context, identity, value, selection };
}

export function rematch(state, guard, readback = false) {
	const matches = state.controls.filter(c => c.identity === guard.identity);
	const [control] = matches;
	if (guard.context !== state.context || matches.length !== 1 || !readback &&
		(control.value !== guard.value || control.selection !== guard.selection)) throw new Error("Target changed or ambiguous");
	return control;
}

export function resolveReference(state, observation, ref) {
	const control = state?.controls.find((item) => item.ref === ref);
	if (!control || state.id !== observation) throw new Error("Stale observation");
	return control;
}

export function evaluatePostcondition(state, predicate) {
	const matches = state.controls.filter((c) => c.role === predicate.role && c.name === predicate.name);
	if (matches.length === 1 && (predicate.value === undefined || matches[0].value === predicate.value)) return "satisfied";
	return state.truncated || matches.length > 1 ? "unknown" : "unsatisfied";
}

export function redactObservation(state, ref) {
	const controls = ref ? [resolveReference(state, state.id, ref)] : state.controls;
	const rows = [];
	let budget = 4096 - JSON.stringify(state.observations).length;
	for (const control of controls) {
		const row = visible(control);
		budget -= JSON.stringify(row).length;
		if (budget < 0) break;
		rows.push(row);
	}
	const coverage = { ...state.coverage, modelViewLimited: rows.length < controls.length };
	return { observations: state.observations, ...(state.modalDepth ? { signal: "interrupted_by_overlay", depth: state.modalDepth } : {}), observation: state.id, controls: rows, coverage, truncated: state.truncated || coverage.modelViewLimited };
}
