import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { companionProfile } from "../../companion/registry.mjs";
import {
  resolveSessionPrompt, sessionPromptPlaces, SESSION_PROMPT_LIMIT,
} from "../../t3-integration/src/session-prompts.mjs";

export { SESSION_PROMPT_LIMIT as SYSTEM_PROMPT_LIMIT };

export async function readLeadRole({ name, companionId }, env = process.env) {
  if (typeof name !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(name)) throw new TypeError("Invalid lead role name");
  const profile = companionProfile(companionId, env);
  const home = await realpath(profile.home);
  const file = join(home, "prompt", "lead-roles", `${name}.md`);
  if (await realpath(file) !== file) throw new TypeError(`Lead role ${name} must be a file in the companion's roles directory`);
  const info = await stat(file);
  if (!info.isFile() || info.size > SESSION_PROMPT_LIMIT) throw new TypeError(`Lead role ${name} must be a file of at most ${SESSION_PROMPT_LIMIT} bytes`);
  const value = (await readFile(file, "utf8")).trim();
  if (!value) throw new TypeError(`Lead role ${name} is empty`);
  return { name, companionId: profile.id, value };
}

// A transcript's source label is not permission to read an arbitrary file. Re-resolve
// the same choice through its registry. An unavailable source keeps the last valid text.
export async function refreshPromptSource(data, { env = process.env } = {}) {
  try {
    if (data.companionId) return (await readLeadRole(data, env)).value;
    const places = sessionPromptPlaces({ home: env.HOME || env.USERPROFILE || homedir() });
    const prompt = await resolveSessionPrompt({ id: `file:${data.source}` }, places, { initialize: false });
    return prompt.text;
  } catch {
    return data.value;
  }
}
