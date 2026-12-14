import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

// The wrapper process used to `await import` senpi's skills.js just to list
// names for `--system-prompt`. That pulled the engine graph into the parent
// (~500ms) before senpi even spawned. Senpi still loads the same directories
// via `--skill` for the TUI; this file only needs name/description/location.

export function egoSelected(env = process.env) {
  const config = env.RUBATO_BROWSER_AGENT_CONFIG ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "browser-agent.json");
  try { return JSON.parse(readFileSync(config, "utf8")).backend === "ego"; }
  catch { return false; }
}

export const SKILL_DIRS = Object.freeze([
  { dir: join(homedir(), ".agents", "skills"), source: "agents" },
  { dir: join(homedir(), ".rubato-pi", "agent", "skills"), source: "pi" },
]);

function unescapeQuoted(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function parseSkillFrontmatter(raw) {
  const text = String(raw).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n") && text !== "---") return {};
  const end = text.indexOf("\n---", 4);
  if (end < 0) return {};
  const fields = {};
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^(name|description|disable-model-invocation):\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = unescapeQuoted(match[2].trim());
    fields[match[1]] = match[1] === "disable-model-invocation" ? value === "true" : value;
  }
  return fields;
}

// Bundle skills reach ~/.agents/skills as symlinks (install-skills.sh), so a link is followed like
// the folder or file it points to; `seen` keeps a link back up the tree from looping.
function walkSkillFiles(dir, files = [], seen = new Set()) {
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    return files;
  }
  if (seen.has(real)) return files;
  seen.add(real);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    if (entry.name.toLowerCase() === "ego-browser" && !egoSelected()) continue;
    const fullPath = join(dir, entry.name);
    let kind = entry;
    if (entry.isSymbolicLink()) {
      try {
        kind = statSync(fullPath);
      } catch {
        continue;
      }
    }
    if (kind.isDirectory()) {
      walkSkillFiles(fullPath, files, seen);
      continue;
    }
    if (kind.isFile() && entry.name === "SKILL.md") files.push(fullPath);
  }
  return files;
}

export function loadSkillFromPath(filePath, source = "agents") {
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
  const fields = parseSkillFrontmatter(raw);
  const description = typeof fields.description === "string" ? fields.description.trim() : "";
  if (!description) return undefined;
  const name = typeof fields.name === "string" && fields.name.trim() ? fields.name.trim() : basename(dirname(filePath));
  return {
    name,
    description,
    filePath,
    source,
    disableModelInvocation: fields["disable-model-invocation"] === true,
  };
}

export function loadSkillEntries(dirs = SKILL_DIRS, { load, filter } = {}) {
  const keep = (skill, source) => !filter || filter(skill, source);
  if (load) {
    const byName = new Map();
    for (const { dir, source } of dirs) {
      let result;
      try {
        result = load({ dir, source });
      } catch {
        continue;
      }
      for (const skill of result?.skills ?? []) {
        if (keep(skill, source) && !byName.has(skill.name)) byName.set(skill.name, skill);
      }
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  const byName = new Map();
  for (const { dir, source } of dirs) {
    if (!existsSync(dir)) continue;
    for (const filePath of walkSkillFiles(dir)) {
      const skill = loadSkillFromPath(filePath, source);
      if (skill && keep(skill, source) && !byName.has(skill.name)) byName.set(skill.name, skill);
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function formatSkillsForPrompt(skills) {
  const visible = skills.filter((skill) => !skill.disableModelInvocation);
  if (visible.length === 0) return "";
  const roots = new Map();
  for (const skill of visible) {
    const root = dirname(dirname(skill.filePath));
    if (skill.filePath === join(root, skill.name, "SKILL.md")) {
      roots.set(root, (roots.get(root) ?? 0) + 1);
    }
  }
  const [commonRoot, count] = [...roots.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  const defaultRoot = count >= 2 ? commonRoot : undefined;
  const lines = [
    "The following skills provide specialized instructions for specific tasks.",
    "Use the read tool to load a skill's file whenever its description even loosely matches the task - loading an irrelevant skill costs little; missing a relevant one degrades the work.",
    "When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md / dirname of the path) and use that absolute path in tool commands.",
    "",
    "<available_skills>",
    "Each JSON array is [name, description, full path].",
  ];
  if (defaultRoot) {
    lines.push(`An omitted path means ${JSON.stringify(join(defaultRoot, "<name>", "SKILL.md"))}; substitute the skill name.`);
  }
  for (const skill of visible) {
    const entry = [skill.name, skill.description];
    if (!defaultRoot || skill.filePath !== join(defaultRoot, skill.name, "SKILL.md")) {
      entry.push(skill.filePath);
    }
    lines.push(JSON.stringify(entry).replaceAll("<", "\\u003c"));
  }
  lines.push("</available_skills>");
  return lines.join("\n");
}

export function skillsSection(dirs = SKILL_DIRS, hooks = {}) {
  const skills = loadSkillEntries(dirs, hooks);
  if (skills.length === 0) return "";
  const format = hooks.format ?? formatSkillsForPrompt;
  return format(skills).trim();
}
