import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CODA_PIECES } from "../../prompts/manifest.mjs";
import { roleAllowsSkill, skillsSection, SKILL_DIRS } from "./skills-section.mjs";
import { browserSkillSelector } from "../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs";
import { computerUseSupportedOnPlatform } from "../../pi-runtime/features/media-tools/src/research/computer-use-config.mjs";
import { resolveRole } from "./role-contract.mjs";
import { CODA_OPEN, CODA_CLOSE, codaLast, composeCompanionPrompt, COMPANION_ROLE } from "../../companion/companion.mjs";
export { isCompanionWindowBoundary } from "./context-notes/protocol.mjs";
import { settlementRow } from "../../companion/presentations.mjs";
import { usesProductTexts } from "../../companion/registry.mjs";

// The companion's closing piece goes to the very end of the system prompt (companion.mjs codaLast).
export { codaLast };
export { refreshPromptSource } from "./prompt-sources.mjs";

// The role extension is shared by leads and lightweight children. Resolve the selected records
// through the memory runtime, without loading all the lead's memory tools into a child.
export function loadConfirmedRules({ env, cwd = process.cwd() }) {
  const root = env.RUBATO_MEMORY_HOME?.trim() ? resolve(cwd, env.RUBATO_MEMORY_HOME) : join(homedir(), ".rubato", "memory");
  if (!existsSync(join(root, "agents/user.shared/runtime/rule-choices.json"))) return "";
  const bundled = fileURLToPath(new URL("../../../packages/rubato-runtime/src/user-memory/cli.bundled.mjs", import.meta.url));
  if (existsSync(bundled)) {
    const childEnv = { ...process.env, ...env, RUBATO_MEMORY_HOME: root, ...(process.versions?.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) };
    const result = spawnSync(process.execPath, [bundled, "rule-block"], { cwd, env: childEnv, encoding: "utf8", timeout: 15_000, windowsHide: true });
    if (result.status !== 0) {
      console.warn("Rubato could not load confirmed memory rules:", result.error?.message ?? result.stderr.trim());
      return "";
    }
    return result.stdout;
  }
  const cli = fileURLToPath(new URL("../../../packages/rubato-runtime/src/user-memory/cli.ts", import.meta.url));
  const bunBin = process.platform === "win32" ? "bun.exe" : "bun";
  const result = spawnSync(bunBin, [cli, "rule-block"], { cwd, env: { ...process.env, ...env, RUBATO_MEMORY_HOME: root }, encoding: "utf8", timeout: 15_000, windowsHide: true });
  if (result.status !== 0) {
    console.warn("Rubato could not load confirmed memory rules:", result.error?.message ?? result.stderr.trim());
    return "";
  }
  return result.stdout;
}

const SKILLS_SECTION = "The following skills provide specialized instructions";
const BUNDLED_DISPATCHED_SKILL = join(dirname(fileURLToPath(import.meta.url)), "../../skills/dispatched/SKILL.md");
const BUNDLED_RETURN_SKILL = join(dirname(fileURLToPath(import.meta.url)), "../../skills/return/SKILL.md");
/**
 * Skills that are Segno's own (its settings): kept out of the shared skills folder every session and
 * CLI reads, and listed only in the companion's prompt, so no other conversation takes them as its own.
 */
export const COMPANION_SKILL_DIRS = Object.freeze([
  { dir: join(dirname(fileURLToPath(import.meta.url)), "../../companion/skills"), source: "companion" },
  // Defaults a companion's own skill of the same name replaces (the first one listed wins): a
  // companion made in the app rewrites itself by prompting-principles, and one that already keeps
  // its own version, in its skillDirs or beside these, keeps reading that one.
  { dir: join(dirname(fileURLToPath(import.meta.url)), "../../companion/skill-defaults"), source: "companion-default" },
  // Only this maintenance skill, even before the first shared-skill sync.
  { dir: join(dirname(fileURLToPath(import.meta.url)), "../../skills/harness-engineering"), source: "companion-default" },
]);
/**
 * Operational skills for companions that live on Rubato's own texts (Segno and app-created
 * companions): rhythm/heartbeat, home records, and sleep wrap-up. Hand-registered homes keep
 * their own skills in `skillDirs` and never borrow these path-bound texts.
 */
export const COMPANION_PRODUCT_SKILL_DIRS = Object.freeze([
  { dir: join(dirname(fileURLToPath(import.meta.url)), "../../companion/product-skills"), source: "companion-product" },
]);
/**
 * Shared skills withheld from every companion's skill listing: coding/repo-only guides, worker
 * receive contracts, low-level tool fallbacks, and skills that conflict with companion home
 * memory or persona principles. A companion's own `skillDirs` is never filtered by this list.
 */
export const COMPANION_EXCLUDED_SHARED_SKILLS = Object.freeze(new Set([
  "agent-taskforce",
  "artifact-publish",
  "browser-cli",
  "chatgpt-work-outpost",
  "codex-discusser",
  "codex-peer",
  "codex-reviewer",
  "context-handoff",
  "discuss-blind",
  "dispatched",
  "find-skills",
  "frontend-ux-router",
  "insane-search",
  "keep-simple",
  "laws",
  "cua-driver",
  "memory-discipline",
  "operate-duo-windows",
  "outpost",
  "outpost-playwright",
  "return",
  "reverse-engineer-anything",
  "supabase-postgres-best-practices",
  "vercel-react-best-practices",
  "wrapping-sessions",
  "wy-server",
]));
const COMPANION_OWN_SKILL_SOURCES = new Set(["personal-companion", "companion", "companion-default", "companion-product"]);
const NON_INTERACTIVE_MODES = new Set(["json", "print"]);
const DEFAULT_AGENT_DIR_SEGMENTS = [".rubato-pi", "agent"];

function envHomeDir(env = process.env) {
  return env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
}

export function rolePromptsRoot(env = process.env) {
  if (env.RUBATO_PROMPTS_DIR) return env.RUBATO_PROMPTS_DIR;
  return join(envHomeDir(env), ".agents", "rubato");
}

export function rubatoUserHome(env = process.env) {
  if (env.RUBATO_HOME?.trim()) return env.RUBATO_HOME.trim();
  return join(envHomeDir(env), ".rubato");
}

// User-level AGENTS.md appended to non-companion system prompts.
export function userAgentsPath(env = process.env) {
  if (env.RUBATO_USER_AGENTS_FILE?.trim()) return env.RUBATO_USER_AGENTS_FILE.trim();
  return join(rubatoUserHome(env), "AGENTS.md");
}

// User override for the lead system prompt; when absent, the built-in lead prompt is used.
export function userLeadPromptPath(env = process.env) {
  if (env.RUBATO_LEAD_PROMPT_FILE?.trim()) return env.RUBATO_LEAD_PROMPT_FILE.trim();
  return join(rubatoUserHome(env), "lead-system-prompt.md");
}

// A single file instead of assembling one from pieces (base + core + voice).
// rubato-soul sets this to ~/Documents/SOUL.md.
export function customPromptPath(env = process.env) {
  const path = env.RUBATO_SYSTEM_PROMPT_FILE;
  return path && path.length > 0 ? path : null;
}

// Four roles, three prompt files: owner and verifier share `teammate.pi.md`
// because verification is a workstream whose artifact is a judgement. A plain
// task child is an `agent`: it receives one brief and returns evidence.
//
// The `.pi` in the filename is lineage: these are built from the pi pieces in
// harness/prompts/. The fx runtime that owned the unsuffixed build is gone.
export function promptNameForRole(role) {
  if (role === "lead") return "lead.pi.md";
  if (role === "agent") return "agent.pi.md";
  return "teammate.pi.md";
}

export function isCloudStubReadError(error) {
  const errno = Number(error?.errno);
  if (errno === 11 || errno === -11) return true;
  const code = String(error?.code ?? "");
  if (code === "EDEADLK" || code === "EAGAIN") return true;
  return /deadlock|unknown system error -11/i.test(String(error?.message ?? error ?? ""));
}

export function materializeLocalFile(path, { spawnSyncImpl = spawnSync, platform = process.platform } = {}) {
  if (platform !== "darwin" || typeof path !== "string" || path.length === 0) return false;
  const result = spawnSyncImpl("chflags", ["nodataless", path], { stdio: "ignore" });
  return result?.status === 0;
}

function promptReadError(path, error) {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(
    `rubato-pi system prompt unreadable: ${path} (${detail}). ` +
      "iCloud Optimize 로 파일이 이 맥에 없을 수 있다. Finder 에서 한 번 열거나 Always Keep Downloaded 로 고정해라.",
  );
}

export function readPromptFile(path, {
  readFile = readFileSync,
  materialize = materializeLocalFile,
} = {}) {
  try {
    return readFile(path, "utf8");
  } catch (error) {
    if (!isCloudStubReadError(error)) throw promptReadError(path, error);
    materialize(path);
    try {
      return readFile(path, "utf8");
    } catch (retryError) {
      throw promptReadError(path, retryError);
    }
  }
}

/** The companion's default prompt pieces (harness/prompts/companion); a person's own versions override them. */
export function companionDefaultsDir(env = process.env) {
  return join(rolePromptsRoot(env), "companion");
}

export function loadDefaultRolePrompt(role, {
  markCoda = false,
  env = process.env,
  readFile = readFileSync,
  materialize = materializeLocalFile,
} = {}) {
  const path = join(rolePromptsRoot(env), ".build", promptNameForRole(role));
  if (!existsSync(path)) {
    throw new Error(`rubato-pi role prompt missing: ${path}`);
  }
  const text = readPromptFile(path, { readFile, materialize });
  // build.sh heads each build with a do-not-edit comment for people opening the file. The
  // model does not need it, and the preamble has to be the first thing it reads.
  const body = text.replace(BUILD_HEADER, "");
  if (!markCoda) return body;
  let tail = Number(text.match(/^<!--[^\n]* coda=(\d+) -->/)?.[1]);
  // An installed bundle can predate the split metadata. Never guess from prose or
  // mix versions: only move a byte-for-byte matching suffix from that same bundle.
  if (!tail && text.startsWith("<!-- 생성물입니다.")) {
    const files = CODA_PIECES.map(name => join(rolePromptsRoot(env), name));
    if (files.every(existsSync)) {
      const suffix = files.map(file => `${readPromptFile(file, { readFile, materialize })}\n`).join("");
      if (body.endsWith(suffix)) tail = suffix.length;
    }
  }
  if (!tail || tail >= body.length) return body;
  return `${body.slice(0, -tail)}${CODA_OPEN}${body.slice(-tail)}${CODA_CLOSE}`;
}

export function loadUserLeadPrompt({
  env = process.env,
  readFile = readFileSync,
  materialize = materializeLocalFile,
} = {}) {
  const path = userLeadPromptPath(env);
  if (!existsSync(path)) return null;
  const text = readPromptFile(path, { readFile, materialize });
  return text.trim().length > 0 ? text : null;
}

export function loadUserAgents({
  env = process.env,
  readFile = readFileSync,
  materialize = materializeLocalFile,
} = {}) {
  const path = userAgentsPath(env);
  if (!existsSync(path)) return "";
  const text = readPromptFile(path, { readFile, materialize }).trim();
  return text;
}

export function formatUserAgentsBlock(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return "";
  return `<user_instructions source="~/.rubato/AGENTS.md">\n${trimmed}\n</user_instructions>`;
}

export function loadRolePrompt(role, {
  markCoda = false,
  env = process.env,
  readFile = readFileSync,
  materialize = materializeLocalFile,
  pinResident,
} = {}) {
  // The companion is composed from its pieces when the prompt is built, not by build.sh: the
  // person's versions live outside the repository (harness/companion). A custom prompt file
  // replaces the leads' prompt, not the companion's.
  if (role === COMPANION_ROLE) {
    return composeCompanionPrompt({ defaultsDir: companionDefaultsDir(env), env, pinResident, readFile: (path) => readFile(path, "utf8") });
  }
  const custom = customPromptPath(env);
  if (custom) {
    if (!existsSync(custom)) {
      throw new Error(`rubato-pi system prompt missing: ${custom}`);
    }
    return readPromptFile(custom, { readFile, materialize });
  }
  if (role === "lead") {
    const userLead = loadUserLeadPrompt({ env, readFile, materialize });
    if (userLead !== null) return userLead;
  }
  return loadDefaultRolePrompt(role, { env, readFile, materialize, markCoda });
}

const BUILD_HEADER = /^<!--[^\n]*-->\s*/;

export const OPENING_TURN_FILE = "opening-turn.pi.md";

/**
 * The assistant turn placed ahead of the conversation, read as written from the prompt pieces.
 * A custom prompt file replaces the whole product prompt, so it gets no opening turn; "" means
 * none.
 */
export function loadOpeningTurn({
  env = process.env,
  readFile = readFileSync,
  materialize = materializeLocalFile,
} = {}) {
  // The opening turn answers the leads' preamble; the companion has its own.
  if (customPromptPath(env) || resolveRole({ env }) === COMPANION_ROLE) return "";
  if (resolveRole({ env }) === "lead" && loadUserLeadPrompt({ env, readFile, materialize }) !== null) return "";
  const path = join(rolePromptsRoot(env), OPENING_TURN_FILE);
  if (!existsSync(path)) return "";
  return readPromptFile(path, { readFile, materialize }).trim();
}

// Owner and verifier share teammate.pi.md, so the runtime says which one this session is.
// Lead and agent have their own prompt files and get only the label.
export function assignedRoleSection(role) {
  const contracts = {
    lead: "",
    owner: "I own the assigned outcome under the workstream-owner contract, including its integration when assigned.",
    verifier: "I give an independent, evidence-backed judgment under the independent-verifier contract; the owner makes the fix.",
    agent: "",
    companion: "",
  };
  if (!Object.hasOwn(contracts, role)) return "";
  return [`## Runtime-assigned role`, "", `Role: ${role}`, contracts[role]].filter((line, i) => i < 3 || line).join("\n");
}

export function modelIdentityLine(model) {
  const id = model?.id;
  if (typeof id !== "string" || id.length === 0) return "";
  const provider = model?.provider;
  const catalogId = typeof provider === "string" && provider.length > 0 ? `${provider}/${id}` : id;
  const displayName = typeof model.name === "string" && model.name.length > 0 ? model.name : id;
  const brandedName = provider === "anthropic" && !/^claude\b/i.test(displayName)
    ? `Claude ${displayName}`
    : displayName;
  return `I am ${brandedName} (${catalogId}).`;
}

export function isNonInteractiveCli(argv = []) {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--print" || token === "-p") return true;
    if (token === "--mode") {
      if (NON_INTERACTIVE_MODES.has(argv[i + 1])) return true;
      continue;
    }
    if (typeof token === "string" && token.startsWith("--mode=") && NON_INTERACTIVE_MODES.has(token.slice("--mode=".length))) {
      return true;
    }
  }
  return false;
}

export function skillMarkdownBody(raw) {
  const normalized = String(raw).replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) return normalized.trim();
  const closing = normalized.indexOf("\n---", 4);
  if (closing < 0) return normalized.trim();
  return normalized.slice(closing + 4).replace(/^\n/, "").trim();
}

export function dispatchedSkillPath({ dirs = SKILL_DIRS, exists = existsSync } = {}) {
  for (const { dir } of dirs) {
    const path = join(dir, "dispatched", "SKILL.md");
    if (exists(path)) return path;
  }
  return exists(BUNDLED_DISPATCHED_SKILL) ? BUNDLED_DISPATCHED_SKILL : null;
}

export function sessionFileFromArgv(argv = []) {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--session" && typeof argv[i + 1] === "string" && argv[i + 1].length > 0) {
      return argv[i + 1];
    }
    if (typeof token === "string" && token.startsWith("--session=") && token.length > "--session=".length) {
      return token.slice("--session=".length);
    }
  }
  return null;
}

export function defaultAgentReportsDir({ env = process.env, home = homedir } = {}) {
  const agentDir = env.RUBATO_PI_CODING_AGENT_DIR
    || env.SENPI_CODING_AGENT_DIR
    || env.PI_CODING_AGENT_DIR
    || join(typeof home === "function" ? home() : home, ...DEFAULT_AGENT_DIR_SEGMENTS);
  return join(agentDir, "reports");
}

export function defaultReturnDetailPath({
  argv = [],
  env = process.env,
  now = Date.now,
  home = homedir,
} = {}) {
  const override = env.RUBATO_RETURN_DETAIL;
  if (typeof override === "string" && override.length > 0) return override;
  const session = sessionFileFromArgv(argv);
  if (session) return `${session}.return.md`;
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  return join(defaultAgentReportsDir({ env, home }), `${stamp}-return.md`);
}

export function returnSkillPath({ dirs = SKILL_DIRS, exists = existsSync } = {}) {
  for (const { dir } of dirs) {
    const path = join(dir, "return", "SKILL.md");
    if (exists(path)) return path;
  }
  return exists(BUNDLED_RETURN_SKILL) ? BUNDLED_RETURN_SKILL : null;
}

export function returnSkillSection({
  readFile = readFileSync,
  exists = existsSync,
  dirs = SKILL_DIRS,
  returnPath,
  argv = [],
  env = process.env,
  now = Date.now,
  home = homedir,
  returnDetailPath,
} = {}) {
  const path = returnPath ?? returnSkillPath({ dirs, exists });
  if (!path) return "";
  let body = "";
  try {
    body = skillMarkdownBody(readFile(path, "utf8"));
  } catch {
    return "";
  }
  const detail = returnDetailPath ?? defaultReturnDetailPath({ argv, env, now, home });
  return `${body}\n\nThis run's detail file: ${detail}`;
}

export function dispatchedSkillSection({
  readFile = readFileSync,
  exists = existsSync,
  dirs = SKILL_DIRS,
  dispatchedPath,
} = {}) {
  const path = dispatchedPath ?? dispatchedSkillPath({ dirs, exists });
  if (!path) return "";
  try {
    return skillMarkdownBody(readFile(path, "utf8"));
  } catch {
    return "";
  }
}

export function promptForAgentStart(event, ctx, role, hooks = {}) {
  return replaceSystemPrompt(event.systemPrompt ?? "", role, {
    ...hooks,
    model: ctx.model,
    serviceTier: ctx.serviceTier,
    argv: hooks.argv ?? process.argv,
  });
}

const SKILLS_LISTING_END = "</available_skills>";

/** The skills listing block inside a composed prompt, or undefined when it has none. */
export function skillsListingOf(prompt) {
  if (typeof prompt !== "string") return undefined;
  const start = prompt.indexOf(SKILLS_SECTION);
  if (start < 0) return undefined;
  const end = prompt.indexOf(SKILLS_LISTING_END, start);
  if (end < 0) return undefined;
  return prompt.slice(start, end + SKILLS_LISTING_END.length);
}

/** Swap the prompt's skills listing for `listing`; unchanged when either side has none. */
export function withSkillsListing(prompt, listing) {
  const current = skillsListingOf(prompt);
  if (current === undefined || typeof listing !== "string" || current === listing) return prompt;
  const start = prompt.indexOf(current);
  return prompt.slice(0, start) + listing + prompt.slice(start + current.length);
}

export function extractHarnessExtras(existing) {
  const extras = [];
  const take = (pattern) => {
    const match = existing.match(pattern);
    if (match) extras.push(match[0].trim());
  };
  take(/<project_context>[\s\S]*?<\/project_context>/);
  take(/<memory>[\s\S]*?<\/memory>/);
  take(/<memory_metadata>[\s\S]*?<\/memory_metadata>/);
  // Stock pi appends its own <available_skills> listing even to a custom prompt,
  // after the one launch.mjs already emitted, with <project_context> in between.
  // Match each listing as a bounded block so the regex cannot swallow what sits
  // between two of them, and keep only the last one: the runtime's, which sees
  // every --skill directory and is the more complete list.
  const listings = [...existing.matchAll(new RegExp(
    `${SKILLS_SECTION}[\\s\\S]*?(?:</available_skills>|(?=\\n\\n<project_context>|\\nCurrent working directory:|$))`,
    "g",
  ))];
  if (listings.length > 0) extras.push(listings[listings.length - 1][0].trim());
  // 0.86.0 은 작업 디렉터리를 `Current working directory: …` 줄이 아니라
  // `<cwd>…</cwd>` 섹션으로 렌더한다. 우리 핸들러는 엔진 프롬프트를 통째로
  // 대체하므로(forceSystemPrompt) 추출한 것만 살아남는데, 이 패턴이 빗나가면
  // 작업 디렉터리가 조용히 사라진다 (2026-09-21 0.86.1 실측: 0.85.1 은 1개
  // 보존, 0.86.1 은 0개). 옛 형태로 정규화해 넣어 두 버전에서 같은 텍스트가
  // 되게 한다 — 프리픽스가 버전 간에 흔들리지 않아야 캐시에도 낫다.
  const cwdSection = existing.match(/<cwd>\s*\n?([^\n]*?)\s*\n?<\/cwd>/);
  if (cwdSection) extras.push(`Current working directory: ${cwdSection[1].trim()}`);
  else take(/Current working directory: [^\n]+/);
  return extras;
}

export function filterBrowserSkills(prompt, env = process.env, role) {
  if (!prompt.includes("<available_skills>")) return prompt;
  const browser = browserSkillSelector(env);
  const selected = name => browser(name) && roleAllowsSkill(role, name);
  return prompt.replace(/<available_skills>[\s\S]*?<\/available_skills>/g, list =>
    list.replace(/<skill>\s*<name>([^<]+)<\/name>[\s\S]*?<\/skill>/g,
      (entry, name) => selected(name.trim()) ? entry : "")
      .replace(/^\["([^"]+)",.*$/gm, (row, name) => selected(name) ? row : ""));
}

export function replaceSystemPrompt(existing, role, hooks = {}) {
  const load = hooks.loadRolePrompt ?? ((nextRole) => loadRolePrompt(nextRole, { ...hooks, markCoda: true }));
  // Tool usage lives in each tool's schema description; the prompt carries only role and identity.
  const parts = [load(role).trim(), assignedRoleSection(role), modelIdentityLine(hooks.model)];
  // The companion's listing is always Rubato's own, with its own skills added: the engine's
  // listing only knows the shared folders.
  const companion = role === COMPANION_ROLE;
  // An existing personal record repository can carry instructions for coding agents,
  // not its resident companion. Keep those files intact without making them its role.
  const recordsOnly = companion && (hooks.env ?? process.env).RUBATO_COMPANION_RECORDS_ONLY === "1";
  const extras = extractHarnessExtras(existing ?? "").filter((part) =>
    !(companion && part.startsWith(SKILLS_SECTION)) && !(recordsOnly && part.startsWith("<project_context>")));
  const listingIndex = extras.findIndex((part) => part.startsWith(SKILLS_SECTION));
  const takeListing = hooks.pinSkills ?? ((read) => read());
  if (listingIndex >= 0) extras[listingIndex] = takeListing(() => extras[listingIndex]);
  parts.push(...extras);
  // Senpi only appends its own skill listing when it builds the prompt itself,
  // and launch.mjs hands it a finished one so the stock prompt never stands up.
  // Without this the session cannot see which skills exist. Skip it when the
  // incoming prompt already carried a listing, so the two never stack.
  if (listingIndex < 0) {
    const listSkills = hooks.skillsSection ?? skillsSection;
    const env = hooks.env ?? process.env;
    if (companion) {
      const personal = JSON.parse(env.RUBATO_COMPANION_SKILL_DIRS || '[]')
        .map(dir => ({ dir, source: 'personal-companion' }));
      const product = usesProductTexts(env) ? COMPANION_PRODUCT_SKILL_DIRS : [];
      const allowComputerUse = computerUseSupportedOnPlatform(hooks.platform ?? process.platform);
      const filter = (skill, source) => COMPANION_OWN_SKILL_SOURCES.has(source)
        || (!COMPANION_EXCLUDED_SHARED_SKILLS.has(skill.name) && (skill.name !== "cua-computer-use" || allowComputerUse));
      // The ordinary catalog stays pinned for cache stability. Only this entry
      // has a shorter lifetime than the session (including resumed ACP turns).
      const listing = takeListing(() => listSkills([...personal, ...(hooks.skillDirs ?? SKILL_DIRS), ...COMPANION_SKILL_DIRS, ...product], { filter, env }));
      parts.push(listing.includes('"companion-first-week"') && !settlementRow(env)
        ? listing.replace(/^\["companion-first-week",.*\n/gm, "") : listing);
    } else {
      parts.push(takeListing(() => listSkills(hooks.skillDirs, { env, filter: skill => roleAllowsSkill(role, skill.name) })));
    }
  }
  // Print/json sessions start from a brief. Inline the dispatched and return
  // contracts so the worker has them even when the brief forgot the skills.
  const nonInteractive = isNonInteractiveCli(hooks.argv ?? []);
  if (hooks.includeDispatched ?? nonInteractive) {
    parts.push((hooks.dispatchedSkillSection ?? dispatchedSkillSection)(hooks));
  }
  if (hooks.includeReturn ?? nonInteractive) {
    parts.push((hooks.returnSkillSection ?? returnSkillSection)(hooks));
  }
  const prompt = filterBrowserSkills(parts.filter((part) => part.length > 0).join("\n\n"), hooks.env, role);
  // The coda ends the prompt. A caller that appends more after this (the role-prompt
  // extension) asks for it still marked and moves it last itself.
  return hooks.renderCoda === false ? prompt : codaLast(prompt);
}
