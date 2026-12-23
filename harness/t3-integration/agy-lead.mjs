// 공식 agy 를 깐 사용자에게 Rubato 리드를 agy 에이전트로 건넨다. 두 가지를 한다.
//
//   에이전트 — ~/.gemini/config/agents/rubato-lead.md. 리드 시스템 프롬프트 정본
//              (harness/prompts 조각)에서 매번 만든다. 손으로 따로 들고 있는 사본은
//              정본과 갈라지기 때문이다. rubato-tools MCP 가 리드 도구 전부를 내주므로
//              정본 문단은 하나도 빼지 않고, agy 안에서 일한다는 문단 하나만 넣는다.
//   인스턴스 — T3 의 "Antigravity". local-agy-edits.mjs 가 rubato-lead 에이전트로 공식 agy 를 띄운다.
//
// 사람 것은 건드리지 않는다. 표식 줄이 없는 에이전트 파일은 사용자가 쓴 것이라 그대로
// 두고, 같은 id 의 인스턴스가 이미 있으면 그대로 둔다. 인스턴스는 한 번만 넣는다 —
// 사용자가 지운 것을 업데이트마다 되살리지 않는다.
import { accessSync, constants as fsConstants } from 'node:fs';
import { access, constants, lstat, mkdir, readdir, readFile, readlink, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadSkillEntries } from '../rubato-pi/src/skills-section.mjs';
import { BROWSER_SKILL_NAMES, browserSkillSelector } from '../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs';
import { fileURLToPath } from 'node:url';
import { agentHeader, GENERATED_MARK } from './overlay/apps/server/src/provider/agyPrompt.mjs';
import { isSupportedPiNodeVersion, readNodeBinaryVersion } from './agy-mcp-client.mjs';
import { resolveManagedAgyBinary } from '../../packages/model-core/src/agy-accounts.mjs';
export { GENERATED_MARK };

export const LEAD_AGENT = 'rubato-lead';
export const TEAMMATE_AGENT = 'rubato-teammate';
export const WORKER_AGENT = 'rubato-agent';
export const LEAD_INSTANCE_ID = 'agy-rubato-lead';
export const MCP_SERVER_NAME = 'rubato-tools';
const PROMPTS = fileURLToPath(new URL('../prompts/', import.meta.url));
const SKILLS = fileURLToPath(new URL('../skills/', import.meta.url));
const MCP_SERVER = fileURLToPath(new URL('./agy-mcp-server.mjs', import.meta.url));

/** Rubato skills linked into official `agy`, including the ones the lead prompt names. */
export const AGY_SKILLS = Object.freeze([
  'agent-taskforce',
  'aside',
  'browser-cli',
  'clarity',
  'harness-engineering',
  'deep-dive',
  'dispatched',
  'dispatching',
  'find-skills',
  'frontend-ux-router',
  'humanize-korean',
  'insane-search',
  'keep-simple',
  'laws',
  'cua-computer-use',
  'memory-discipline',
  'metaframe',
  'model-guide',
  'outpost',
  'product-framing',
  'product-reframing',
  'return',
  'rubato-onboarding',
  'supabase-postgres-best-practices',
  'vercel-react-best-practices',
  'visual-delivery',
  'work-intent',
  'wrapping-sessions',
  'write-korean',
]);

const FRONTMATTER = agentHeader(LEAD_AGENT, '루바토 리드 — 방향을 같이 잡고, 맡긴 작업을 확인까지 마무리하는 메인 에이전트', false, { nativeRead: true });
const TEAMMATE_FRONTMATTER = agentHeader(TEAMMATE_AGENT, '루바토 팀원 — 태스크포스 오너·검증 담당으로 공유 작업판과 팀 메시지로 협업하는 에이전트', false, { nativeRead: true });
const WORKER_FRONTMATTER = agentHeader(WORKER_AGENT, '루바토 워커 — 리드가 위임한 단일 작업을 끝까지 수행하고 결과만 돌려주는 서브에이전트', false, { nativeRead: true });

// agy 안에서 일한다는 것. 리드 프롬프트 정본에서 유일하게 갈라지는 문단이다.
// T3 는 agy 대화에만 자기 MCP(t3-code)를 붙인다(Rubato 엔진 대화는 받지 않는다). 그 도구는
// 바로 보이고 Rubato 도구는 검색 뒤에 있어서, 이름으로 길을 안 짚어 주면 제미나이가
// 미리보기 브라우저·T3 위임·손으로 짠 접근성 스크립트로 간다(2026-11-29 실측).
const AGY_ENVIRONMENT = [
  '# Here',
  'I run inside the official agy CLI. Use the native `read_file` tool directly to read files and media — it natively reads images, PDFs, audio files, and videos (both frames and audio tracks) without external tools. Rubato\'s core workspace tools (`media_plan`, `apply_patch`, `bash`, `memory_search`, `Agent`, `team_create`, `tool_search`, etc.) are already loaded from the `rubato-tools` MCP server; deferred Rubato tools are discovered with `tool_search` and called via `call_mcp_tool` (`ServerName: "rubato-tools"`, `ToolName`, `Arguments`), not treated as missing when absent from the top-level tool list. The app may also attach its own `t3-code` tools. When a Rubato tool or skill covers the work, I use the Rubato one: `memory_search` for project and user memory, `session_search` / `session_list` / `session_read` / `session_send` / `session_create` / `session_wait` for finding, reading, or messaging other Rubato or Antigravity conversations (rather than `t3-code` thread tools), `browser_agent` for browser tasks, `Agent` or a team for delegation, and `computer_use` (backed by Cua Driver; see the `cua-computer-use` skill for edge cases) for native desktop app screens (macOS and Windows) rather than blind AppleScript or UI-input shell scripts. For UI mockups and visual deliverables, render an image (e.g. local HTML-to-PNG or `image_create`) and embed it inline as `![](path)`, or draw directly with ```` ```svg ```` / ```` ```mermaid ```` blocks. I edit only within what the user handed me and respect both AGY\'s approval prompts and Rubato\'s tool policy.',
  'Keep replies short and plain: answer the question directly, describe behavior in everyday words instead of internal symbol names (functions, variables, config keys) unless the user asks or needs to edit them, and stop once the point is clear instead of explaining every detail up front.',
].join('\n\n');

const AGY_TEAMMATE_ENVIRONMENT = [
  '# Here',
  'I run inside the official agy CLI as a Rubato taskforce teammate (NOT the lead). Use the native `read_file` tool directly to read files and media — it natively reads images, PDFs, audio files, and videos (both frames and audio tracks) without external tools. Rubato\'s workspace and team tools (`media_plan`, `apply_patch`, `bash`, `eval`, `memory_search`, `team_send`, `team_task_create`, `team_task_list`, `team_task_get`, `team_task_update`, `tool_search`, etc.) are loaded from the `rubato-tools` MCP server; deferred Rubato tools are discovered with `tool_search` and called via `call_mcp_tool` (`ServerName: "rubato-tools"`, `ToolName`, `Arguments`). Use `team_task_*` for the shared board and `team_send` to coordinate with peers or report to the lead. I stay inside my assigned brief, write ownership, and done criteria.',
].join('\n\n');

const AGY_WORKER_ENVIRONMENT = [
  '# Here',
  'I run inside the official agy CLI as a delegated Rubato worker (NOT the lead). Use the native `read_file` tool directly to read files and media — it natively reads images, PDFs, audio files, and videos (both frames and audio tracks) without external tools. Rubato\'s workspace tools (`media_plan`, `apply_patch`, `bash`, `eval`, `memory_search`, `tool_search`, etc.) are loaded from the `rubato-tools` MCP server; deferred Rubato tools are discovered with `tool_search` and called via `call_mcp_tool` (`ServerName: "rubato-tools"`, `ToolName`, `Arguments`). I execute only the delegated brief and return a concise, verified result.',
].join('\n\n');

// agy 커스텀 에이전트는 excludeDefaultComponents: true 로 기본 프롬프트 조각을 끄기 때문에
// agy 가 원래 넣어 주던 Available skills 목록도 같이 빠진다. 링크해 둔 루바토 스킬의 이름·경로·
// 발동 설명을 직접 실어 Pi 리드와 같은 수준으로 스킬을 발견하게 한다.
function parseSkillDescription(content) {
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatter) return '';
  const lines = frontmatter[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^description:\s*(.*)$/);
    if (!match) continue;
    const rest = match[1].trim();
    if (rest === '>' || rest === '|' || rest === '>-' || rest === '|-' || rest === '') {
      const buf = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        buf.push(lines[++i].trim());
      }
      return buf.join(' ').trim();
    }
    if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) {
      return rest.slice(1, -1).replace(/\\"/g, '"').trim();
    }
    return rest;
  }
  return '';
}

// 사용자 스킬 폴더(~/.agents/skills)는 Pi 리드가 읽는 자리다. agy 리드도 같은 판을 읽게
// 루바토가 고른 스킬은 사용자 사본이 있으면 그걸 쓰고, 나머지 사용자 스킬도 함께 싣는다.
function userSkillsDir(home) {
  return path.join(home, '.agents', 'skills');
}

/**
 * `[name, dir]` for every skill the agy lead gets: Rubato's picks (the user's copy when one
 * exists), then the user's other skills in `~/.agents/skills`.
 */
export async function leadSkillSources(home, { skillsDir = SKILLS, skills = AGY_SKILLS } = {}) {
  // macOS·Windows 는 대소문자를 안 가려서 metaFrame 과 metaframe 이 한 자리다.
  const user = new Map();
  const selected = browserSkillSelector(home ? { ...process.env, HOME: home } : process.env);
  if (home) {
    const dir = userSkillsDir(home);
    let entries = [];
    try { entries = await readdir(dir); } catch { /* 사용자 스킬 없음 */ }
    for (const name of entries.sort()) {
      if (name.startsWith('.')) continue;
      if (!selected(name)) continue;
      try {
        await access(path.join(dir, name, 'SKILL.md'), constants.R_OK);
        user.set(name.toLowerCase(), path.join(dir, name));
      } catch { /* 스킬 아님 */ }
    }
  }
  const sources = skills.filter(selected).map((name) => {
    const own = user.get(name.toLowerCase());
    user.delete(name.toLowerCase());
    return [name, own ?? path.resolve(skillsDir, name)];
  });
  for (const dir of user.values()) sources.push([path.basename(dir), dir]);
  return sources;
}

export async function renderLeadSkills(skillsDir = SKILLS, skills = AGY_SKILLS, { home } = {}) {
  const entries = [];
  const sources = await leadSkillSources(home, { skillsDir, skills });
  for (const [name, dir] of sources) {
    let content;
    try {
      content = await readFile(path.join(dir, 'SKILL.md'), 'utf8');
    } catch {
      continue;
    }
    const description = parseSkillDescription(content);
    const skillPath = `~/.gemini/config/skills/${name}/SKILL.md`;
    entries.push(description ? `- ${name} (\`${skillPath}\`): ${description}` : `- ${name} (\`${skillPath}\`)`);
  }
  // Pi-only imports stay in Rubato's own directory. Advertise their real
  // paths without feeding them into installLeadSkills or writing to Gemini.
  if (home) {
    const dir = path.join(home, '.rubato-pi', 'agent', 'skills');
    const taken = new Set(sources.map(([name]) => name.toLowerCase()));
    for (const skill of loadSkillEntries([{ dir, source: 'pi' }], { env: { HOME: home } })) {
      if (skill.disableModelInvocation || taken.has(skill.name.toLowerCase())) continue;
      const marker = path.join(path.dirname(skill.filePath), '.rubato-import');
      if (!await lstat(marker).then(stat => stat.isFile(), () => false)) continue;
      entries.push(`- ${skill.name} (\`${skill.filePath}\`): ${skill.description}`);
    }
  }
  if (entries.length === 0) return '';
  return [
    '# Skills',
    'The following skills provide specialized instructions for specific tasks. When a task matches a skill\'s description, read its `SKILL.md` with `read` before proceeding (skip only if delegating that task to a subagent that will read it itself). Relative paths inside a skill file resolve from that skill\'s directory.',
    entries.join('\n'),
  ].join('\n\n');
}

// 정본 build.sh 의 순서 그대로, 역할 조각을 공통 계약보다 먼저 두고 브리프 교환 뒤에 agy 문단과
// 스킬 목록을 끼운다. 말투가 마지막인 이유도 build.sh 와 같다.
export const LEAD_PIECES = Object.freeze(['preamble.pi.md', 'core-lead.pi.md', 'base.pi.md',
  'brief-exchange.pi.md', 'delivery.pi.md', 'calm.pi.md', 'voice.md']);
export const TEAMMATE_PIECES = Object.freeze(['preamble.pi.md', 'core-teammate.pi.md', 'base.pi.md',
  'brief-exchange.pi.md', 'calm.pi.md', 'voice.md']);
export const WORKER_PIECES = Object.freeze(['preamble.pi.md', 'core-agent.pi.md', 'base.pi.md',
  'brief-exchange.pi.md', 'calm.pi.md', 'voice.md']);

export function formatUserAgentsBlock(text) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) return '';
  return `<user_instructions source="~/.rubato/AGENTS.md">\n${trimmed}\n</user_instructions>`;
}

async function readOptionalTrimmed(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return raw.trim();
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    throw error;
  }
}

export async function renderLeadAgent(promptsDir = PROMPTS, {
  skillsDir = SKILLS,
  leadOverride = null,
  userAgents = '',
  home,
} = {}) {
  const skillsSection = await renderLeadSkills(skillsDir, AGY_SKILLS, { home });
  const customLead = typeof leadOverride === 'string' ? leadOverride.trim() : '';
  const pieces = customLead
    ? [
        customLead,
        AGY_ENVIRONMENT,
        ...(skillsSection ? [skillsSection] : []),
      ]
    : [
        ...LEAD_PIECES.slice(0, 4),
        AGY_ENVIRONMENT,
        ...(skillsSection ? [skillsSection] : []),
        ...LEAD_PIECES.slice(4),
      ];
  const sections = [];
  for (const piece of pieces) {
    const text = LEAD_PIECES.includes(piece) ? await readFile(path.join(promptsDir, piece), 'utf8') : piece;
    sections.push(text.trim());
  }
  const agentsBlock = formatUserAgentsBlock(userAgents);
  if (agentsBlock) sections.push(agentsBlock);
  return `${FRONTMATTER}\n\n${GENERATED_MARK}\n\n${sections.join('\n\n')}\n`;
}

async function renderRoleAgent(promptsDir, {
  frontmatter,
  pieceList,
  environmentSection,
  skillsDir = SKILLS,
  userAgents = '',
  home,
}) {
  const skillsSection = await renderLeadSkills(skillsDir, AGY_SKILLS, { home });
  const pieces = [
    ...pieceList.slice(0, 4),
    environmentSection,
    ...(skillsSection ? [skillsSection] : []),
    ...pieceList.slice(4),
  ];
  const sections = [];
  for (const piece of pieces) {
    const text = pieceList.includes(piece) ? await readFile(path.join(promptsDir, piece), 'utf8') : piece;
    sections.push(text.trim());
  }
  const agentsBlock = formatUserAgentsBlock(userAgents);
  if (agentsBlock) sections.push(agentsBlock);
  return `${frontmatter}\n\n${GENERATED_MARK}\n\n${sections.join('\n\n')}\n`;
}

export async function renderTeammateAgent(promptsDir = PROMPTS, {
  skillsDir = SKILLS,
  userAgents = '',
  home,
} = {}) {
  return renderRoleAgent(promptsDir, {
    frontmatter: TEAMMATE_FRONTMATTER,
    pieceList: TEAMMATE_PIECES,
    environmentSection: AGY_TEAMMATE_ENVIRONMENT,
    skillsDir,
    userAgents,
    home,
  });
}

export async function renderWorkerAgent(promptsDir = PROMPTS, {
  skillsDir = SKILLS,
  userAgents = '',
  home,
} = {}) {
  return renderRoleAgent(promptsDir, {
    frontmatter: WORKER_FRONTMATTER,
    pieceList: WORKER_PIECES,
    environmentSection: AGY_WORKER_ENVIRONMENT,
    skillsDir,
    userAgents,
    home,
  });
}

// PATH 먼저, 그다음 공식 설치기가 두는 ~/.local/bin. launchd 로 도는 업데이트는 PATH 가
// 짧아서 뒤쪽이 없으면 못 찾는다. 인스턴스에는 절대경로가 들어가야 한다.
/**
 * The official agy on PATH (or ~/.local/bin). Windows reads its Path variable whatever its
 * case, splits on ";" and looks for agy.exe — a .cmd shim cannot be spawned without a shell.
 */
export async function findAgy(env, platform = process.platform, { arch = process.arch } = {}) {
  const windows = platform === 'win32';
  const pathValue = windows
    ? Object.entries(env).findLast(([key]) => key.toUpperCase() === 'PATH')?.[1]
    : env.PATH;
  const isAbsolute = windows ? path.win32.isAbsolute : path.posix.isAbsolute;
  const directories = (pathValue ?? '').split(windows ? ';' : ':').filter((entry) => isAbsolute(entry));
  const home = agyHome(env, platform);
  if (windows) {
    const localAppData = Object.entries(env).findLast(([key]) => key.toUpperCase() === 'LOCALAPPDATA')?.[1];
    if (localAppData && isAbsolute(localAppData)) {
      directories.push(path.join(localAppData, 'agy', 'bin'));
    } else if (home) {
      directories.push(path.join(home, 'AppData', 'Local', 'agy', 'bin'));
    }
  }
  if (home) directories.push(path.join(home, '.local', 'bin'));
  for (const directory of directories) {
    const candidate = path.join(directory, windows ? 'agy.exe' : 'agy');
    try {
      await access(candidate, windows ? constants.F_OK : constants.X_OK);
      return candidate;
    } catch { /* 다음 자리 */ }
  }
  const t3Home = env.RUBATO_GUI_T3_HOME || (home ? path.join(home, '.rubato', 't3-home') : '');
  return resolveManagedAgyBinary({ t3Home, platform, arch });
}

/** The home agy keeps its login and agents under: HOME, or USERPROFILE on Windows. */
export function agyHome(env, platform = process.platform) {
  return env.HOME || (platform === 'win32' ? env.USERPROFILE : undefined) || undefined;
}

async function installGeneratedAgentFile(file, render, installedOnly = false) {
  if (installedOnly) {
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile() || info.nlink !== 1) return 'skipped';
  }
  let current = null;
  try { current = await readFile(file, 'utf8'); } catch {
    if (installedOnly) return 'skipped';
  }
  if (current !== null && !current.includes(GENERATED_MARK)) return 'kept';
  const next = await render();
  if (current === next) return 'unchanged';
  if (!installedOnly) await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, next);
  return 'written';
}

export async function installTeammateAgent(home, promptsDir = PROMPTS, {
  env = process.env,
  rubatoHome,
  skillsDir = SKILLS,
} = {}) {
  const file = path.join(home, '.gemini', 'config', 'agents', `${TEAMMATE_AGENT}.md`);
  const userRoot = rubatoHome || (env?.RUBATO_HOME?.trim() ? env.RUBATO_HOME.trim() : path.join(home, '.rubato'));
  const agentsFile = env?.RUBATO_USER_AGENTS_FILE?.trim() || path.join(userRoot, 'AGENTS.md');
  const userAgents = await readOptionalTrimmed(agentsFile);
  return installGeneratedAgentFile(file, () => renderTeammateAgent(promptsDir, { skillsDir, userAgents, home }));
}

export async function installWorkerAgent(home, promptsDir = PROMPTS, {
  env = process.env,
  rubatoHome,
  skillsDir = SKILLS,
} = {}) {
  const file = path.join(home, '.gemini', 'config', 'agents', `${WORKER_AGENT}.md`);
  const userRoot = rubatoHome || (env?.RUBATO_HOME?.trim() ? env.RUBATO_HOME.trim() : path.join(home, '.rubato'));
  const agentsFile = env?.RUBATO_USER_AGENTS_FILE?.trim() || path.join(userRoot, 'AGENTS.md');
  const userAgents = await readOptionalTrimmed(agentsFile);
  return installGeneratedAgentFile(file, () => renderWorkerAgent(promptsDir, { skillsDir, userAgents, home }));
}

export async function installLeadAgent(home, promptsDir = PROMPTS, {
  env = process.env,
  rubatoHome,
  skillsDir = SKILLS,
  installedOnly = false,
} = {}) {
  // A prompt save or import refreshes existing Rubato snapshots only. Never
  // provision Gemini here or follow a linked agent directory into a source.
  let agentsDir = home;
  for (const part of ['.gemini', 'config', 'agents']) {
    agentsDir = path.join(agentsDir, part);
    if (installedOnly && !await lstat(agentsDir).then(info => info.isDirectory(), () => false)) return 'skipped';
  }
  const file = path.join(agentsDir, `${LEAD_AGENT}.md`);
  const userRoot = rubatoHome || (env?.RUBATO_HOME?.trim() ? env.RUBATO_HOME.trim() : path.join(home, '.rubato'));
  const leadFile = env?.RUBATO_LEAD_PROMPT_FILE?.trim() || path.join(userRoot, 'lead-system-prompt.md');
  const agentsFile = env?.RUBATO_USER_AGENTS_FILE?.trim() || path.join(userRoot, 'AGENTS.md');
  const [leadOverride, userAgents] = await Promise.all([
    readOptionalTrimmed(leadFile),
    readOptionalTrimmed(agentsFile),
  ]);
  const leadResult = await installGeneratedAgentFile(file, () => renderLeadAgent(promptsDir, {
    skillsDir,
    leadOverride: leadOverride || null,
    userAgents,
    home,
  }), installedOnly);
  if (installedOnly && (leadResult === 'skipped' || leadResult === 'kept')) return leadResult;
  // Also install the non-lead teammate and worker agents whenever their prompt pieces exist.
  for (const [agentName, pieceFile, renderFn] of [
    [TEAMMATE_AGENT, 'core-teammate.pi.md', renderTeammateAgent],
    [WORKER_AGENT, 'core-agent.pi.md', renderWorkerAgent],
  ]) {
    try {
      await access(path.join(promptsDir, pieceFile), constants.R_OK);
    } catch {
      continue;
    }
    await installGeneratedAgentFile(
      path.join(home, '.gemini', 'config', 'agents', `${agentName}.md`),
      () => renderFn(promptsDir, { skillsDir, userAgents, home }),
      installedOnly,
    );
  }
  return leadResult;
}

function isRubatoSkillLink(target, skillName) {
  const normalized = target.replaceAll('\\', '/').replace(/\/+$/, '');
  return normalized.endsWith(`/harness/skills/${skillName}`) || normalized.endsWith(`harness/skills/${skillName}`);
}

/**
 * Symlinks the agy lead's skills (`leadSkillSources`) into `~/.gemini/config/skills/<name>`.
 * Repoints links into Rubato or `~/.agents/skills`; leaves user-owned directories and other symlinks (`kept`).
 */
export async function installLeadSkills(
  home,
  { skillsDir = SKILLS, skills = AGY_SKILLS, platform = process.platform } = {},
) {
  const destRoot = path.join(home, '.gemini', 'config', 'skills');
  await mkdir(destRoot, { recursive: true });
  const linkType = platform === 'win32' ? 'junction' : 'dir';
  const results = { linked: [], updated: [], unchanged: [], kept: [], missing: [], removed: [] };

  const userRoot = userSkillsDir(home) + path.sep;
  for (const [name, source] of await leadSkillSources(home, { skillsDir, skills })) {
    try {
      await access(path.join(source, 'SKILL.md'), constants.R_OK);
    } catch {
      results.missing.push(name);
      continue;
    }
    const linkPath = path.join(destRoot, name);
    let existing = null;
    try { existing = await lstat(linkPath); } catch { /* absent */ }
    if (existing === null) {
      await symlink(source, linkPath, linkType);
      results.linked.push(name);
      continue;
    }
    if (!existing.isSymbolicLink()) {
      results.kept.push(name);
      continue;
    }
    const currentRaw = await readlink(linkPath);
    const currentResolved = path.resolve(destRoot, currentRaw);
    if (currentResolved === source) {
      results.unchanged.push(name);
      continue;
    }
    if (!isRubatoSkillLink(currentResolved, name) && !currentResolved.startsWith(userRoot)) {
      results.kept.push(name);
      continue;
    }
    await unlink(linkPath);
    await symlink(source, linkPath, linkType);
    results.updated.push(name);
  }

  const selected = browserSkillSelector(home ? { ...process.env, HOME: home } : process.env);
  for (const name of BROWSER_SKILL_NAMES) {
    if (selected(name)) continue;
    const linkPath = path.join(destRoot, name);
    let existing = null;
    try { existing = await lstat(linkPath); } catch { /* absent */ }
    if (!existing || !existing.isSymbolicLink()) continue;
    const currentRaw = await readlink(linkPath);
    const currentResolved = path.resolve(destRoot, currentRaw);
    if (!isRubatoSkillLink(currentResolved, name) && !currentResolved.startsWith(userRoot)) continue;
    await unlink(linkPath);
    results.removed.push(name);
  }
  return results;
}

/**
 * Registers or updates the `rubato-tools` stdio MCP server in `~/.gemini/config/mcp_config.json`.
 * Servers live here, not in ACP session/open, so a new and a resumed session carry the same tools.
 * Preserves all other user MCP servers and keeps `disabled: true` if the user disabled one.
 */
export function resolvePlainNodeExecutable(
  pathValue = process.env.PATH ?? process.env.Path,
  platform = process.platform,
  { readVersion = readNodeBinaryVersion } = {},
) {
  if (!pathValue) return undefined;
  const binary = platform === 'win32' ? 'node.exe' : 'node';
  const delimiter = platform === 'win32' ? ';' : ':';
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    try {
      accessSync(candidate, platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
      if (isSupportedPiNodeVersion(readVersion(candidate))) return candidate;
    } catch { /* try next PATH entry */ }
  }
  return undefined;
}

export async function installLeadMcp(
  home,
  { serverPath = MCP_SERVER, nodePath } = {},
) {
  const resolvedNodePath = nodePath
    ?? (process.versions.electron ? resolvePlainNodeExecutable() : undefined)
    ?? process.execPath;
  const configPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  let config = {};
  let currentRaw = null;
  try {
    currentRaw = await readFile(configPath, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (currentRaw !== null && currentRaw.trim().length > 0) {
    try {
      const parsed = JSON.parse(currentRaw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'invalid';
      config = parsed;
    } catch {
      return 'invalid';
    }
  }
  const servers = config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers)
    ? { ...config.mcpServers }
    : {};
  // Migration cleanup: remove deprecated `agy_fast` entries from previously installed configs.
  delete servers.agy_fast;
  const previous = servers[MCP_SERVER_NAME];
  const disabled = Boolean(previous && typeof previous === 'object' && previous.disabled === true);
  const baseName = path.basename(resolvedNodePath).toLowerCase();
  const isElectronBinary = baseName !== 'node' && baseName !== 'node.exe';
  const previousEnv = previous && typeof previous === 'object' && previous.env && typeof previous.env === 'object' && !Array.isArray(previous.env)
    ? { ...previous.env }
    : undefined;
  let env;
  if (isElectronBinary) {
    env = { ...(previousEnv ?? {}), ELECTRON_RUN_AS_NODE: '1' };
  } else if (previousEnv) {
    const cleaned = { ...previousEnv };
    delete cleaned.ELECTRON_RUN_AS_NODE;
    env = Object.keys(cleaned).length > 0 ? cleaned : undefined;
  }
  const baseEntry = previous && typeof previous === 'object' ? { ...previous } : {};
  delete baseEntry.env;
  servers[MCP_SERVER_NAME] = {
    ...baseEntry,
    command: resolvedNodePath,
    args: [path.resolve(serverPath)],
    ...(env ? { env } : {}),
    disabled,
  };
  const nextRaw = `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`;
  if (currentRaw === nextRaw) return 'unchanged';
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, nextRaw);
  return 'written';
}

export function leadInstance(agyPath) {
  return {
    driver: 'antigravity',
    displayName: 'Antigravity',
    environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: LEAD_AGENT, sensitive: false }],
    enabled: true,
    config: { authMethod: 'oauth-personal', binaryPath: agyPath },
  };
}

/** Adds the lead instance unless that id exists. Returns whether it added one. */
export function seedLeadInstance(instances, agyPath) {
  if (Object.hasOwn(instances, LEAD_INSTANCE_ID)) return false;
  instances[LEAD_INSTANCE_ID] = leadInstance(agyPath);
  return true;
}
