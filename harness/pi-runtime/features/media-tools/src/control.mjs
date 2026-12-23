import { Type } from "typebox";
import { defineTool, StringEnum } from "./host-sdk.mjs";
import { importHarnessModule } from "./harness-root.mjs";

export const RUBATO_CONTROL = "rubato_control";

export function registerRubatoControlTool(pi, { env = process.env, cwd } = {}) {
	pi.registerTool(defineTool({
		name: RUBATO_CONTROL,
		label: "Rubato settings",
		description: "Discover, inspect, diagnose or change Rubato settings and connections. Start with show for domains, then show a domain for current values, choices and operations. Use doctor for setup checks. Never paste credentials: use {$env:'NAME'} or {$file:'/private/file'} in change input.",
		exposure: "search",
		parameters: Type.Object({
			action: StringEnum(["show", "change", "doctor"]),
			domain: Type.Optional(Type.String({ description: "Name from the show catalog." })),
			operation: Type.Optional(Type.String({ description: "For change, one operation from the domain." })),
			input: Type.Optional(Type.Object({}, { additionalProperties: true, description: "Arguments described by the domain." })),
		}),
		async execute(_id, params, signal, _update, ctx) {
			const api = await importHarnessModule("scripts/control/index.mjs", { env });
			if (!api) throw new Error("Rubato control installation not found.");
			try {
				const result = await api.control(params, { env, cwd: ctx?.cwd ?? cwd, signal,
					sessionId: ctx?.sessionManager?.getSessionId?.(), getBranch: () => ctx?.sessionManager?.getBranch?.() });
				return { content: [{ type: "text", text: JSON.stringify(result) }], details: { status: "ok" } };
			} catch (error) {
				return { content: [{ type: "text", text: error.message }], details: { status: "error" }, isError: true };
			}
		},
	}));
}
