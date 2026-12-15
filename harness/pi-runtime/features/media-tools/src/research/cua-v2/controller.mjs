import { safeLabel, desktopFailure } from "./driver.mjs";
import { createVisualSurface } from "./visual.mjs";
import { chunks, classifyAction, expectedValue, text, validatePlan } from "./actions.mjs";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { actionGuard, rematch, evaluatePostcondition, projectObservation, redactObservation, resolveReference } from "./observation.mjs";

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

export function recoverCheckpoint(state) {
	return state?.pending || state?.unresolved ? "Uncertain" : state?.lastVerified ? "Verified" : "Fresh";
}

export const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function effectSeverity(control, step) {
	const label = step.op === "menu" ? step.path.join(" ") : control.name;
	if (/purchase|buy|pay|transfer|checkout|결제|송금|구매/i.test(label)) return "financial";
	if (/delete|remove|erase|trash|overwrite|삭제|휴지통|덮어쓰/i.test(label)) return "destructive";
	if (/send|전송|보내기/i.test(label)) return "send";
	if (!control.terminal && !control.web && /^(AX)?SearchField$/.test(control.role) && ["fill", "type"].includes(step.op)) return "reversible";
	return "consequential";
}

function intent(target, state, control, step, foreground, region) {
	const { app, bundleId, pid, window_id, title } = target;
	const targetDigest = fingerprint([app, bundleId, pid, window_id, title, actionGuard(state, control.ref),
		state.controls.map(c => [c.identity, c.value, c.selection])]);
	const route = step.op === "fill" ? "값 입력" : foreground ? "앞에서 실행" : "백그라운드";
	const destination = /^[\p{L}\p{N} ._-]{1,48}$/u.test(app ?? "") ? app : "Desktop";
	const effect = safeLabel(step.path?.join(" › ") || step.keys?.join("+") || step.key || (/Text/.test(control.role) ? "텍스트 입력" : control.name || "항목"));
	const actionDigest = fingerprint([targetDigest, route, step, region]);
	const severity = effectSeverity(control, step);
	const verb = { click: "클릭", type: "입력", fill: "내용 교체", menu: "메뉴 선택", press: "키 입력", hotkey: "단축키", scroll: "스크롤" }[step.op];
	return { targetDigest, actionDigest, kind: step.op, severity,
		redactedSummary: [destination, safeLabel(title), verb, effect, route, step.text && `${step.text.length}자`].filter(Boolean).join(" · ") };
}

export function createController({ park, wall = Date.now, grant, driver, target, source, lease, checkpoint, emitProgress = () => {}, signal,
	stopRequested = () => false, clock = Date.now, allowVisualCrops = () => false, incremental = true, reusePost = true, delay = sleep }) {
	const scope = Object.freeze(structuredClone(grant));
	const local = new AbortController();
	const cancelled = AbortSignal.any([signal, local.signal]);
	let destination = target, foreground = false, foregroundUsed = false;
	const surface = () => createVisualSurface({ driver, allowed: allowVisualCrops, clock, remote: scope.remote, check });
	let visual = surface();
	let finalGuard, state, answer, pending, lastVerified, blocker, visualRefusal;
	const completed = [];
	let remaining = scope.budget;
	let busy = false;
	function check(deadline = Infinity) {
		cancelled.throwIfAborted();
		if (!lease.held || stopRequested()) throw new Error("Desktop worker stopped");
		if (clock() >= deadline || clock() >= scope.expiresAt) throw desktopFailure("execution_timeout", "Desktop deadline exceeded");
	}
	function record(action, approval) {
		checkpoint({ version: 1, grantId: scope.id, expiresAt: scope.expiresAt, lastVerified, approval, pending: action, unresolved: !!action });
		pending = action;
	}
	async function read(requestSignal, wait = false, query, passive = wait) {
		visual.invalidate();
		check();
		return projectObservation(await driver.observe(target, { incremental: incremental && passive, query, wait, signal: requestSignal }), state, { panels: scope.navigate });
	}
	async function verifyFinal() {
		const fresh = await read(cancelled);
		if (finalGuard && target !== destination) return false;
		if (finalGuard) rematch(fresh, finalGuard);
		if (state.observations.length && !lastVerified && (fresh.protectedContent ||
			JSON.stringify(state.observations) !== JSON.stringify(fresh.observations))) return false;
		return fresh.context === state.context;
	}
	async function act(plan, phase) {
		validatePlan(plan);
		let approved, authorizedStep;
		const initial = state;
		const steps = plan.steps.flatMap(step => step.op === "type" ? [...chunks(step.text)].map(text => ({ logical: step, step: { ...step, text } })) : [{ logical: step, step }]);
		if (steps.length > remaining) throw new Error("Action budget exceeded");
		const guards = new Map();
		let reusable = false;
		for (const step of plan.steps) {
			if (!step.ref) continue;
			guards.set(step.ref, actionGuard(initial, step.ref));
			const control = resolveReference(initial, plan.observation, step.ref);
			const policy = classifyAction(scope, control, step);
			if ((initial.modalDepth && !scope.panel) || (source && target === source) || policy === "deny")
				throw new Error("Action requires authorization or is outside the draft scope");
		}
		const deadline = clock() + 10_000;
		const activeSignal = () => AbortSignal.any([cancelled, AbortSignal.timeout(Math.max(0, deadline - clock()))]);
		let planSignal = activeSignal();
		for (let index = 0; index < steps.length; index++) {
			const { step, logical } = steps[index];
			if (logical !== authorizedStep) approved = undefined;
			check(deadline);
			if (--remaining < 0) throw new Error("Action budget exceeded");
			emitProgress("acting", index + 1, steps.length);
			if (step.wait_for) {
				reusable = false;
				const until = Math.min(deadline, clock() + (step.timeout_ms ?? 3000));
				const waitSignal = AbortSignal.any([planSignal, AbortSignal.timeout(Math.max(0, until - clock()))]);
				for (const ms of [150, 300, 600, 900]) {
					if (evaluatePostcondition(state, step.wait_for) === "satisfied" || clock() + ms >= until) break;
					await delay(ms, undefined, { signal: waitSignal });
					check(until);
					state = await read(waitSignal, true);
				}
				if (evaluatePostcondition(state, step.wait_for) !== "satisfied") throw new Error("Wait condition not verified");
				continue;
			}
			const guard = guards.get(step.ref);
			const region = step.point ? visual.binding() : undefined;
			const reuse = reusable && reusePost && step.op === "fill" && guard?.identity === finalGuard?.identity;
			let fresh = (region || reuse) ? state : await read(planSignal);
			let control = rematch(fresh, guard);
			const policy = classifyAction(scope, control, step);
			if (policy === "focus") {
				// 0.73.7 omits native focus metadata. A physical click would move the caret.
				state = fresh;
				const next = steps[index + 1]?.step;
				if (next?.ref === step.ref && ["fill", "type"].includes(next.op)) continue;
				return { ...redactObservation(state), signal: "focus_unavailable", delivered: false,
					next: "Use fill directly on the field for an authorized replacement. No click required." };
			}
			if (policy === "deny" || (region && (!scope.navigate || !allowVisualCrops()))) throw new Error("Unauthorized target");
			async function requestPermission(routeOnly) {
				if (!park || scope.remote || pending || fresh.protectedContent) throw new Error("Action requires authorization or is outside the draft scope");
				const proposal = intent(target, fresh, control, logical, foreground, region);
				if (routeOnly) {
					proposal.kind = proposal.severity = "foreground";
					proposal.redactedSummary = `${safeLabel(target.app)} · 이 작업 동안 앞에서 제어 허용 (동작 승인은 별도)`;
				}
				visual.invalidate();
				const wake = await park(proposal, approval => record(null, approval), phase, cancelled);
				({ driver, lease, target, source } = wake);
				destination = target;
				visual = surface();
				planSignal = activeSignal();
				fresh = await read(planSignal);
				control = rematch(fresh, guard);
				if (region) await visual.inspect(target, fresh, region.box);
				if (fresh.protectedContent || classifyAction(scope, control, step) !== policy ||
					intent(target, fresh, control, logical, foreground, region && visual.binding()).actionDigest !== wake.approval.actionDigest)
					throw new Error("Approval target changed");
				state = fresh;
				return wake.approval;
			}
			if (policy === "approve" && !approved) {
				approved = await requestPermission(false);
				authorizedStep = logical;
			}
			const pixel = region ? await visual.consume(target, fresh, step.point, control) : undefined;
			const remote = scope.remote && step.op === "scroll";
			const before = remote ? await visual.remoteRead(target, fresh, step.expect.name) : undefined;
			if (remote) state = fresh;
			if (remote && !before) return { ...redactObservation(state), signal: "slow_or_loading" };
			if (before?.found) return { ...redactObservation(fresh), visual: true, alreadyVisible: true };
			if (step.op === "type" && !control.range && control.value !== "") {
				state = fresh;
				return { ...redactObservation(state), signal: "selection_unknown", delivered: false,
					next: "Cannot establish insertion point. Use fill only if replacement is authorized." };
			}
			const expected = expectedValue(control, step);
			if (expected === undefined && !["press", "hotkey"].includes(step.op) &&
				(!step.expect || evaluatePostcondition(fresh, step.expect) === "satisfied")) throw new Error("Distinct postcondition required");
			const action = { id: randomUUID(), kind: step.op, startedAt: wall(), generation: approved?.generation ?? completed.length + 1,
				redactedSummary: target ? intent(target, fresh, control, logical, foreground).redactedSummary : step.op };
			if (expected !== undefined && expected !== control.value && Number.isInteger(target?.pid)) {
				action.readback = { pid: target.pid, window: target.window_id,
					context: fingerprint([target.app, target.bundleId, target.title, fresh.context]),
					identity: fingerprint(control.identity), expected: fingerprint(expected) };
			}
			await driver.checkBoundary?.(target, foregroundUsed);
			check(deadline);
			record(action);
			try {
				check(deadline);
				planSignal.throwIfAborted();
				if (approved && wall() >= approved.expiresAt) throw desktopFailure("approval_expired");
			} catch (error) { record(null); throw error; }
			const dispatch = AbortSignal.any([planSignal, AbortSignal.timeout(4500)]);
			const response = await driver.perform(target, { ...step, pixel, token: before?.token ?? control.token, revision: before?.revision ?? fresh.revision }, dispatch, foreground);
			if (response.effect === "refused") {
				// Only contractually pre-dispatch errors release the pending intent.
				const reason = response.data?.error?.code ?? response.data?.code;
				if (reason === "background_unavailable" && !response.requiresReadback && step.op !== "fill" && !foreground) {
					record(null);
					await requestPermission(true);
					foreground = true;
					emitProgress("foreground_active");
					approved = authorizedStep = undefined;
					index--;
					continue;
				}
				if (!response.requiresReadback && ["stale_revision", "target_focus_unconfirmed"].includes(reason)) {
					record(null);
					state = await read(planSignal);
					return { ...redactObservation(state), signal: "route_refused", reason, delivered: false };
				}
				throw new Error("Delivery uncertain; no foreground fallback");
			}
			if (foreground) foregroundUsed = true;
			emitProgress("verifying", index + 1, steps.length);
			state = fresh;
			const settlement = AbortSignal.any([planSignal, AbortSignal.timeout(5000)]);
			let verified = false, updated;
			for (const ms of [0, 150, 400, 900, 1600]) {
				if (ms) await delay(ms, undefined, { signal: settlement });
				check(deadline);
				const post = await read(settlement, false, undefined, ms > 0);
				if (!ms) await driver.checkBoundary?.(target, foregroundUsed);
				const dismissed = scope.panel && fresh.modalDepth && post.modalDepth === fresh.modalDepth - 1;
				const detached = step.op === "click" && expected === undefined && step.expect && !post.truncated &&
					fresh.context === post.context && !post.protectedContent && !post.controls.some(c => c.identity === guard.identity);
				updated = dismissed || detached ? null : rematch(post, guard, true);
				verified = remote ? !!(await visual.remoteRead(target, post, step.expect.name))?.found :
					expected !== undefined ? updated?.value === expected :
					["press", "hotkey"].includes(step.op) ? updated.selection !== control.selection && !!updated.selection :
					evaluatePostcondition(post, step.expect) === "satisfied";
				const draftUncommitted = response.data?.committed === "not_committed" && response.effect === "confirmed" &&
					step.op === "fill" && /^(AX)?TextArea$/.test(control.role);
				if (response.effect === "partial" || (["unproven", "not_committed"].includes(response.data?.committed) && !draftUncommitted) ||
					(response.effect === "unverifiable" && !response.requiresReadback)) throw new Error("Unverified delivery");
				state = post;
				if (verified) {
					check(deadline);
					settlement.throwIfAborted();
					finalGuard = updated ? actionGuard(post, updated.ref) : undefined;
					break;
				}
			}
			if (!verified) throw new Error("Unverified delivery");
			guards.set(step.ref, finalGuard);
			reusable = !!updated?.token && response.effect === "confirmed" && step.op === "fill" && !response.requiresReadback;
			lastVerified = action;
			completed.push({ kind: step.op, target: control.role, ordinal: completed.length + 1 });
			record(null);
		}
		check(deadline);
		if (plan.expect && evaluatePostcondition(state, plan.expect) !== "satisfied") throw new Error("Plan outcome not verified");
		return { ...redactObservation(state), ...(scope.remote ? { visual: true } : {}) };
	}
	return {
		get resumeData() { return this.checkpoint ? { id: this.checkpoint, completed: completed.slice(), remaining } : undefined; },
		get checkpoint() { return !pending && !blocker && !busy && !answer ? lastVerified?.id : undefined; },
		get error() { return blocker ?? (!answer && visualRefusal?.desktopCode); },
		get visualReason() { return visualRefusal?.reason; },
		get unresolved() { return !!pending; },
		cancel(reason) { local.abort(new Error(reason)); },
		async handleRequest({ tool, args }, phase = () => {}) {
			check();
			if (busy || answer || pending || blocker) throw new Error("Desktop busy or closed");
			busy = true;
			try {
				if (tool === "observe") {
					emitProgress("observing");
					if (args.role === "source" && !source) throw new Error("Unbound source");
					target = args.role === "source" ? source : destination;
					state = await read(cancelled);
					const result = redactObservation(state);
					if (state.coverage.content === "sparse") result.signal ??= "surface_sparse";
					return result;
				}
				if (!state || args.observation !== state.id) throw new Error("Stale observation");
				if (tool === "act") return await act(args, phase);
				if (tool === "inspect") {
					const modes = [Boolean(args.ref), Boolean(text(args.query) && args.query.trim()), Boolean(args.regions), Boolean(args.zoom)].filter(Boolean).length;
					if (modes !== 1) throw new Error("Inspect requires exactly one mode");
					if (args.ref) return redactObservation(state, args.ref);
					if (text(args.query) && args.query.trim()) {
						state = await read(cancelled, false, args.query);
						return redactObservation(state);
					}
					if (args.regions || args.zoom) {
						try {
							const result = await visual.inspect(target, state, args.zoom);
							visualRefusal = undefined;
							return { observation: state.id, ...result };
						} catch (error) {
							check();
							if (pending || scope.remote || error.desktopCode !== "screen_recording_required" ||
								state.coverage.content !== "semantic") throw error;
							visualRefusal = error;
							return { observation: state.id, signal: "visual_unavailable", code: error.desktopCode,
								reason: error.reason, next: "Use AX observations or a targeted AX query." };
						}
					}
				}
				if (tool !== "finish" || !text(args.answer) || !args.answer.trim() || (!state.controls.length && (!state.observations.length || scope.remote || lastVerified)) ||
					(scope.editDraft && !lastVerified) || !await verifyFinal()) throw new Error("Final outcome not verified");
				check();
				answer = args.answer.trim();
				return { verified: true };
			} catch (error) {
				blocker = pending ? "delivery_uncertain" : error.desktopCode || "target_changed";
				throw error;
			} finally {
				busy = false;
				if (!answer && !blocker) emitProgress("planning");
			}
		},
		finish() { check(); return !pending && !blocker ? answer : undefined; },
	};
}
