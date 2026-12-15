import { createVisualSurface } from "./visual.mjs";
import { chunks, classifyAction, expectedValue, text, validatePlan } from "./actions.mjs";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { actionGuard, rematch, evaluatePostcondition, projectObservation, redactObservation, resolveReference } from "./observation.mjs";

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

export function createController({ grant, driver, target, source, lease, checkpoint, emitProgress = () => {}, signal,
	stopRequested = () => false, clock = Date.now, allowVisualCrops = () => false, incremental = true, reusePost = true, delay = sleep }) {
	const scope = Object.freeze({ ...grant });
	const local = new AbortController();
	const cancelled = AbortSignal.any([signal, local.signal]);
	const destination = target;
	const visual = createVisualSurface({ driver, allowed: allowVisualCrops, clock, remote: scope.remote, check });
	let finalGuard, state, answer, pending, lastVerified, blocker;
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
	async function read(requestSignal, wait = false, query, passive = wait) {
		visual.invalidate();
		check();
		return projectObservation(await driver.observe(target, { incremental: incremental && passive, query, wait, signal: requestSignal }), state, { panels: scope.navigate });
	}
	async function verifyFinal() {
		const fresh = await read(cancelled);
		if (finalGuard && target !== destination) return false;
		if (finalGuard) rematch(fresh, finalGuard);
		return fresh.context === state.context;
	}
	async function act(plan) {
		validatePlan(plan);
		const deadline = clock() + 10_000;
		const planSignal = AbortSignal.any([cancelled, AbortSignal.timeout(10_000)]);
		const initial = state;
		const steps = plan.steps.flatMap(step => step.op === "type" ? [...chunks(step.text)].map(text => ({ ...step, text })) : [step]);
		if (steps.length > remaining) throw new Error("Action budget exceeded");
		const guards = new Map();
		let reusable = false;
		for (const step of steps) {
			if (!step.ref) continue;
			guards.set(step.ref, actionGuard(initial, step.ref));
			if (initial.modalDepth && !scope.panel || source && target === source || classifyAction(scope, resolveReference(initial, plan.observation, step.ref), step) !== "allow") throw new Error("Action requires authorization or is outside the draft scope");
		}
		for (const [index, step] of steps.entries()) {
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
			const pixel = step.point ? await visual.consume(target, state, step.point) : undefined;
			const fresh = pixel || reusable && reusePost && step.op === "fill" ? state : await read(planSignal);
			const guard = guards.get(step.ref);
			const control = rematch(fresh, guard);
			if (pixel && !scope.pixelRoute?.({ identity: control.identity, point: step.point, expect: step.expect }))
				throw new Error("Visual target requires authorization");
			if (classifyAction(scope, control, step) !== "allow") throw new Error("Target changed");
			const expected = expectedValue(control, step);
			if (expected === undefined && !["press", "hotkey"].includes(step.op) &&
				(!step.expect || evaluatePostcondition(fresh, step.expect) === "satisfied")) throw new Error("Distinct postcondition required");
			const action = { id: randomUUID(), kind: step.op, startedAt: clock() };
			record(action);
			try { check(deadline); planSignal.throwIfAborted(); } catch (error) { record(null); throw error; }
			const dispatch = AbortSignal.any([planSignal, AbortSignal.timeout(4500)]);
			const response = await driver.perform(target, { ...step, pixel, token: control.token, revision: fresh.revision }, dispatch);
			if (response.effect === "refused") {
				throw new Error("Background input refused; foreground authorization required");
			}
			emitProgress("verifying", index + 1, steps.length);
			state = fresh;
			const settlement = AbortSignal.any([planSignal, AbortSignal.timeout(5000)]);
			let verified = false, updated;
			for (const ms of [0, 150, 400, 900, 1600]) {
				if (ms) await delay(ms, undefined, { signal: settlement });
				check(deadline);
				const post = await read(settlement, false, undefined, ms > 0);
				const dismissed = scope.panel && fresh.modalDepth && post.modalDepth === fresh.modalDepth - 1;
				updated = dismissed ? null : rematch(post, guard, true);
				verified = expected !== undefined ? updated?.value === expected :
					["press", "hotkey"].includes(step.op) ? updated.selection !== control.selection && !!updated.selection :
					evaluatePostcondition(post, step.expect) === "satisfied";
				if (response.effect === "partial" || ["unproven", "not_committed"].includes(response.data?.committed) ||
					(response.effect === "unverifiable" && !response.requiresReadback)) throw new Error("Unverified delivery");
				state = post;
				if (verified) {
					finalGuard = updated ? actionGuard(post, updated.ref) : undefined;
					break;
				}
			}
			if (!verified) throw new Error("Unverified delivery");
			guards.set(step.ref, finalGuard);
			reusable = !!updated?.token && response.effect === "confirmed" && step.op === "fill" && !response.requiresReadback;
			lastVerified = action;
			record(null);
		}
		check(deadline);
		if (plan.expect && evaluatePostcondition(state, plan.expect) !== "satisfied") throw new Error("Plan outcome not verified");
		return redactObservation(state);
	}
	return {
		get checkpoint() { return !pending && !blocker && !busy && !answer ? lastVerified?.id : undefined; },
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
					if (args.role === "source" && !source) throw new Error("Unbound source");
					target = args.role === "source" ? source : destination;
					state = await read(cancelled);
					const result = redactObservation(state);
					if (state.coverage.content === "sparse") result.signal ??= "surface_sparse";
					return result;
				}
				if (!state || args.observation !== state.id) throw new Error("Stale observation");
				if (tool === "act") return await act(args);
				if (tool === "inspect") {
					if (args.ref) return redactObservation(state, args.ref);
					if (text(args.query) && args.query.trim()) {
						state = await read(cancelled, false, args.query);
						return redactObservation(state);
					}
					if (args.regions || args.zoom) return { observation: state.id, ...await visual.inspect(target, state, args.zoom) };
				}
				if (tool !== "finish" || !text(args.answer) || !args.answer.trim() || !state.controls.length ||
					(scope.editDraft && !lastVerified) || !await verifyFinal()) throw new Error("Final outcome not verified");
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
