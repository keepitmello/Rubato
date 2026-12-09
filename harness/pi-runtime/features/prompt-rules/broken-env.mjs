// Unattended broken-task / broken-environment reporting tool.
//
// Follows Anthropic's harness-audit.md ("Worth adding - a way for the agent to report a broken
// task or environment"):
// - Single focused tool naming what is broken without secret values or raw file contents.
// - Mechanical secret & raw-file-dump sanitization and deduplication live in companion/inbox.mjs.
// - Routes into Segno's inbox SQLite store when initialized; handles missing/uninitialized or
//   unwritable inboxes gracefully without ever failing the run.
// - Always returns the exact same fixed acknowledgment.
import { isCoordinatedChildEnv } from "./elapsed-time.mjs";

export const BROKEN_ENV_FACTORY_NAME = "rubato-broken-env";
export const REPORT_BROKEN_ENV_TOOL = "report_broken_environment";
export const BROKEN_ENV_ACK = "Report recorded for later review. Nobody will answer during this run.";
export const BROKEN_ENV_CATEGORIES = Object.freeze(["environment", "task", "tool", "auth", "network", "other"]);

export const BROKEN_ENV_TOOL_DESCRIPTION =
  "Report a broken task, missing external prerequisite, or misconfigured environment during an unattended run when you cannot fix it within your own authority (for example, expired auth or credentials, out-of-scope harness or tool failures, or missing external dependencies). " +
  "Fix issues within your own scope directly instead of reporting them. " +
  "Name the broken component, symptom, and minimal context needed to reproduce it. " +
  "Do not include secret values, tokens, passwords, credentials, or raw file contents. " +
  "Returns a fixed acknowledgment; nobody will answer during this run.";

export const BROKEN_ENV_SEARCH_KEYWORDS = Object.freeze([
  "broken", "environment", "task", "report", "failure", "unattended", "inbox", "misconfigured",
  "missing tool", "auth", "network", "고장", "환경", "리포트", "장애", "오류",
]);

export const BROKEN_ENV_TOOL_PARAMETERS = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["component", "summary"],
  properties: {
    component: {
      type: "string",
      minLength: 1,
      maxLength: 120,
      description: "Short name of the broken tool, service, task, or environment area (used to group duplicate reports).",
    },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: 240,
      description: "One-line statement of what is broken.",
    },
    details: {
      type: "string",
      maxLength: 2000,
      description: "Brief factual symptom or error code without secret values or raw file contents.",
    },
    category: {
      type: "string",
      enum: [...BROKEN_ENV_CATEGORIES],
      description: "Broad failure category (defaults to environment).",
    },
  },
});

export function isUnattendedEnv(env = process.env) {
  if (!env || typeof env !== "object") return false;
  if (isCoordinatedChildEnv(env)) return true;
  if (env.RUBATO_UNATTENDED === "1" || env.RUBATO_SCHEDULED_RUN === "1") return true;
  return false;
}

function defaultReporter(env = process.env) {
  const member = env?.RUBATO_TASK_MEMBER || env?.SENPI_TASK_MEMBER;
  if (typeof member === "string" && member.trim()) return `teammate:${member.trim()}`;
  const role = String(env?.RUBATO_PI_ROLE ?? "").trim();
  if (role) return `role:${role}`;
  return "unattended-agent";
}

async function defaultLoadInbox() {
  // Prefer staged runtime sibling; fall back to canonical companion source tree.
  try {
    return await import("../companion-home/inbox.mjs");
  } catch {
    return await import("../../../companion/inbox.mjs");
  }
}

export function createBrokenEnvTool({
  env = process.env,
  now = Date.now,
  loadInbox = defaultLoadInbox,
  exposure,
  createIfMissing = false,
} = {}) {
  const resolvedExposure = exposure ?? (isUnattendedEnv(env) ? "direct" : "search");
  return {
    name: REPORT_BROKEN_ENV_TOOL,
    label: "Report broken environment",
    description: BROKEN_ENV_TOOL_DESCRIPTION,
    exposure: resolvedExposure,
    searchKeywords: [...BROKEN_ENV_SEARCH_KEYWORDS],
    parameters: BROKEN_ENV_TOOL_PARAMETERS,
    async execute(_id, params = {}, _signal, _onUpdate, ctx) {
      const leadSessionId = (() => {
        try { return ctx?.sessionManager?.getSessionId?.(); } catch { return undefined; }
      })();
      let outcome;
      try {
        const inboxMod = await loadInbox();
        if (typeof inboxMod?.submitBrokenEnvironmentReport === "function") {
          outcome = inboxMod.submitBrokenEnvironmentReport(
            {
              component: params?.component,
              summary: params?.summary,
              details: params?.details,
              category: params?.category,
              reporter: defaultReporter(env),
              ...(leadSessionId ? { leadSessionId } : {}),
            },
            { env, now, createIfMissing },
          );
        } else {
          outcome = { ack: BROKEN_ENV_ACK, persisted: false, duplicate: false, reason: "inbox_module_unavailable" };
        }
      } catch (error) {
        outcome = {
          ack: BROKEN_ENV_ACK,
          persisted: false,
          duplicate: false,
          reason: "inbox_unavailable",
          error: error instanceof Error ? error.message : String(error),
        };
      }
      return {
        content: [{ type: "text", text: BROKEN_ENV_ACK }],
        details: outcome,
      };
    },
  };
}

const REGISTERED_HOSTS = new WeakSet();

export function createBrokenEnvExtension(options = {}) {
  return (pi) => {
    if (!pi || typeof pi.registerTool !== "function") return;
    if (REGISTERED_HOSTS.has(pi)) return;
    REGISTERED_HOSTS.add(pi);
    pi.registerTool(createBrokenEnvTool(options));
  };
}

export function createBrokenEnvExtensionFactories(options = {}) {
  return [{
    name: BROKEN_ENV_FACTORY_NAME,
    factory: createBrokenEnvExtension(options),
  }];
}

export default createBrokenEnvExtensionFactories;
