import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { models } from "./workflow-models.mjs";
import { domains as configDomains } from "./config.mjs";
import { mcp } from "./workflow-mcp.mjs";

const presets = {
  description: "Named Agent session presets in Rubato config. Show or change {scope?:'user'|'project'}; default user.",
  operations: {
    set: "Create or replace {name,definition:{description?,prompt?,model?,reasoning?,tools?,...},scope?}. Use the name as Agent preset.",
    remove: "Remove {name,scope?} from this layer.",
  },
  async show(ctx, { scope } = {}) {
    const { values, choices, scope: layer } = await configDomains.config.show(ctx, { scope });
    return {
      scope: layer, values: values.agents ?? {},
      choices: { scope: ["user", "project"], name: Object.keys(values.agents ?? {}),
        agents: choices.properties.agents, $defs: choices.$defs },
    };
  },
  async change(ctx, operation, { name, definition, scope }) {
    if (typeof name !== "string" || !name.trim() || name !== name.trim()) throw new Error("Supply a preset name.");
    if (!Object.hasOwn(presets.operations, operation)) throw new Error("Unknown preset operation.");
    if (operation === "set" && !definition) throw new Error("Supply a preset definition.");
    return configDomains.config.change(ctx, operation === "set" ? "set" : "reset", {
      scope, path: ["agents", name], value: definition,
    });
  },
};

const prompts = {
  description: "User AGENTS.md and lead system prompt. Edits apply to new sessions, new context windows and completed compactions. Show {target?:'agents'|'lead'}; omit for both.",
  operations: {
    "save-agents": "Replace user AGENTS.md with {text}.",
    "save-lead": "Override the lead system prompt with {text}.",
    "reset-lead": "Remove the override and use Rubato's built-in prompt.",
  },
  async show(ctx, { target } = {}) {
    const targets = ["agents", "lead"];
    if (target !== undefined && !targets.includes(target)) throw new Error("Choose agents or lead.");
    const state = await ctx.request("/rubato/prompts/state", { method: "POST", body: {} });
    return { values: target ? state[target] : state, choices: { target: targets } };
  },
  async change(ctx, operation, { text }) {
    if (!Object.hasOwn(prompts.operations, operation)) throw new Error("Unknown prompt operation.");
    const reset = operation === "reset-lead";
    if (!reset && typeof text !== "string") throw new Error("Supply prompt text.");
    const { agents, lead } = await ctx.request(`/rubato/prompts/${operation}`, { method: "POST", body: reset ? {} : { text } });
    return { agentsExist: agents.exists, customLead: lead.isCustom };
  },
};

const skills = {
  description: "List installed and bundled skills, or show {name} to read one by catalog name.",
  operations: {},
  async show({ home, env }, { name } = {}) {
    const { loadSkillEntries } = await import("../../rubato-pi/src/skills-section.mjs");
    const user = dirname(home);
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const { settlementRow } = await import("../../companion/presentations.mjs");
    const entries = loadSkillEntries([
      { dir: join(user, ".agents", "skills"), source: "agents" },
      { dir: join(env.RUBATO_PI_CODING_AGENT_DIR || env.PI_CODING_AGENT_DIR || join(user, ".rubato-pi", "agent"), "skills"), source: "pi" },
      { dir: join(root, "skills"), source: "bundled" },
      { dir: join(root, "companion", "skills"), source: "companion" },
      { dir: join(root, "companion", "product-skills"), source: "companion-product" },
    ], { env, filter: skill => skill.name !== "companion-first-week" || (env.RUBATO_PI_ROLE === "companion" && Boolean(settlementRow(env))) });
    const choices = { name: entries.map(entry => entry.name) };
    if (name === undefined) return { values: entries, choices };
    // Never construct paths from a caller's name.
    const skill = entries.find(entry => entry.name === name);
    if (!skill) throw new Error("Unknown skill. Show skills without a name for available choices.");
    return { values: { ...skill, text: await readFile(skill.filePath, "utf8") }, choices };
  },
};

const proposals = {
  description: "Published workflow improvements. Show {status?} or {id} for the problem, change, evidence, review, target, decision and progress. Only act on the user's choice.",
  operations: {
    approve: "Apply a reviewed skill {id,revision?}. Check its diff first. A conflict needs fresh review; AGY sync is tracked separately.",
    reject: "Decline {id,revision?,reason?} and suppress repeats.",
    dispatch: "Start one ordinary lead {id,revision?,requestId?} after confirming origin.workspacePath, brief.action and target.checkSpec with the user. Retry the same request after interruption. Show {id} for progress.",
    "mark-fixed": "Close a structural proposal {id,revision?} on user confirmation that it is already fixed.",
  },
  async show(ctx, { id, status = "all" } = {}) {
    const choices = { status: ["all", "pending", "ready_for_user", "in_progress", "approved", "rejected"] };
    if (!choices.status.includes(status)) throw new Error("Invalid proposal status.");
    if (id !== undefined) {
      return { values: await ctx.request("/rubato/memory/skill-proposal-show", { method: "POST", body: { id } }), choices };
    }
    const list = await ctx.request("/rubato/memory/skill-proposals", { method: "POST", body: { status } });
    return { values: list, choices: { ...choices, id: list.proposals.map(row => row.id) } };
  },
  async change(ctx, operation, { id, revision, requestId, reason, forceOverwriteOnConflict }) {
    if (!Object.hasOwn(proposals.operations, operation)) throw new Error("Unknown proposal operation.");
    if (forceOverwriteOnConflict) throw new Error("Review the changed target before applying.");
    const body = { id, revision, requestId, ...(operation === "reject" ? { reason } : {}) };
    const { proposal, ...receipt } = await ctx.request(`/rubato/memory/skill-proposal-${operation}`, { method: "POST", body });
    return { ...proposal, ...receipt };
  },
};

export const domains = { models, prompts, presets, skills, proposals, mcp };
