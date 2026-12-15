// Untrusted model proposals. Authority comes from the task scope, never from an AX label or predicate.
const keys = (value, names) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(k => names.includes(k));
export const text = value => typeof value === "string" && value.length <= 4096 && value.isWellFormed();
const predicate = p => keys(p, ["role", "name", "value"]) && text(p.role) && text(p.name) && (p.value === undefined || text(p.value));
const list = value => Array.isArray(value) && value.length && value.length <= 16 && value.every(s => text(s) && s.length && s.length <= 200);
const actions = new Map([
	["fill", ["text", text]], ["type", ["text", s => text(s) && s.length && !/[\p{Cc}]/u.test(s)]],
	["press", ["key", text]], ["hotkey", ["keys", list]], ["menu", ["path", list]],
	["scroll", ["direction", s => ["up", "down", "left", "right"].includes(s)]], ["click", []],
]);
export function validatePlan(plan) {
	if (!keys(plan, ["observation", "steps", "expect"]) || !Array.isArray(plan.steps) || !plan.steps.length || plan.steps.length > 8 ||
		(plan.expect !== undefined && !predicate(plan.expect))) throw new Error("Invalid desktop plan");
	for (const step of plan.steps) {
		if (keys(step, ["wait_for", "timeout_ms"]) && predicate(step.wait_for) && (step.timeout_ms === undefined ||
			(Number.isInteger(step.timeout_ms) && step.timeout_ms > 0 && step.timeout_ms <= 3000))) continue;
		const spec = actions.get(step?.op);
		if (step?.op === "click" && step.point && keys(step, ["op", "point", "ref", "expect"]) && /^e\d+$/.test(step.ref) &&
			keys(step.point, ["space", "x", "y"]) && step.point.space === "zoom" && [step.point.x, step.point.y].every(Number.isInteger) &&
			plan.steps.length === 1 && predicate(step.expect)) continue;
		if (!spec || !/^e\d+$/.test(step.ref) || !keys(step, ["ref", "op", "expect", ...spec.slice(0, 1)]) ||
			(spec.length && !spec[1](step[spec[0]])) || (step.expect !== undefined && !predicate(step.expect))) throw new Error("Invalid desktop step");
	}
}

export function classifyAction(grant, control, step) {
	if (control.disabled || !control.token || control.protected || control.composing || grant.source || !actions.has(step.op)) return "deny";
	if (step.op === "hotkey" && step.keys.some(k => /^(c|x|v|insert)$/i.test(k))) return "deny";
	if (grant.panel) {
		const { blocksTask, matchesTask, effect, identity } = grant.panel;
		return blocksTask && matchesTask && effect === "dismiss" && identity === control.identity && step.op === "click" ? "allow" : "deny";
	}
	if (grant.remote) {
		// The only automatic remote input is a wheel event over the named viewport, never local chrome or keys.
		return grant.navigate && step.op === "scroll" && control.name === grant.remote.landmark &&
			/^(AX)?(ScrollArea|Image|Group)$/.test(control.role) && step.expect?.role === "visualText" && step.expect.name.trim() ? "allow" : "approve";
	}
	const label = control.name ?? "";
	const route = step.op === "menu" ? step.path.join(" > ") : label;
	if (/password|passcode|securityagent|keychain|credential|authentication|touch id|비밀번호|암호|인증|접근성 권한/i.test(route)) return "deny";
	if (control.web || control.terminal || /terminal|iterm|powershell|console|remote desktop|anydesk/i.test(grant.app) ||
		/send|delete|submit|buy|pay|publish|overwrite|save|settings|account|purchase|전송|삭제|저장|설정|결제|게시|계정/i.test(route)) return "approve";
	const search = grant.navigate && (/^(AX)?SearchField$/.test(control.role) ||
		/^(AX)?TextField$/.test(control.role) && /^(search|filter|검색|필터)$/i.test(label));
	const navigation = /^(back|forward|home|library|search|filter|play|pause|next track|previous track|show sidebar|hide sidebar|reveal|show in finder|뒤로|앞으로|홈|검색|재생|일시 정지|사이드바 보기|사이드바 가리기)$/i;
	if (grant.navigate && step.op === "menu" && step.path.length === 2 && /^(view|go|playback|보기|이동|재생)$/i.test(step.path[0]) && navigation.test(step.path[1])) return "allow";
	if (grant.navigate && step.op === "click" && /^(AX)?(Button|MenuItem|Row|Cell|ListItem)$/.test(control.role) && navigation.test(label)) return "allow";
	const draft = search || grant.editDraft && /^(AX)?(TextArea|TextField)$/.test(control.role);
	if (draft && step.op === "click" && !step.point && !step.expect) return "focus";
	if (step.op === "fill" || step.op === "type") return draft ? "allow" : "approve";
	if (!grant.navigate && !draft) return "approve";
	if (step.op === "click" && /^(AX)?Tab$/.test(control.role)) return "allow";
	if (step.op === "scroll" && /^(AX)?(ScrollArea|Table|List)$/.test(control.role)) return "allow";
	if (draft && step.op === "press" && /^(left|right|up|down)$/.test(step.key)) return "allow";
	if (draft && step.op === "hotkey" && step.keys.length === 2 && ["cmd", "ctrl"].includes(step.keys[0]) && step.keys[1] === "a") return "allow";
	// A trusted embedding may bind an exact reversible route. No grant is accepted from the Pi tool channel.
	if (grant.routes?.some(route => route.identity === control.identity && route.op === step.op &&
		["menu", "click"].includes(step.op) && JSON.stringify(route.path) === JSON.stringify(step.path))) return "allow";
	return "approve";
}

export function* chunks(text, limit = 128) {
	let part = "";
	for (const { segment } of new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(text)) {
		if (segment.length > limit) throw new Error("Grapheme exceeds transport budget");
		if (part.length + segment.length > limit) { yield part; part = ""; }
		part += segment;
	}
	if (part) yield part;
}

export function expectedValue(control, step) {
	if (step.op === "fill") return step.text;
	if (step.op === "type") {
		const { location, length } = control.range ?? {};
		const value = control.value ?? "";
		if (control.value === "" && !control.range) return step.text;
		if (![location, length].every(n => Number.isInteger(n) && n >= 0) || location + length > value.length)
			throw new Error("Unknown text selection");
		const result = value.slice(0, location) + step.text + value.slice(location + length);
		if (!result.isWellFormed()) throw new Error("Invalid selection boundary");
		return result;
	}
	if (step.op === "click" && /^(AX)?Tab$/.test(control.role)) return "1";
}

export function actionRequest({ pid, window_id }, action, foreground = false) {
	const base = { pid, window_id, delivery_mode: foreground ? "foreground" : "background" };
	if (action.op === "menu") return ["invoke_menu", { ...base, path: action.path }];
	const params = { ...base, element_token: action.token, ui_tree_revision: action.revision };
	switch (action.op) {
		case "fill": delete params.delivery_mode; return ["set_value", { ...params, value: action.text }];
		case "type": return ["type_text", { ...params, text: action.text, literal: true }];
		case "click": return ["click", action.pixel ? { ...base, from_zoom: true, x: action.pixel.x, y: action.pixel.y } : params];
		case "scroll": return ["scroll", { ...params, direction: action.direction }];
		case "hotkey": return ["hotkey", { ...params, keys: action.keys }];
		case "press": return ["press_key", { ...params, key: action.key }];
		default: throw new Error("Unsupported input");
	}
}
