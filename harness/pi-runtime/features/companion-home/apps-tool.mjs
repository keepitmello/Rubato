import path from "node:path";
import { accountHome } from "./home.mjs";
import { DEFAULT_COMPANION_ID } from "./registry.mjs";
import { callLocalT3Bridge } from "./device-client.mjs";

export const COMPANION_APPS_TOOL = "companion_apps";
export const COMPANION_APP_ACTIONS = Object.freeze([
  "list", "get", "validate", "open", "start", "stop", "restart", "logs", "pin", "remove", "launch", "set_tabs",
]);
const ROUTE = "/rubato/companion/apps";
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

function appRequest(params, env) {
  const { action, companionId, appId, pinned, tail, tabs, defaultTab } = params ?? {};
  if (!COMPANION_APP_ACTIONS.includes(action)) throw new Error("Select a valid companion_apps action.");
  const scoped = env.RUBATO_PI_ROLE === "companion" ? env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID : null;
  if (scoped && companionId !== undefined && companionId !== scoped)
    throw new Error("This session can manage only its own companion's apps.");
  const owner = scoped ?? companionId ?? DEFAULT_COMPANION_ID;
  if (typeof owner !== "string" || !owner.trim()) throw new Error("Supply a companionId.");
  const needsAppId = action !== "list" && action !== "set_tabs";
  if (needsAppId && (typeof appId !== "string" || !SLUG.test(appId)))
    throw new Error(`${action} requires an appId (the lowercase app directory slug).`);
  if (action === "pin" && typeof pinned !== "boolean") throw new Error("pin requires pinned: true or false.");
  if (action === "logs" && tail !== undefined && (!Number.isInteger(tail) || tail < 0))
    throw new Error("logs tail must be a non-negative integer.");
  if (action === "set_tabs") {
    if (tabs === undefined && defaultTab === undefined)
      throw new Error("set_tabs requires tabs (array or null to reset) or defaultTab.");
    if (tabs !== undefined && tabs !== null && !Array.isArray(tabs))
      throw new Error("set_tabs tabs must be an array of tab objects or null.");
    if (defaultTab !== undefined && defaultTab !== null && (typeof defaultTab !== "string" || !defaultTab.trim()))
      throw new Error("set_tabs defaultTab must be a non-empty tab id string or null.");
  }
  return {
    companionId: owner,
    action,
    ...(needsAppId && { appId }),
    ...(action === "pin" && { pinned }),
    ...(action === "logs" && tail !== undefined && { tail }),
    ...(action === "set_tabs" && tabs !== undefined && { tabs }),
    ...(action === "set_tabs" && defaultTab !== undefined && { defaultTab }),
  };
}

export function createCompanionAppsTool({ env = process.env } = {}) {
  return {
    name: COMPANION_APPS_TOOL,
    label: "Companion apps",
    exposure: "direct",
    description:
      "Inspect and manage a companion's local mini-apps and room tabs through the running Rubato desktop server. " +
      "Use list to find app IDs along with current room tabs and defaultTab; get reads one app, validate checks its on-disk manifest, and logs reads recent server output. " +
      "Open prepares the app's launch URL; start, stop, and restart control its server. Pin changes its position in the room's app launcher, remove archives it and prunes any tab pointing to it, and set_tabs customizes the room's tab layout and default landing tab. " +
      "Launch sends a standalone Open card to the person in the named companion's current Rubato room; it does not open the app on their device. " +
      "The result is the server's JSON receipt or an error with the reason.",
    parameters: {
      type: "object", additionalProperties: false, required: ["action"],
      properties: {
        action: { type: "string", enum: [...COMPANION_APP_ACTIONS] },
        companionId: { type: "string", minLength: 1, description: `Target companion ID. Omit in the companion's own room. In a lead session the default is ${DEFAULT_COMPANION_ID}.` },
        appId: { type: "string", pattern: SLUG.source, description: "App directory slug; required except for list and set_tabs." },
        pinned: { type: "boolean", description: "Required for pin: true to pin, false to unpin." },
        tail: { type: "integer", minimum: 0, description: "Optional for logs: return only the last N log lines." },
        tabs: {
          type: "array",
          description: "For set_tabs: ordered room tabs (must include id 'chat' with kind 'chat'; kind 'app' tabs require appId).",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "kind", "label"],
            properties: {
              id: { type: "string", minLength: 1 },
              kind: { type: "string", enum: ["chat", "apps", "app"] },
              label: { type: "string", minLength: 1 },
              appId: { type: "string", pattern: SLUG.source },
              icon: { type: "string" },
            },
          },
        },
        defaultTab: { type: "string", minLength: 1, description: "Optional for set_tabs: tab id to open by default (must match an id in tabs)." },
      },
    },
    async execute(_callId, params, signal) {
      const body = appRequest(params, env);
      const bridgePath = env.RUBATO_T3_BRIDGE_PATH ||
        path.join(env.RUBATO_HOME || path.join(accountHome(env), ".rubato"), "t3-local-bridge.json");
      const timeout = AbortSignal.timeout(90_000);
      let bridgeOrigin = null;
      const result = await callLocalT3Bridge(ROUTE, body, {
        bridgePath,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        fetchImpl(url, init) {
          // Keep the local capability and app management requests on loopback.
          const target = new URL(url);
          if (target.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
              !target.port || target.pathname !== ROUTE || target.search || target.hash || target.username || target.password)
            throw new Error("Invalid Rubato local bridge address.");
          bridgeOrigin = target.origin;
          return fetch(target, { ...init, redirect: "error" });
        },
      });
      const failure = result.data?.error;
      if (!result.ok || result.data?.ok === false || failure) {
        const reason = typeof failure === "string" ? failure : failure?.message;
        throw new Error(`Companion apps ${body.action} failed: ${reason || result.error || "Unknown error."}`);
      }
      if (!result.data || typeof result.data !== "object" || Array.isArray(result.data) || !Object.keys(result.data).length) {
        throw new Error(`Companion apps ${body.action} failed: the bridge returned no app receipt.`);
      }
      const payload = body.action === "open" && bridgeOrigin && typeof result.data.url === "string" && result.data.url.startsWith("/")
        ? { ...result.data, path: result.data.path ?? result.data.url, url: new URL(result.data.url, bridgeOrigin).href }
        : result.data;
      return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
    },
  };
}

export function createCompanionAppsFactory(env = process.env) {
  return { name: "companion-apps", factory: pi => pi.registerTool(createCompanionAppsTool({ env })) };
}
