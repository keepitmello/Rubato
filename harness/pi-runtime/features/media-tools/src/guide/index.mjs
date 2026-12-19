import { Type } from "typebox";
import { defineTool } from "../host-sdk.mjs";
import { importHarnessModule } from "../harness-root.mjs";

export const RUBATO_GUIDE = "rubato_guide";

const guideParameters = Type.Object({
	question: Type.String({
		minLength: 1,
		maxLength: 8000,
		description: "A question or search terms in English or Korean. Omit credentials and private data.",
	}),
}, { additionalProperties: false });

export function registerRubatoGuideTool(pi, { env = process.env } = {}) {
	pi.registerTool(defineTool({
		name: RUBATO_GUIDE,
		label: "Rubato library",
		description:
			"Search this release’s local English library about Rubato principles, workflows, features, settings and troubleshooting. Answer from relevant passages in the user’s language. Check live facts and make changes separately with rubato_control.",
		parameters: guideParameters,
		exposure: "search",
		async execute(_toolCallId, params, signal) {
			signal?.throwIfAborted();
			try {
				const library = await importHarnessModule("scripts/library.mjs", { env });
				const result = library.searchLibrary(params.question);
				return {
					content: [{ type: "text", text: JSON.stringify(result) }],
					details: { status: result.results.length ? "ok" : "no-match", version: result.version },
				};
			} catch {
				return {
					content: [{ type: "text", text: "The matching Rubato library is unavailable. Use rubato_control for live checks." }],
					details: { status: "error" },
					isError: true,
				};
			}
		},
	}));
}
