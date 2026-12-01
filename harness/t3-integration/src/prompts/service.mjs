// Settings > Prompts: manages user-level ~/.rubato/AGENTS.md (appended to new
// sessions' system prompts) and ~/.rubato/lead-system-prompt.md (override for
// Rubato's built-in lead system prompt, with reset back to default).
//
//   POST /rubato/prompts/state        { agents, lead }
//   POST /rubato/prompts/save-agents  { text } -> { agents, lead }
//   POST /rubato/prompts/save-lead    { text } -> { agents, lead }
//   POST /rubato/prompts/reset-lead   {}       -> { agents, lead }
//   POST /rubato/prompts/open-agents  {}       -> { path }
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { installLeadAgent, LEAD_PIECES } from '../../agy-lead.mjs';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROMPTS_DIR = path.resolve(here, '..', '..', '..', 'prompts');
export const PROMPT_TEXT_LIMIT = 512 * 1024;
const BUILD_HEADER = /^<!--[^\n]*-->\s*/;

export class PromptsRequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readOptional(filePath) {
  try {
    return { exists: true, text: await readFile(filePath, 'utf8') };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, text: '' };
    throw error;
  }
}

async function writeAtomic(filePath, text) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, filePath);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function removeIfExists(filePath) {
  try {
    await unlink(filePath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

async function fileExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readDefaultLeadPrompt(promptsDir) {
  const built = path.join(promptsDir, '.build', 'lead.pi.md');
  try {
    const raw = await readFile(built, 'utf8');
    const stripped = raw.replace(BUILD_HEADER, '').trim();
    if (stripped.length > 0) return stripped;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const sections = [];
  for (const piece of LEAD_PIECES) {
    const text = await readFile(path.join(promptsDir, piece), 'utf8');
    sections.push(text.trim());
  }
  return sections.join('\n\n');
}

async function defaultRevealFile(filePath) {
  if (process.platform === 'darwin') {
    await exec('open', ['-R', filePath], { timeout: 10_000 });
    return;
  }
  if (process.platform === 'win32') {
    await exec('explorer', [`/select,${filePath}`], { timeout: 10_000 });
    return;
  }
  await exec('xdg-open', [path.dirname(filePath)], { timeout: 10_000 });
}

export function createPromptsService(options = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const promptsDir = options.promptsDir ?? (env.RUBATO_PROMPTS_DIR?.trim() || DEFAULT_PROMPTS_DIR);
  const userRoot = options.rubatoHome ?? (env.RUBATO_HOME?.trim() || path.join(home, '.rubato'));
  const agentsPath = options.agentsPath ?? (env.RUBATO_USER_AGENTS_FILE?.trim() || path.join(userRoot, 'AGENTS.md'));
  const leadPath = options.leadPath ?? (env.RUBATO_LEAD_PROMPT_FILE?.trim() || path.join(userRoot, 'lead-system-prompt.md'));
  const revealFile = options.revealFile ?? defaultRevealFile;
  const syncAgy = options.syncAgy ?? (async () => {
    const leadAgentFile = path.join(home, '.gemini', 'config', 'agents', 'rubato-lead.md');
    if (!(await fileExists(leadAgentFile))) return 'skipped';
    return installLeadAgent(home, promptsDir, {
      env: { ...env, RUBATO_HOME: userRoot, RUBATO_USER_AGENTS_FILE: agentsPath, RUBATO_LEAD_PROMPT_FILE: leadPath },
      rubatoHome: userRoot,
    });
  });

  async function state() {
    const [agents, leadOverride, defaultText] = await Promise.all([
      readOptional(agentsPath),
      readOptional(leadPath),
      readDefaultLeadPrompt(promptsDir),
    ]);
    const isCustom = leadOverride.exists && leadOverride.text.trim().length > 0;
    return {
      agents: {
        path: agentsPath,
        text: agents.text,
        exists: agents.exists && agents.text.trim().length > 0,
      },
      lead: {
        path: leadPath,
        text: isCustom ? leadOverride.text : defaultText,
        defaultText,
        isCustom,
      },
    };
  }

  async function saveAgents(text) {
    if (typeof text !== 'string') {
      throw new PromptsRequestError(400, 'invalid', 'text must be a string.');
    }
    if (text.length > PROMPT_TEXT_LIMIT) {
      throw new PromptsRequestError(400, 'too-large', `AGENTS.md is longer than ${PROMPT_TEXT_LIMIT} characters.`);
    }
    if (text.trim().length === 0) {
      await removeIfExists(agentsPath);
    } else {
      await writeAtomic(agentsPath, text);
    }
    await syncAgy().catch(() => {});
    return state();
  }

  async function saveLead(text) {
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new PromptsRequestError(400, 'empty', 'Lead system prompt cannot be empty. Use reset to return to default.');
    }
    if (text.length > PROMPT_TEXT_LIMIT) {
      throw new PromptsRequestError(400, 'too-large', `Lead system prompt is longer than ${PROMPT_TEXT_LIMIT} characters.`);
    }
    await writeAtomic(leadPath, text);
    await syncAgy().catch(() => {});
    return state();
  }

  async function resetLead() {
    await removeIfExists(leadPath);
    await syncAgy().catch(() => {});
    return state();
  }

  async function openAgents() {
    await mkdir(path.dirname(agentsPath), { recursive: true });
    await writeFile(agentsPath, '', { flag: 'wx', encoding: 'utf8' }).catch((error) => {
      if (error?.code !== 'EEXIST') throw error;
    });
    await revealFile(agentsPath);
    return { path: agentsPath };
  }

  return { state, saveAgents, saveLead, resetLead, openAgents };
}

let shared;
export function promptsService() {
  shared ??= createPromptsService();
  return shared;
}

function json(body, status = 200) {
  return Response.json(body, { status });
}

async function readBody(request) {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function handlePromptsRequest(service, request) {
  if (request.method !== 'POST') {
    return json({ error: { code: 'method-not-allowed', message: 'Use POST.' } }, 405);
  }
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1);
  const body = await readBody(request);
  try {
    switch (action) {
      case 'state':
        return json(await service.state());
      case 'save-agents':
        return json(await service.saveAgents(body.text));
      case 'save-lead':
        return json(await service.saveLead(body.text));
      case 'reset-lead':
        return json(await service.resetLead());
      case 'open-agents':
        return json(await service.openAgents());
      default:
        return json({ error: { code: 'not-found', message: `Unknown prompts action: ${action ?? ''}` } }, 404);
    }
  } catch (error) {
    if (error instanceof PromptsRequestError) {
      return json({ error: { code: error.code, message: error.message } }, error.status);
    }
    return json(
      { error: { code: 'prompts-failed', message: error instanceof Error ? error.message : String(error) } },
      500,
    );
  }
}
