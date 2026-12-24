export const ROLE_PROMPT_FACTORY_NAME = "rubato-role-prompt";

export const SKILLS_LISTING_ENTRY_TYPE = "rubato.skills-listing";

export const ROLE_PROMPT_ENTRY_TYPE = "rubato.role-prompt";
const RESIDENT_ENTRY_TYPE = "rubato.companion-resident";

// The assigned job is chosen at creation. Its instructions can change in the same role file.
export const LEAD_ROLE_ENTRY_TYPE = "rubato.lead-role";

export const PROJECT_CONTEXT_ENTRY_TYPE = "rubato.project-context";

export const PROJECT_RULES_ENTRY_TYPE = "rubato.project-rules";

export const OPENING_TURN_ENTRY_TYPE = "rubato.opening-turn";
export const USER_RULES_ENTRY_TYPE = "rubato.confirmed-user-rules";
export const USER_AGENTS_ENTRY_TYPE = "rubato.user-agents";

// The always-on companion's role (harness/companion COMPANION_ROLE; that module is not staged
// with these runtime files).
export const COMPANION_ROLE = "companion";

// session-prompt's replacement entry (its patches.mjs is the source, not staged with these
// runtime files): a session holding one runs on that text alone.
export const SYSTEM_PROMPT_REPLACEMENT_ENTRY_TYPE = "rubato.system-prompt";

// What a server compaction leaves in an answer (compaction/anthropic-server-compaction.mjs
// isAnthropicCompactionBlock; a persisted session contract, not staged with these files).
export const SERVER_COMPACTION_BLOCK = Object.freeze({ type: "providerNative", subtype: "compaction" });

const PROJECT_CONTEXT = /<project_context>[\s\S]*?<\/project_context>/;

/**
 * Compose the product role prompt into the session system prompt (every request, every run shape).
 *
 * Disk-backed instructions and the skills listing are pinned until the next window
 * or completed compaction. They sit ahead of the whole history, so an edit used to rewrite the entire cached prefix
 * on the next request or the next restart (2026-09-23: one aside-browser description, 234k tokens
 * re-written). The first composition records each one as a session entry, an absent one as "";
 * later compositions, in this process or after a restart, reuse them within that scope.
 * `/reload` (session_start reason "reload") takes the current files. Skill bodies
 * are read from disk when used, so a pinned description only delays what the model sees in the
 * index, never which instructions it follows.
 */
export function createRolePromptExtension({ env = process.env } = {}) {
  return async (pi) => {
    const promptHref = env.RUBATO_ROLE_PROMPT_MODULE;
    const roleHref = env.RUBATO_ROLE_CONTRACT_MODULE;
    if (!promptHref || !roleHref) return;
    const [{ loadRolePrompt, isCompanionWindowBoundary, promptForAgentStart, skillsListingOf, filterBrowserSkills, loadOpeningTurn, loadConfirmedRules, loadUserAgents, formatUserAgentsBlock, codaLast, refreshPromptSource }, { resolveRole }] = await Promise.all([
      import(promptHref),
      import(roleHref),
    ]);
    const role = resolveRole({ env });
    const pinned = new Map();
    const projects = new Map();
    const repin = new Set();
    // null is the first window. Absence is a pin too, including across a restart.
    const pin = (id, ctx, type, live, boundary) => {
      if (!pinned.has(id)) pinned.set(id, new Map());
      const session = pinned.get(id);
      let held = session.get(type);
      // A rewind can also return to an earlier window. Consult that branch's pins.
      if (repin.has(id) && type !== RESIDENT_ENTRY_TYPE && type !== USER_RULES_ENTRY_TYPE && type !== USER_AGENTS_ENTRY_TYPE && type !== OPENING_TURN_ENTRY_TYPE) held = undefined;
      else if (!held || held.boundary !== boundary) held = recordedData(ctx, type, role);
      if (held === undefined || held.boundary !== boundary) {
        held = { value: live(), boundary };
        try { pi.appendEntry?.(type, held); } catch {}
      }
      session.set(type, held);
      return held.value;
    };
    const userInstructions = (id, ctx, boundary) => {
      if (role === COMPANION_ROLE) return "";
      // Don't insert a new section ahead of an existing pre-feature conversation.
      const legacy = () => boundary === null && ctx.sessionManager?.getBranch?.()?.some(
        (entry) => entry.type === "message" && entry.message?.role === "assistant");
      const rules = loadConfirmedRules && pin(id, ctx, USER_RULES_ENTRY_TYPE,
        () => legacy() ? "" : loadConfirmedRules({ env, cwd: ctx.cwd }), boundary);
      const agents = loadUserAgents && pin(id, ctx, USER_AGENTS_ENTRY_TYPE, () => {
        const raw = legacy() ? "" : loadUserAgents({ env });
        return formatUserAgentsBlock ? formatUserAgentsBlock(raw) : raw;
      }, boundary);
      return [rules, agents].filter(Boolean).join("\n\n");
    };
    pi.on("session_start", (event, ctx) => {
      const id = sessionIdOf(ctx);
      if (id === undefined) return;
      pinned.delete(id);
      projects.delete(id);
      if (event?.reason === "reload") repin.add(id);
      else repin.delete(id);
      if (lastBoundary(ctx) === null) userInstructions(id, ctx, null);
    });
    // The engine's base options contain the files from startup, even after a compaction.
    // Discover them again before the engine renders the first request in each new window.
    pi.on("project_context", async (event, ctx) => {
      const id = sessionIdOf(ctx);
      if (id === undefined) return;
      const boundary = lastBoundary(ctx);
      const previous = projects.get(id);
      if (previous?.boundary === boundary) return previous;
      const project = {
        boundary,
        ...(boundary === null ? {} : await event.readWindowResources?.()),
        pinRules: (context, text) => pin(id, context, PROJECT_RULES_ENTRY_TYPE, () => text, boundary),
      };
      projects.set(id, project);
      return project;
    });
    pi.on("system_prompt", async (event, ctx) => {
      // The role prompt rebuilds the whole prompt from the engine rendering. Handlers that ran
      // before it (context-notes guidance, project rules, todo) appended to that rendering; carry
      // their additions over instead of dropping them. Until 2026-09-23 they were silently lost.
      const base = typeof event.basePrompt === "string" ? event.basePrompt : undefined;
      const current = typeof event.systemPrompt === "string" ? event.systemPrompt : "";
      const additions = base !== undefined && current.startsWith(base) ? current.slice(base.length) : "";
      const id = sessionIdOf(ctx);
      const boundary = event.project ? event.project.boundary : lastBoundary(ctx);
      const hooks = { env, renderCoda: false };
      let input = base ?? current;
      if (id !== undefined) {
        // The role can reload on an in-place compaction. The resident block (including the
        // directory) lives as long as the actual window, including across a process restart.
        const pinResident = read => pin(id, ctx, RESIDENT_ENTRY_TYPE, read,
          ctx.sessionManager?.getBranch?.()?.findLast(isCompanionWindowBoundary)?.id ?? null);
        if (loadRolePrompt) hooks.loadRolePrompt = () => pin(id, ctx, ROLE_PROMPT_ENTRY_TYPE,
          () => [loadRolePrompt(role, { env, pinResident, markCoda: true }), role === "lead" && recordedEntry(ctx, LEAD_ROLE_ENTRY_TYPE)].filter(Boolean).join("\n\n"),
          boundary);
        hooks.pinSkills = (read) => pin(id, ctx, SKILLS_LISTING_ENTRY_TYPE, read, boundary);
        const context = input.match(PROJECT_CONTEXT)?.[0] ?? "";
        const held = pin(id, ctx, PROJECT_CONTEXT_ENTRY_TYPE, () => context, boundary);
        // Restore even a deleted section on resume, before the role filters project context.
        if (context !== held) input = context
          ? input.replace(context, () => held) : `${input}\n\n${held}`;
      }
      // launch.mjs may have embedded a second, startup-time listing. When the last
      // engine skill disappears, don't fall back to that stale copy.
      if (event.project?.skills && !event.project.skills.some((skill) => !skill.disableModelInvocation)) {
        const stale = skillsListingOf?.(input);
        if (stale) input = without(input, stale);
      }
      const rebuilt = promptForAgentStart({ ...event, systemPrompt: input }, ctx, role, hooks);
      let composed = additions.trim().length > 0 ? `${rebuilt}\n\n${additions.trim()}` : rebuilt;
      if (id !== undefined) {
        repin.delete(id);
        const block = userInstructions(id, ctx, boundary);
        if (block) composed = `${composed}\n\n${block}`;
      }
      // The closing piece is the last thing in the prompt, after the additions too
      // (Roo build.sh: "마지막 토큰 슬롯을 루 목소리로 점유").
      if (typeof filterBrowserSkills === "function") composed = filterBrowserSkills(composed, env, role);
      if (typeof codaLast === "function") composed = codaLast(composed);
      return { systemPrompt: composed };
    });
    // Context runs before the forced-prompt projection, including for a replacement prompt.
    pi.on("context", async (event, ctx) => {
      const id = sessionIdOf(ctx);
      if (id === undefined) return;
      const branch = ctx.sessionManager?.getBranch?.() ?? [];
      const boundary = branch.findLast(isPromptBoundary)?.id ?? null;
      const source = branch.findLast((entry) => entry.type === "custom" &&
        (entry.customType === SYSTEM_PROMPT_REPLACEMENT_ENTRY_TYPE || entry.customType === LEAD_ROLE_ENTRY_TYPE));
      if (boundary !== null && source && source.data?.boundary !== boundary && refreshPromptSource &&
          (source.data?.source || source.data?.companionId)) {
        const value = await refreshPromptSource(source.data, { env });
        pi.appendEntry(source.customType, { ...source.data, value, boundary });
      }
      if (source?.customType === SYSTEM_PROMPT_REPLACEMENT_ENTRY_TYPE || !loadOpeningTurn) return;
      const text = pin(id, ctx, OPENING_TURN_ENTRY_TYPE, () => {
        const started = boundary === null && event.messages.some((message) => message?.role === "assistant");
        return started ? "" : loadOpeningTurn({ env });
      }, boundary);
      if (!text) return;
      return { messages: [openingTurnMessage(text), ...event.messages] };
    });
  };
}

/** A finished assistant turn the provider adapters replay as plain text from another model. */
export function openingTurnMessage(text) {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "rubato-opening",
    provider: "rubato",
    model: "rubato-opening",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 0,
  };
}

// Drop a section the way the prompt is joined, so the result matches a composition without it.
function without(prompt, section) {
  const start = prompt.indexOf(section);
  const before = prompt.slice(0, start).trimEnd();
  const after = prompt.slice(start + section.length).trimStart();
  return before && after ? `${before}\n\n${after}` : before + after;
}

function sessionIdOf(ctx) {
  try {
    const id = ctx?.sessionManager?.getSessionId?.();
    return typeof id === "string" && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

// Skills-listing entries in existing sessions carry the text under `listing`.
function recordedEntry(ctx, customType) {
  const data = recordedData(ctx, customType);
  const value = data?.value ?? data?.listing;
  return typeof value === "string" ? value : undefined;
}

/** The latest entry of `customType` on this branch whose value is text: `{ value, boundary? }`. */
function recordedData(ctx, customType, role) {
  let branch;
  try { branch = ctx?.sessionManager?.getBranch?.(); } catch { return undefined; }
  if (!Array.isArray(branch)) return undefined;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (entry?.type !== "custom" || entry.customType !== customType) continue;
    const value = entry.data?.value ?? entry.data?.listing;
    if (typeof value !== "string") continue;
    if ("boundary" in entry.data) return { value, boundary: entry.data.boundary };
    // Companion roles already used window pins. A pre-feature companion needs its pieces once.
    if (role === COMPANION_ROLE && customType === ROLE_PROMPT_ENTRY_TYPE) return { value };
    // A pre-upgrade snapshot belongs to the window it was written in, not the one we resume in.
    return { value, boundary: branch.slice(0, index).findLast(isPromptBoundary)?.id ?? null };
  }
  return undefined;
}

/**
 * The id of the last point on this branch where the conversation's prefix was rewritten: a
 * compaction entry (a new window, or a summary) or an answer carrying a server compaction. null
 * when there is none yet.
 */
export function lastBoundary(ctx) {
  let branch;
  try { branch = ctx?.sessionManager?.getBranch?.(); } catch { return null; }
  if (!Array.isArray(branch)) return null;
  return branch.findLast(isPromptBoundary)?.id ?? null;
}

export function isPromptBoundary(entry) {
  if (entry?.type === "compaction") return true;
  const content = entry?.type === "message" && entry.message?.role === "assistant" ? entry.message.content : undefined;
  return Array.isArray(content) && content.some((block) => block?.type === SERVER_COMPACTION_BLOCK.type
    && block.subtype === SERVER_COMPACTION_BLOCK.subtype && typeof block.raw?.content === "string" && block.raw.content.length > 0);
}

export function createRolePromptExtensionFactories({ env = process.env } = {}) {
  return [{
    name: ROLE_PROMPT_FACTORY_NAME,
    factory: createRolePromptExtension({ env }),
  }];
}

export default createRolePromptExtensionFactories;

