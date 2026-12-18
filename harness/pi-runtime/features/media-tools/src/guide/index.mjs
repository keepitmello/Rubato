import { Type } from "typebox";
import { defineTool } from "../host-sdk.mjs";
import { runRubatoGuide } from "./rubato-guide-run.mjs";

export const RUBATO_GUIDE = "rubato_guide";

const guideParameters = Type.Object({
	question: Type.String({
		minLength: 1,
		maxLength: 8000,
		description: "Question about Rubato features, settings, shortcuts, configuration files, or troubleshooting.",
	}),
	model: Type.Optional(Type.String({
		minLength: 1,
		maxLength: 256,
		description: "Optional provider/model ID. Defaults to the Guide setting or a connected Primary model.",
	})),
});

export function registerRubatoGuideTool(pi, { runner = runRubatoGuide } = {}) {
	pi.registerTool(defineTool({
		name: RUBATO_GUIDE,
		label: "Rubato Guide",
		description:
			"Ask about Rubato features or diagnose live setup and connections from any workspace. Read-only; use rubato_control to make changes. Never include credentials in the question.",
		parameters: guideParameters,
		exposure: "search",
		async execute(_toolCallId, params, signal) {
			const res = await runner(params.question, { model: params.model, signal });
			if (!res.ok) {
				return {
					content: [{ type: "text", text: `rubato_guide failed: ${res.error}` }],
					details: { status: "error", model: res.model },
					isError: true,
				};
			}
			return {
				content: [{ type: "text", text: res.answer }],
				details: { status: "ok", model: res.model, turns: res.turns, usage: res.usage },
			};
		},
	}));
}
