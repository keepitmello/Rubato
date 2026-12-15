function visible(control) {
	const { ref, role, name, value } = control;
	return { ref, role, name: name.slice(0, 160), value: value?.slice(0, 512) };
}

export function projectObservation(raw, previous) {
	const generation = (previous?.generation ?? 0) + 1;
	const controls = [];
	for (const e of raw.elements) {
		if (/^(AX)?(Sheet|Dialog|AlertDialog)$/i.test(e.role)) throw new Error("Unexpected modal");
		if (e.secure || e.is_secure || e.protected || /secure|password|passcode/i.test([e.role, e.subrole, e.label].join(" "))) continue;
		const token = e.element_token;
		controls.push({ ref: "e" + controls.length, role: String(e.role), name: String(e.label ?? ""),
			value: e.value == null ? undefined : String(e.value), parent: e.parent_index,
			token: token?.startsWith(raw.snapshot_id + ":") ? token : null });
	}
	const countsKnown = Number.isInteger(raw.total_element_count) && Number.isInteger(raw.returned_element_count);
	const incomplete = raw.elements_complete === false && (!countsKnown || raw.returned_element_count < raw.total_element_count);
	return { generation, id: "o" + generation, controls, truncated: !!raw.truncated || incomplete };
}

export function resolveReference(state, observation, ref) {
	const control = state?.controls.find((item) => item.ref === ref);
	if (!control || state.id !== observation) throw new Error("Stale observation");
	return control;
}

export function comparePreconditions(before, after) {
	// Deliberately omit z-order, frontmost, focus, geometry and transient driver tokens.
	return before.controls.length === after.controls.length && before.controls.every((a, index) => {
		const b = after.controls[index];
		return a.role === b.role && a.name === b.name && a.parent === b.parent && a.value === b.value;
	});
}

export function evaluatePostcondition(state, predicate) {
	const matches = state.controls.filter((c) => c.role === predicate.role && c.name === predicate.name);
	if (matches.length === 1 && (predicate.value === undefined || matches[0].value === predicate.value)) return "satisfied";
	return state.truncated || matches.length > 1 ? "unknown" : "unsatisfied";
}

export function redactObservation(state, ref) {
	const controls = ref ? [resolveReference(state, state.id, ref)] : state.controls;
	const rows = [];
	let budget = 4096;
	for (const control of controls) {
		const row = visible(control);
		budget -= JSON.stringify(row).length;
		if (budget < 0) break;
		rows.push(row);
	}
	return { observation: state.id, controls: rows, truncated: state.truncated || rows.length < controls.length };
}
