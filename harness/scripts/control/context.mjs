import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readLocalBridge } from "../../t3-integration/src/device-client.mjs";

// Use the desktop's resident services whenever available (notably for OAuth
// jobs). A headless CLI can still use file-backed service owners directly.
async function headless(service, { env, home }) {
  switch (service) {
    case "auth": return (await import("../../t3-integration/src/auth/service.mjs")).createAuthService({ env });
    case "models": return (await import("../../t3-integration/src/models/service.mjs")).createModelsService({ env });
    case "browser-agent": return (await import("../../t3-integration/src/browser-agent/service.mjs")).createBrowserAgentService({ env });
    case "computer-use": return (await import("../../t3-integration/src/computer-use/service.mjs")).createComputerUseService({ env });
    case "companion": return (await import("../../t3-integration/src/companion/service.mjs")).createCompanionService({ env });
    case "prompts": {
      const { createPromptsService, handlePromptsRequest } = await import("../../t3-integration/src/prompts/service.mjs");
      const service = createPromptsService({ env, home: dirname(home), rubatoHome: home });
      return { async handle(action, input) {
        const res = await handlePromptsRequest(service, new Request(`http://localhost/rubato/prompts/${action}`, {
          method: "POST", body: JSON.stringify(input),
        }));
        const result = await res.json();
        if (!res.ok) throw new Error(result.error.code);
        return result;
      } };
    }
    case "schedule": return (await import("../../t3-integration/src/schedule/service.mjs")).createScheduleService({ env });
    case "memory": return (await import("../../t3-integration/src/memory/service.mjs")).createMemoryService({ env });
    case "app": return (await import("../../t3-integration/src/app/service.mjs")).createAppService({ env });
    case "onboarding": return (await import("../../t3-integration/src/onboarding/service.mjs")).createOnboardingService({ env });
    default: throw new Error("Start Rubato desktop to reach this service.");
  }
}

export function createContext(options = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? env.RUBATO_HOME ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato");
  const bridge = readLocalBridge(env.RUBATO_T3_BRIDGE_PATH ?? join(home, "t3-local-bridge.json"));
  const ctx = { env, home, sessionId: options.sessionId, cwd: options.cwd ?? process.cwd(), signal: options.signal };
  const services = new Map();
  ctx.request = options.request ?? (async (path, { method = "GET", body, signal = ctx.signal } = {}) => {
    signal?.throwIfAborted();
    const target = new URL(path, "http://127.0.0.1");
    if (!path.startsWith("/rubato/") || !target.pathname.startsWith("/rubato/")) throw new Error("Invalid service path.");
    if (!bridge) {
      const [, , name, action, extra] = target.pathname.split("/");
      if (!action || extra || (name === "auth" && ["login", "login-state", "answer", "cancel"].includes(action))) {
        throw new Error("Start Rubato desktop for this operation, or use rubato-auth login directly.");
      }
      if (!services.has(name)) services.set(name, headless(name, ctx));
      return (await services.get(name)).handle(action, body ?? Object.fromEntries(target.searchParams));
    }
    // Never follow a redirect carrying the local credential or a sensitive POST body.
    if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(bridge.url)) throw new Error("Invalid local bridge address.");
    const setup = target.pathname.startsWith("/rubato/onboarding/") || target.pathname === "/rubato/auth/install-provider";
    const timeout = AbortSignal.timeout(method === "GET" ? 30_000 : setup ? 1_800_000 : 180_000);
    const response = await (options.fetch ?? fetch)(bridge.url + path, {
      method, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 204) return { ok: true };
    const result = await response.json().catch(() => null);
    if (!response.ok || result === null) {
      const code = result?.error?.code;
      const reason = typeof code === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(code) ? `: ${code}` : "";
      const message = result?.error?.message;
      // Opaque token-only errors have no diagnostic value.
      const detail = typeof message === "string" && !/^[\w.-]{24,}$/.test(message.trim())
        ? redact(message.trim(), [bridge.token]) : "";
      throw new Error(`${target.pathname} returned HTTP ${response.status}${reason}.${detail ? ` ${detail}` : ""}`);
    }
    return result;
  });
  return ctx;
}

const privateKey = /(?:api[_-]?key|fishKey|token|password|secret|authorization|cookie|credential|private[_-]?key|^access|^refresh)$/i;
const credential = /(?:\bBearer\s+[^\s"']+|\bsk-[\w-]{12,}|\bya29\.[\w.-]+|\bAIza[\w-]{24,}|\b\d{5,}:[\w-]{20,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+)/gi;

// A single output boundary for service results, human-authored free text and
// errors. Keep booleans (hasBotToken) and counts usable for diagnostics.
export function redact(value, sensitive = [], key = "") {
  if (typeof value === "string") {
    if (privateKey.test(key) && value) return "[redacted]";
    let text = value.replace(credential, "[redacted]")
      .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|bot[_-]?token|password|secret|authorization)["']?\s*[:=]\s*["']?)[^\s,"'&}]+/gi, "$1[redacted]")
      .replace(/(https?:\/\/)[^/\s@]+@/g, "$1[redacted]@");
    for (const secret of sensitive) if (secret) text = text.replaceAll(secret, "[redacted]");
    return text;
  }
  if (Array.isArray(value)) return value.map((entry) => redact(entry, sensitive, key));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, redact(entry, sensitive, name)]));
}

export async function resolveInput(value, ctx, sensitive, key = "") {
  if (Array.isArray(value)) return Promise.all(value.map((item) => resolveInput(item, ctx, sensitive, key)));
  if (value && typeof value === "object") {
    if (Object.keys(value).length === 1 && (Object.hasOwn(value, "$env") || Object.hasOwn(value, "$file"))) {
      const secret = Object.hasOwn(value, "$env")
        ? ctx.env[value.$env]
        : await readFile(resolve(ctx.cwd, value.$file), "utf8");
      if (typeof secret !== "string" || !secret.trim()) throw new Error("Secret reference is empty or missing.");
      sensitive.push(secret.trim());
      return secret.trim();
    }
    const entries = await Promise.all(Object.entries(value).map(async ([name, entry]) => {
      if (["__proto__", "prototype", "constructor"].includes(name)) throw new Error("Invalid input property.");
      return [name, await resolveInput(entry, ctx, sensitive, name)];
    }));
    return Object.fromEntries(entries);
  }
  if (typeof value === "string" && privateKey.test(key)) sensitive.push(value);
  return value;
}
