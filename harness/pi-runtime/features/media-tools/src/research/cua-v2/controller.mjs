import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { comparePreconditions, evaluatePostcondition, projectObservation, redactObservation, resolveReference } from "./observation.mjs";

export async function acquireDesktopLease({ lockPath, signal, onWaiting }) {
	const { DatabaseSync } = await import("node:sqlite");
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
		return { get held() { return db.isOpen && db.isTransaction; }, release() { if (db.isOpen) db.close(); } };
	} catch (error) { db.close(); throw error; }
}

export function recoverCheckpoint(state) {
	return state?.pending || state?.unresolved ? "Uncertain" : state?.lastVerified ? "Verified" : "Fresh";
}

const keys = (value, names) => value && typeof value === "object" && Object.keys(value).every((k) => names.includes(k));
const text = (value) => typeof value === "string" && value.length <= 4096;
const predicate = (p) => keys(p, ["role", "name", "value"]) && text(p.role) && text(p.name) && (p.value === undefined || text(p.value));
export function validatePlan(plan) {
	if (!keys(plan, ["observation", "steps", "expect"]) || !Array.isArray(plan.steps) || !plan.steps.length || plan.steps.length > 8 ||
		(plan.expect !== undefined && !predicate(plan.expect))) throw new Error("Invalid desktop plan");
	for (const step of plan.steps) {
		if (keys(step, ["wait_for", "timeout_ms"]) && predicate(step.wait_for) && (step.timeout_ms === undefined ||
			(Number.isInteger(step.timeout_ms) && step.timeout_ms > 0 && step.timeout_ms <= 3000))) continue;
		if (typeof step?.ref === "string" && (step.op === "fill" && text(step.text) && keys(step, ["op", "ref", "text"]) ||
			step.op === "click" && keys(step, ["op", "ref"]))) continue;
		throw new Error("Invalid desktop step");
	}
}

export function classifyAction(grant, control, step) {
	if (!control.token || !grant.editDraft) return false;
	// No arbitrary buttons or keyboard input. Only edit a local draft or select a tab.
	const allowedApp = /^(TextEdit|Notepad|Notes)$/i.test(grant.app ?? "") || /^com\.apple\.(TextEdit|Notes)$/i.test(grant.bundleId ?? "");
	if (!allowedApp) return false;
	if (step.op === "fill") return /^(AX)?TextArea$/i.test(control.role);
	return step.op === "click" && /^(AX)?Tab$/i.test(control.role);
}

export function createController({ grant, driver, target, lease, checkpoint, emitProgress = () => {}, signal,
	stopRequested = () => false, clock = Date.now, delay = sleep }) {
	const scope = Object.freeze({ ...grant });
	const local = new AbortController();
	const cancelled = AbortSignal.any([signal, local.signal]);
	let state, answer, pending, lastVerified, blocker;
	let remaining = scope.budget;
	let busy = false;
	function check(deadline = Infinity) {
		cancelled.throwIfAborted();
		if (!lease.held || stopRequested()) throw new Error("Desktop worker stopped");
		if (clock() >= deadline || clock() >= scope.expiresAt) throw new Error("Desktop deadline exceeded");
	}
	function record(action) {
		checkpoint({ version: 1, grantId: scope.id, expiresAt: scope.expiresAt, lastVerified, pending: action, unresolved: !!action });
		pending = action;
	}
	async function read(requestSignal, wait = false) {
		check();
		return projectObservation(await driver.observe(target, { wait, signal: requestSignal }), state);
	}
	async function act(plan) {
		validatePlan(plan);
		const deadline = clock() + 10_000;
		const planSignal = AbortSignal.any([cancelled, AbortSignal.timeout(10_000)]);
		const initial = state;
		for (const step of plan.steps) {
			if (!step.ref) continue;
			if (!classifyAction(scope, resolveReference(initial, plan.observation, step.ref), step)) throw new Error("Action requires authorization or is outside the draft scope");
		}
		for (const [index, step] of plan.steps.entries()) {
			check(deadline);
			if (--remaining < 0) throw new Error("Action budget exceeded");
			emitProgress("acting", index + 1, plan.steps.length);
			if (step.wait_for) {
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
			const fresh = await read(planSignal);
			if (fresh.truncated || !comparePreconditions(state, fresh)) throw new Error("Window content changed or incomplete");
			const original = resolveReference(initial, plan.observation, step.ref);
			const control = resolveReference(fresh, fresh.id, step.ref);
			if (!classifyAction(scope, control, step) || original.name !== control.name || control.role !== original.role ||
				fresh.controls.filter((c) => c.role === control.role && c.name === control.name).length !== 1) throw new Error("Ambiguous desktop target");
			const action = { id: randomUUID(), kind: step.op, startedAt: clock() };
			record(action);
			try { check(deadline); planSignal.throwIfAborted(); } catch (error) { record(null); throw error; }
			const response = await driver.perform(target, { ...step, token: control.token }, planSignal);
			if (response.effect === "refused") {
				record(null);
				throw new Error("Background input refused; foreground authorization required");
			}
			emitProgress("verifying", index + 1, plan.steps.length);
			state = fresh;
			const post = await read(planSignal);
			const expectedValue = step.op === "fill" ? step.text : "1";
			const verified = evaluatePostcondition(post, { role: control.role, name: control.name, value: expectedValue }) === "satisfied"
				|| (step.op === "fill" && control.name === control.value
					&& evaluatePostcondition(post, { role: control.role, name: step.text, value: expectedValue }) === "satisfied");
			if (response.effect === "partial" || post.truncated || !verified) throw new Error("Unverified delivery");
			state = post;
			lastVerified = action;
			record(null);
		}
		check(deadline);
		if (plan.expect && evaluatePostcondition(state, plan.expect) !== "satisfied") throw new Error("Plan outcome not verified");
		return redactObservation(state);
	}
	return {
		get error() { return blocker; },
		get unresolved() { return !!pending; },
		cancel(reason) { local.abort(new Error(reason)); },
		async handleRequest({ tool, args }) {
			check();
			if (busy || answer || pending || blocker) throw new Error("Desktop busy or closed");
			busy = true;
			try {
				if (tool === "observe") {
					emitProgress("observing");
					state = await read(cancelled);
					return redactObservation(state);
				}
				if (!state || args.observation !== state.id) throw new Error("Stale observation");
				if (tool === "act") return await act(args);
				if (tool === "inspect" && args.ref) return redactObservation(state, args.ref);
				if (tool !== "finish" || !text(args.answer) || !args.answer.trim() || !state.controls.length ||
					(scope.editDraft && !lastVerified) || !comparePreconditions(state, await read(cancelled))) throw new Error("Final outcome not verified");
				check();
				answer = args.answer.trim();
				return { verified: true };
			} catch (error) {
				blocker = error.message;
				throw error;
			} finally {
				busy = false;
				if (!answer && !blocker) emitProgress("planning");
			}
		},
		finish() { check(); return !pending && !blocker ? answer : undefined; },
	};
}
