import { createContext, redact, resolveInput } from "./context.mjs";
import { doctor } from "./doctor.mjs";
import { domains as config } from "./config.mjs";
import { domains as connections } from "./connections.mjs";
import { domains as desktop } from "./desktop.mjs";
import { domains as images } from "./images.mjs";
import { domains as services } from "./services.mjs";
import { domains as workflow } from "./workflow.mjs";
import { sessionPrompts } from "./session-prompts.mjs";

const domains = { ...services, ...config, ...desktop, ...images, ...workflow, sessionPrompts, ...connections };

export function catalog() {
  return Object.fromEntries(Object.entries(domains).map(([name, { description, operations }]) =>
    [name, { description, operations: { ...operations } }]));
}

export async function control({ action, domain, operation, input = {} }, options = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("input must be an object.");
  if (action === "show" && domain === undefined) {
    return {
      domains: catalog(),
      usage: "Show a domain for values and choices. Change with domain, operation and input. Use doctor to check setup.",
      secrets: 'Never paste credentials. In change input use {"$env":"NAME"} or {"$file":"/private/file"} in place of a secret.',
    };
  }
  const ctx = createContext(options);
  ctx.signal?.throwIfAborted();
  if (action === "doctor") return redact(await doctor(ctx, domains));
  if (typeof domain !== "string" || !Object.hasOwn(domains, domain)) throw new Error("Unknown domain. Use show for the catalog.");
  const owner = domains[domain];
  const sensitive = [];
  try {
    if (action === "show") {
      const { description, operations } = owner;
      return { domain, description, operations, ...redact(await owner.show(ctx, input)) };
    }
    if (action !== "change" || typeof operation !== "string" || !Object.hasOwn(owner.operations, operation)) {
      throw new Error(`Use show ${domain} for supported operations.`);
    }
    const deciding = domain === 'companions' && operation === 'decide-proposal';
    const companion = ctx.env.RUBATO_PI_ROLE === 'companion';
    if (deciding && companion) throw new Error('A companion cannot decide its own proposals. Leave the review to the user.');
    if ((deciding && (ctx.sessionId || options.getBranch || ctx.env.RUBATO_PI_ROLE)) ||
        (companion && (['companions', 'external-companions', 'push', 'calls', 'proposals', 'theme'].includes(domain) ||
        (domain === 'memory' && ['me-edit', 'me-share', 'dream-now', 'config'].includes(operation)) ||
        (domain === 'onboarding' && ['setup', 'enable-segno'].includes(operation))))) {
      const { stepOrigin, freshOrigin, userOrigin } = await import('../../companion/origin.mjs');
      const state = freshOrigin();
      for (const entry of options.getBranch?.() ?? []) stepOrigin(state, entry);
      if (!userOrigin(state.origin)) throw new Error(domain === 'proposals'
        ? 'Only the user can decide a proposal. Wait for a user-opened turn.'
        : 'Only the user can change companion settings. Wait for a user-opened turn.');
    }
    const payload = await resolveInput(input, ctx, sensitive);
    const result = await owner.change(ctx, operation, payload);
    return { domain, operation, result: redact(result, sensitive) };
  } catch (error) {
    // A JSON parser may quote the contents of a malformed secrets file.
    if (error instanceof SyntaxError) throw new Error(`Invalid ${domain} configuration.`);
    throw new Error(redact(error.message || `Could not ${action} ${domain}.`, sensitive));
  }
}
