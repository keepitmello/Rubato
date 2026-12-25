import { installSessionLink } from "./extension.mjs";

export const SESSION_LINK_FACTORY_NAME = "session-link";

/**
 * `sessionLink` is the engine's handle (pi-server session-link.mjs); absent outside the engine.
 * `companion` gives the companion's tool set (createSessionTools).
 */
export function createSessionLinkFactories({ sessionLink, companion = false, env = process.env, externalBridge = false } = {}) {
  return [{ name: SESSION_LINK_FACTORY_NAME, factory: (pi) => installSessionLink(pi, { sessionLink, companion, env, externalBridge }) }];
}

export { installSessionLink } from "./extension.mjs";
export { ALLOCATION_NOTE_TOOL, AGENT_DISPATCH_BLOCK, DISPATCH_ONLY_BLOCK, MODEL_GUIDE_ONLY_BLOCK, MODEL_GUIDE_REFRESH_BLOCK, createAllocationNoteTool, installModelGuideRuntime } from "./model-guide-runtime.mjs";
export { DELIVERY_MODES, DELIVER_REQUEST, SESSION_MESSAGE_TYPE, buildEnvelope, buildSessionMessage, formatCompanionDeliveryText, formatCompanionInbox, parseDelivery, parseDeliveryMode } from "./message.mjs";
export { renderSessionMessage, sessionMessageHeader } from "./render.mjs";
export { COMPANION_DIRECT_SESSION_TOOLS, COMPANION_ONLY_TOOLS, COMPANION_WITHHELD_TOOLS, EFFORT_LEVELS, LEAD_DIRECT_SESSION_TOOLS, SESSION_TOOL_NAMES, createSessionTools, resolveModel } from "./tools.mjs";
export { CACHE_SESSION_KEYS, SIDE_CHAT_ENTRY, SIDE_CHAT_NOTICE, SIDE_CHAT_NOTICE_TEXT, setCacheSessionKey, sideChatEntries, sideChatParent, trackSideChatCache } from "./side-chat.mjs";
export default createSessionLinkFactories;
