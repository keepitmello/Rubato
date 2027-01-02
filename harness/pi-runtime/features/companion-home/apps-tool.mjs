import path from "node:path";
import { accountHome } from "./home.mjs";
import { DEFAULT_COMPANION_ID } from "./registry.mjs";
import { callLocalT3Bridge } from "./device-client.mjs";

export const COMPANION_APPS_TOOL = "companion_apps";
export const COMPANION_APP_ACTIONS = Object.freeze([
  "list", "get", "validate", "open", "start", "stop", "restart", "logs", "pin", "remove", "launch",
  "set_tabs", "set_room", "undo_shell",
]);
const ROUTE = "/rubato/companion/apps";
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_CUSTOM_CSS_BYTES = 64 * 1024;
const MAX_PORTAL_CSS_BYTES = 16 * 1024;
const BUILTIN_WIDGETS = Object.freeze(["clock", "calendar", "tasks", "records"]);
const CHAT_THEME_FIELDS = Object.freeze(["wallpaper", "sentBubble", "sentBubbleText", "receivedBubble", "receivedBubbleText", "accent"]);
const EMOJI_RE = /\p{Extended_Pictographic}/u;

function appRequest(params, env) {
  const {
    action, companionId, appId, pinned, tail, tabs, defaultTab,
    dock, items, shellAppId, defaultView, wallpaper, customCss, portal, chatTheme, reset,
  } = params ?? {};
  if (!COMPANION_APP_ACTIONS.includes(action)) throw new Error("Select a valid companion_apps action.");
  const scoped = env.RUBATO_PI_ROLE === "companion" ? env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID : null;
  if (scoped && companionId !== undefined && companionId !== scoped)
    throw new Error("This session can manage only its own companion's apps.");
  const owner = scoped ?? companionId ?? DEFAULT_COMPANION_ID;
  if (typeof owner !== "string" || !owner.trim()) throw new Error("Supply a companionId.");
  const needsAppId = action !== "list" && action !== "set_tabs" && action !== "set_room" && action !== "undo_shell";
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
  let normalizedShellAppId = shellAppId;
  let normalizedWallpaper = wallpaper;
  let normalizedCustomCss = customCss;
  let normalizedPortal = portal;
  let normalizedChatTheme = chatTheme;
  if (action === "set_room") {
    if (
      dock === undefined && items === undefined && shellAppId === undefined &&
      defaultView === undefined && wallpaper === undefined && customCss === undefined && portal === undefined && chatTheme === undefined
    )
      throw new Error("set_room requires at least one of dock, items, shellAppId, defaultView, wallpaper, customCss, portal, or chatTheme.");
    if (dock !== undefined && dock !== null && !Array.isArray(dock))
      throw new Error("set_room dock must be an array of app slugs or null.");
    if (items !== undefined && items !== null && !Array.isArray(items))
      throw new Error("set_room items must be an array of room item objects or null.");
    if (Array.isArray(items)) {
      for (const item of items) {
        if (!item || typeof item !== "object" || Array.isArray(item))
          throw new Error("set_room items entries must be objects.");
        if (item.kind === "builtin") {
          const b = item.builtin ?? item.appId;
          if (typeof b !== "string" || !BUILTIN_WIDGETS.includes(b))
            throw new Error(`set_room builtin item requires builtin one of ${BUILTIN_WIDGETS.join(", ")}.`);
          if (item.builtin && item.appId && item.builtin !== item.appId)
            throw new Error("set_room builtin item appId must match builtin.");
        } else {
          if (item.builtin !== undefined)
            throw new Error("set_room item builtin is only valid when kind is builtin.");
          if (typeof item.appId !== "string" || !SLUG.test(item.appId))
            throw new Error("set_room app/widget item requires a valid appId slug.");
        }
      }
    }
    if (shellAppId === "") normalizedShellAppId = null;
    if (normalizedShellAppId !== undefined && normalizedShellAppId !== null && (typeof normalizedShellAppId !== "string" || !SLUG.test(normalizedShellAppId)))
      throw new Error("set_room shellAppId must be a valid app slug or null.");
    if (defaultView !== undefined && defaultView !== null && defaultView !== "chat" && defaultView !== "room")
      throw new Error('set_room defaultView must be "chat", "room", or null.');
    if (wallpaper === "") normalizedWallpaper = null;
    if (normalizedWallpaper !== undefined && normalizedWallpaper !== null && typeof normalizedWallpaper !== "string")
      throw new Error("set_room wallpaper must be a string or null.");
    if (customCss === "") normalizedCustomCss = null;
    if (normalizedCustomCss !== undefined && normalizedCustomCss !== null && typeof normalizedCustomCss !== "string")
      throw new Error("set_room customCss must be a string or null.");
    if (typeof normalizedCustomCss === "string" && Buffer.byteLength(normalizedCustomCss, "utf8") > MAX_CUSTOM_CSS_BYTES)
      throw new Error("set_room customCss exceeds 64 KB limit.");
    if (normalizedPortal !== undefined && normalizedPortal !== null) {
      if (typeof normalizedPortal !== "object" || Array.isArray(normalizedPortal))
        throw new Error("set_room portal must be an object or null.");
      if (normalizedPortal.icon !== undefined && normalizedPortal.icon !== null) {
        if (typeof normalizedPortal.icon !== "string")
          throw new Error("set_room portal.icon must be a string or null.");
        if (EMOJI_RE.test(normalizedPortal.icon))
          throw new Error("set_room portal.icon must not contain emojis.");
      }
      if (normalizedPortal.showPreview !== undefined && normalizedPortal.showPreview !== null && typeof normalizedPortal.showPreview !== "boolean")
        throw new Error("set_room portal.showPreview must be a boolean or null.");
      if (typeof normalizedPortal.customCss === "string" && Buffer.byteLength(normalizedPortal.customCss, "utf8") > MAX_PORTAL_CSS_BYTES)
        throw new Error("set_room portal.customCss exceeds 16 KB limit.");
    }
    if (normalizedChatTheme !== undefined && normalizedChatTheme !== null) {
      if (typeof normalizedChatTheme !== "object" || Array.isArray(normalizedChatTheme))
        throw new Error("set_room chatTheme must be an object or null.");
      for (const field of CHAT_THEME_FIELDS) {
        const v = normalizedChatTheme[field];
        if (v !== undefined && v !== null && typeof v !== "string")
          throw new Error(`set_room chatTheme.${field} must be a string or null.`);
      }
    }
  }
  if (action === "undo_shell" && reset !== undefined && typeof reset !== "boolean")
    throw new Error("undo_shell reset must be a boolean.");
  return {
    companionId: owner,
    action,
    ...(needsAppId && { appId }),
    ...(action === "pin" && { pinned }),
    ...(action === "logs" && tail !== undefined && { tail }),
    ...(action === "set_tabs" && tabs !== undefined && { tabs }),
    ...(action === "set_tabs" && defaultTab !== undefined && { defaultTab }),
    ...(action === "set_room" && dock !== undefined && { dock }),
    ...(action === "set_room" && items !== undefined && { items }),
    ...(action === "set_room" && normalizedShellAppId !== undefined && { shellAppId: normalizedShellAppId }),
    ...(action === "set_room" && defaultView !== undefined && { defaultView }),
    ...(action === "set_room" && normalizedWallpaper !== undefined && { wallpaper: normalizedWallpaper }),
    ...(action === "set_room" && normalizedCustomCss !== undefined && { customCss: normalizedCustomCss }),
    ...(action === "set_room" && normalizedPortal !== undefined && { portal: normalizedPortal }),
    ...(action === "set_room" && normalizedChatTheme !== undefined && { chatTheme: normalizedChatTheme }),
    ...(action === "undo_shell" && reset !== undefined && { reset }),
  };
}

export function createCompanionAppsTool({ env = process.env } = {}) {
  return {
    name: COMPANION_APPS_TOOL,
    label: "Companion apps",
    exposure: "direct",
    description:
      "Inspect and manage a companion's Room OS space and the Room apps (mini-apps, tools, dashboards, games, widgets, custom OS shells) living under its apps/<slug>/ folder through the running Rubato desktop server. " +
      "Call list first to get canonical Room paths (companionId, companionHome, appsRoot, and skillPath for the full Room contract) along with installed apps, custom iconUrl, and current room state (dock, grid items, itemsCustomized, shellAppId, defaultView, wallpaper, customCss, portal, chatTheme, canUndo). " +
      "Use get to read one Room app and its appDir, validate to check its on-disk rubato-app.json manifest, and logs to read recent server output. " +
      "Use open to prepare a one-use test launch URL; start, stop, and restart control a server app. Pin updates launcher ordering; remove archives an app and prunes it from the dock, grid, shell, and legacy tabs. " +
      "Use set_room to arrange the Room dock, place/move/resize app icons (kind 'app'), live app widgets (kind 'widget'), or built-in OS widgets (kind 'builtin' with builtin 'clock'|'calendar'|'tasks'|'records') on the Room grid (pass items: [] for an intentionally empty Room or items: null to restore starter defaults), customize the Room entry portal (title, subtitle, icon, background, showPreview, customCss up to 16 KB, or null to reset), customize companion chat appearance via chatTheme (wallpaper, sentBubble, sentBubbleText, receivedBubble, receivedBubbleText, accent, or null to reset), set defaultView ('chat' or 'room'), set a custom wallpaper (relative companion-home image path, CSS gradient/color, or https:// URL), apply scoped desktop customCss (up to 64 KB), or mount a custom OS shell via shellAppId (saving a rollback snapshot). " +
      "Use undo_shell to roll back the last Room/shell snapshot (or pass reset: true to clear shellAppId, wallpaper, customCss, portal, and chatTheme back to the default starter OS). " +
      "Use launch to post a standalone Open card in the companion's current chat; it does not open the app on the user's device. " +
      "The result is the server's JSON receipt or an error with the reason.",
    parameters: {
      type: "object", additionalProperties: false, required: ["action"],
      properties: {
        action: { type: "string", enum: [...COMPANION_APP_ACTIONS] },
        companionId: { type: "string", minLength: 1, description: `Target companion ID. Omit in the companion's own room. In a lead session the default is ${DEFAULT_COMPANION_ID}.` },
        appId: { type: "string", pattern: SLUG.source, description: "App directory slug; required except for list, set_room, undo_shell, and set_tabs." },
        pinned: { type: "boolean", description: "Required for pin: true to pin, false to unpin." },
        tail: { type: "integer", minimum: 0, description: "Optional for logs: return only the last N log lines." },
        dock: {
          anyOf: [
            { type: "array", items: { type: "string", pattern: SLUG.source } },
            { type: "null" },
          ],
          description: "For set_room: ordered app slugs pinned to the Room bottom dock, or null to restore auto-seeded dock.",
        },
        items: {
          anyOf: [
            {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["id", "kind", "x", "y", "w", "h"],
                properties: {
                  id: { type: "string", minLength: 1 },
                  kind: { type: "string", enum: ["app", "widget", "builtin"] },
                  appId: { type: "string", pattern: SLUG.source },
                  builtin: { type: "string", enum: [...BUILTIN_WIDGETS] },
                  x: { type: "integer", minimum: 0 },
                  y: { type: "integer", minimum: 0 },
                  w: { type: "integer", minimum: 1 },
                  h: { type: "integer", minimum: 1 },
                  title: { type: "string" },
                },
              },
            },
            { type: "null" },
          ],
          description: "For set_room: ordered Room grid items (kind 'app' or 'widget' with appId, or kind 'builtin' with builtin 'clock'|'calendar'|'tasks'|'records', plus x, y, w, h). Pass [] for an intentionally empty Room, or null to restore uncustomized starter defaults.",
        },
        shellAppId: {
          type: "string",
          description: "For set_room: app slug to mount as a custom full OS shell for Room, or empty string to restore the default starter OS.",
        },
        defaultView: {
          type: "string",
          enum: ["chat", "room"],
          description: 'For set_room: default landing view ("chat" or "room").',
        },
        wallpaper: {
          type: "string",
          description:
            'For set_room: Room wallpaper (relative companion-home image path such as "wallpaper.png" or "assets/bg.webp", CSS gradient/color string, or "https://..." URL; empty string resets to the default theme surface).',
        },
        customCss: {
          type: "string",
          description:
            "For set_room: scoped CSS override (up to 64 KB) applied to the desktop Room OS canvas (e.g. .room-dock, .room-tile, .room-grid, CSS variables); empty string clears it.",
        },
        portal: {
          anyOf: [
            {
              type: "object",
              additionalProperties: false,
              properties: {
                title: { anyOf: [{ type: "string" }, { type: "null" }] },
                subtitle: { anyOf: [{ type: "string" }, { type: "null" }] },
                icon: { anyOf: [{ type: "string" }, { type: "null" }] },
                background: { anyOf: [{ type: "string" }, { type: "null" }] },
                showPreview: { anyOf: [{ type: "boolean" }, { type: "null" }] },
                customCss: { anyOf: [{ type: "string" }, { type: "null" }] },
              },
            },
            { type: "null" },
          ],
          description:
            'For set_room: customize the Room entry portal card (title, subtitle, icon relative home image/SVG path, clean icon key, or https URL with no emojis, background relative home image/CSS gradient/color/https URL, showPreview boolean, scoped customCss up to 16 KB), or null to restore the default localized portal.',
        },
        chatTheme: {
          anyOf: [
            {
              type: "object",
              additionalProperties: false,
              properties: {
                wallpaper: { anyOf: [{ type: "string" }, { type: "null" }] },
                sentBubble: { anyOf: [{ type: "string" }, { type: "null" }] },
                sentBubbleText: { anyOf: [{ type: "string" }, { type: "null" }] },
                receivedBubble: { anyOf: [{ type: "string" }, { type: "null" }] },
                receivedBubbleText: { anyOf: [{ type: "string" }, { type: "null" }] },
                accent: { anyOf: [{ type: "string" }, { type: "null" }] },
              },
            },
            { type: "null" },
          ],
          description:
            "For set_room: customize companion chat screen appearance (wallpaper relative home image/CSS gradient/color/https URL, plus CSS colors for sentBubble, sentBubbleText, receivedBubble, receivedBubbleText, and accent), or null to restore theme defaults.",
        },
        reset: {
          type: "boolean",
          description: "Optional for undo_shell: true clears shellAppId, wallpaper, customCss, portal, and chatTheme directly back to the default starter OS; omit or false pops the previous Room snapshot.",
        },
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
