import { Type } from "typebox";

const object = (properties) => Type.Object(properties, { additionalProperties: false });
const text = Type.String({ maxLength: 4096 });
const ref = Type.String({ pattern: "^e[0-9]+$" });
const observation = Type.String({ pattern: "^o[0-9]+$" });
const predicate = object({ role: text, name: text, value: Type.Optional(text) });
const targeted = (op, args = {}) => object({ op: Type.Literal(op), ref, ...args, expect: Type.Optional(predicate) });
const pixel = Type.Integer({ minimum: 0, maximum: 32768 });
const step = Type.Union([
	object({ op: Type.Literal("click"), ref, point: object({ space: Type.Literal("zoom"), x: pixel, y: pixel }), expect: predicate }),
	targeted("fill", { text }), targeted("type", { text }), targeted("click"), targeted("press", { key: text }),
	targeted("hotkey", { keys: Type.Array(text) }), targeted("menu", { path: Type.Array(text) }),
	targeted("scroll", { direction: Type.String({ enum: ["up", "down", "left", "right"] }) }),
	object({ wait_for: predicate, timeout_ms: Type.Optional(Type.Integer({ minimum: 1, maximum: 3000 })) }),
]);
const box = object({ space: Type.Literal("screenshot"), x1: pixel, y1: pixel, x2: pixel, y2: pixel });
const tools = [
	["observe", "Read the bound window's accessibility state.", object({ role: Type.Optional(Type.String({ enum: ["source", "destination"] })) })],
	["act", "Apply a short plan to the current observation. Stop on change. Remote navigation: scroll only the named viewport, with expect.role visualText and expect.name the exact new visible text.", object({
		observation, steps: Type.Array(step, { minItems: 1, maxItems: 8 }), expect: Type.Optional(predicate),
	})],
	["inspect", "Inspect a ref, query AX, request regions or zoom a screenshot pixel box. Pass exactly one of ref, query, regions, or zoom.", object({
		observation,
		ref: Type.Optional(ref),
		query: Type.Optional(text),
		regions: Type.Optional(Type.Literal(true)),
		zoom: Type.Optional(box),
	})],
	["finish", "Report a result supported by the current observation.", object({ observation, answer: text })],
];
export const CUA_TOOL_NAMES = tools.map(([name]) => name);

export function createControllerClient(channel, setEffort = () => {}) {
	let seq = 0;
	let pending;
	let tail = Promise.resolve();
	function onMessage(message) {
		if (message?.v !== 1 || !pending || pending.id !== message.id) return;
		if (message.kind === "parked" || message.kind === "resumed") return pending.phase(message.kind);
		if (message.kind !== "response") return;
		if (message.ok && ["low", "high"].includes(message.effort)) setEffort(message.effort);
		pending.finish(message.ok ? null : new Error(message.code), message.content);
	}
	channel.on("message", onMessage);
	channel.once("disconnect", () => pending?.finish(new Error("Controller disconnected")));
	channel.channel?.unref();
	const sendOne = async (tool, args, signal) => {
		if (!channel.connected || pending) throw new Error("Desktop unavailable or busy");
		signal?.throwIfAborted();
		const id = ++seq;
		return new Promise((resolve, reject) => {
			function finish(error, content) {
				if (pending?.id !== id) return;
				clearTimeout(timer);
				signal?.removeEventListener("abort", abort);
				pending = undefined;
				channel.channel?.unref();
				if (error) reject(error);
				else {
					const { image, ...data } = content;
					resolve({ content: [{ type: "text", text: JSON.stringify(data) }, ...(image ? [image] : [])], details: {} });
				}
			}
			function abort() {
				if (channel.connected) channel.send({ v: 1, kind: "cancel", id }, () => {});
				finish(new Error("Desktop request cancelled"));
			}
			const arm = () => setTimeout(abort, tool === "act" ? 12_000 : 5_000);
			let timer = arm();
			pending = { id, finish, phase(kind) {
				if (kind === "parked") { clearTimeout(timer); timer = undefined; }
				else if (!timer) timer = arm();
			} };
			channel.channel?.ref();
			signal?.addEventListener("abort", abort, { once: true });
			channel.send({ v: 1, kind: "request", id, tool, args }, (error) => { if (error) finish(error); });
		});
	};
	return (tool, args, signal) => {
		const run = tail.catch(() => {}).then(() => sendOne(tool, args, signal));
		tail = run.catch(() => {});
		return run;
	};
}

export default function cuaExtension(pi) {
	if (!process.connected || !process.send) throw new Error("CUA controller required");
	const request = createControllerClient(process, level => pi.setThinkingLevel(level));
	for (const [name, description, parameters] of tools) {
		pi.registerTool({ name, label: name, description, parameters,
			execute: (_id, args, signal) => request(name, args, signal),
		});
	}
	pi.on("session_start", (_event, ctx) => {
		const active = pi.getActiveTools();
		if (active.length !== tools.length || !CUA_TOOL_NAMES.every((name) => active.includes(name))) process.exit(1);
		process.send({ v: 1, kind: "ready", tools: active, model: ctx.model?.provider + "/" + ctx.model?.id, effort: pi.getThinkingLevel() });
	});
}
