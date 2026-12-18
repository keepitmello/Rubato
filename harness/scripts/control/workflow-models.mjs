import {
  EFFORTS, POOL_NAMES, RULE_KINDS, SEAT_FOLLOWS, SEAT_IDS, SEAT_NAMES, TOOL_SEATS,
  normalizeAllocation, resolveSeat, WORKER_TIERS, workerSeatForTier,
} from "../../pi-runtime/features/session-link/agent-allocation.mjs";
import { catalogSlugs, isProductCatalogSlug } from "../../../packages/model-core/src/product-model-catalog.mjs";

const post = (ctx, path, body = {}) => ctx.request(`/rubato/${path}`, { method: "POST", body });
const record = value => value && typeof value === "object" && !Array.isArray(value);

function fields(input, allowed) {
  if (!record(input) || !Object.keys(input).length || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new Error(`Supply one or more of: ${allowed.join(", ")}.`);
  }
}

async function customModels(ctx) {
  const { providers } = await post(ctx, "auth/custom-models");
  return Object.entries(providers).flatMap(([provider, rows]) => rows.map(({ id }) => `${provider}/${id}`));
}

function checkEffort(effort) {
  if (effort != null && !EFFORTS.includes(effort)) throw new Error(`Expected ${EFFORTS.join(", ")}.`);
}

function checkModel(model, custom) {
  if (typeof model !== "string" || !model.trim() || (!isProductCatalogSlug(model) && !custom.includes(model))) {
    throw new Error("Unknown model. Use a provider/model from models.show or register a custom model first.");
  }
}

async function changeAllocation(ctx, input, custom) {
  for (const flag of ["reset", "adoptDefaults", "dismissDefaultsUpdate"]) {
    if (input[flag] === true) {
      fields(input, [flag]);
      return post(ctx, "models/allocation-update", input);
    }
  }
  fields(input, ["seats", "rules", "considerQuota"]);
  if ("considerQuota" in input && typeof input.considerQuota !== "boolean") throw new Error("considerQuota must be boolean.");
  if ("seats" in input) fields(input.seats, SEAT_IDS);
  const normalized = normalizeAllocation(input);
  for (const [id, seat] of Object.entries(input.seats ?? {})) {
    if (seat === null) continue;
    fields(seat, ["models"]);
    if (!Array.isArray(seat.models) || normalized.seats[id].models.length !== seat.models.length) {
      throw new Error("Invalid, duplicate or too many models in a pool.");
    }
    for (const entry of seat.models) {
      if (typeof entry !== "string") fields(entry, ["model", "effort"]);
      checkModel(typeof entry === "string" ? entry : entry.model, custom);
      checkEffort(entry.effort);
    }
  }
  if ("rules" in input) {
    if (!Array.isArray(input.rules) || normalized.rules.length !== input.rules.length) throw new Error("Invalid allocation rules.");
    for (const rule of input.rules) {
      checkEffort(rule.effort);
      if (rule.kind === "fixed") checkModel(rule.model, custom);
      if (rule.kind === "approval" || rule.kind === "avoid") {
        for (const model of rule.models) checkModel(model, custom);
      }
    }
  }
  // The service replaces the entire file. Merge only stored overrides: never pin a
  // connected-provider default just because another role was edited.
  const { stored, configError } = await post(ctx, "models/allocation-status");
  if (configError) throw new Error("Repair or explicitly reset the unreadable allocation before editing.");
  return post(ctx, "models/allocation-update", {
    ...stored, ...input, seats: { ...stored?.seats, ...input.seats },
  });
}

const reads = {
  allocation: "models/allocation-status",
  guide: "models/guide-status",
  thinking: "auth/effort",
  title: "memory/title-models",
  dream: "memory/status",
  computerUse: "computer-use/status",
};

export const models = {
  description: "Model pools, role assignments, thinking, title, dream, Guide and shared browser/computer use. Show {section?} for one role. For the new conversation model use server.patch defaultModelSelection; for companions use companions.",
  operations: {
    allocation: "Patch {seats?:{roleId:{models:[{model,effort?}]}|null},rules?:[rule],considerQuota?:boolean}. null follows defaults. Or {reset:true}, {adoptDefaults:true}, {dismissDefaultsUpdate:true}.",
    "computer-use": "Shared browser/desktop pool: {tier:'main'|'light',models:[{model,effort?}]|null}. null restores defaults.",
    thinking: "New conversations: {defaultLevel} or {model,level}; level:null clears that model's override.",
    guide: "Set Guide with {model}; null restores automatic selection.",
    title: "Titles and summaries: {models?:[{model,reasoning?}]|null,language?:language code or name|null}. null resets.",
    dream: "Set ordered fallback lists: {models?,skillTriageModels?,skillDraftModels?}, each [{model,reasoning?}]. Set either skill list to null to reset.",
  },
  async show(ctx, { section } = {}) {
    if (section !== undefined && !Object.hasOwn(reads, section)) throw new Error(`Choose ${Object.keys(reads).join(", ")}.`);
    const values = {};
    const unavailable = [];
    let custom = [];
    await Promise.all([
      customModels(ctx).then(rows => { custom = rows; }, () => { unavailable.push("customModels"); }),
      ...Object.entries(reads).filter(([key]) => section === undefined || section === key ||
        (key === "allocation" && section === "computerUse")).map(async ([key, path]) => {
        try {
          const state = await post(ctx, path);
          if (key === "dream") {
            const { models, customModels, skillTriageModels, skillDraftModels } = state;
            values[key] = { models, customModels, skillTriageModels, skillDraftModels };
          } else values[key] = state;
        } catch (error) {
          if (key === section || ctx.signal?.aborted) throw error;
          unavailable.push(key);
        }
      }),
    ]);
    if (values.allocation?.allocation) {
      values.resolved = Object.fromEntries(SEAT_IDS.map(id => [id, resolveSeat(values.allocation.allocation, id)]));
    }
    return {
      values, ...(unavailable.length ? { unavailable: unavailable.sort() } : {}),
      choices: {
        sections: Object.keys(reads), models: [...new Set([...catalogSlugs(), ...custom])], effort: EFFORTS,
        roles: SEAT_NAMES, pools: POOL_NAMES, follows: SEAT_FOLLOWS, tools: TOOL_SEATS,
        ruleKinds: RULE_KINDS, rules: ["{kind:'fixed',work,model,effort?}", "{kind:'avoid',seat,models}", "{kind:'approval',models}", "{kind:'note',text}"],
        workerTiers: WORKER_TIERS,
      },
    };
  },
  async change(ctx, operation, input) {
    const custom = await customModels(ctx).catch(() => []);
    switch (operation) {
      case "allocation": return changeAllocation(ctx, input, custom);
      case "computer-use": {
        fields(input, ["tier", "models"]);
        if (!WORKER_TIERS.includes(input.tier)) throw new Error(`Choose ${WORKER_TIERS.join(", ")}.`);
        const id = workerSeatForTier(input.tier);
        return changeAllocation(ctx, { seats: { [id]: input.models === null ? null : { models: input.models } } }, custom);
      }
      case "guide":
        fields(input, ["model"]);
        if (input.model !== null) checkModel(input.model, custom);
        return post(ctx, "models/guide-update", input);
      case "thinking":
        fields(input, "defaultLevel" in input ? ["defaultLevel"] : ["model", "level"]);
        if ("model" in input) checkModel(input.model, custom);
        return post(ctx, "auth/set-effort", input);
      case "title":
      case "dream": {
        fields(input, operation === "title" ? ["models", "language"] : ["models", "skillTriageModels", "skillDraftModels"]);
        for (const [key, list] of Object.entries(input)) {
          if (key === "language" || list === null) continue;
          if (!Array.isArray(list)) throw new Error("Expected a model ladder.");
          for (const entry of list) {
            fields(entry, ["model", "reasoning"]);
            checkModel(entry.model, custom);
            checkEffort(entry.reasoning);
          }
        }
        const body = { ...input };
        if (operation === "title" && "models" in input) {
          body.titleModels = input.models;
          delete body.models;
        }
        return post(ctx, "memory/config", body);
      }
      default: throw new Error("Unknown models operation.");
    }
  },
};
