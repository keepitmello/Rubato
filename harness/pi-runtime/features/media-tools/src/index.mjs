import imageGenExtension from "./imagegen/index.js";
import openaiWebSearchExtension from "./openai-web-search/index.js";
import anthropicBashExtension from "./anthropic-bash/index.js";
import webfetchExtension, { isWebfetchEnabled } from "./webfetch/index.js";
import lookAtExtension from "./look-at/index.js";
import { installImageLimit } from "./host/image-limit.mjs";
import { installVideoLimit } from "./read-media/index.mjs";
import { registerResearchTools } from "./research/index.mjs";
import { registerRubatoGuideTool } from "./guide/index.mjs";
import { runRubatoGuide } from "./guide/rubato-guide-run.mjs";
import { registerRubatoControlTool } from "./control.mjs";

export {
	imageGenExtension,
	isWebfetchEnabled,
	lookAtExtension,
	openaiWebSearchExtension,
	anthropicBashExtension,
	webfetchExtension,
};

export function registerMediaTools(pi, host = {}) {
	installImageLimit(pi);
	installVideoLimit(pi);
	webfetchExtension(pi);
	lookAtExtension(pi, host);
	imageGenExtension(pi);
	registerResearchTools(pi);
	registerRubatoControlTool(pi, host);
	registerRubatoGuideTool(pi, { runner: (question, options) => runRubatoGuide(question, { ...options, env: host.env }) });
	openaiWebSearchExtension(pi);
	anthropicBashExtension(pi);
}

export default registerMediaTools;
