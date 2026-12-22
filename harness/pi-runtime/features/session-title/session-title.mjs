import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { resolveAiGatewayUrl, resolveVoiceDeviceId } from "./gateway.mjs";

// 제목은 짧은 문장 하나라 값싼 모델이면 충분하다. 앞에서부터 인증이 서 있는
// 후보를 쓰고, 세션 제목은 세션 모델까지 실패하면 게이트웨이에 요청한다. CLI 탭 제목과 앱 스레드 제목,
// Stats 페이지의 "가장 길게 생각한 순간" 카드가 같은 사슬을 쓴다.
// 사용자가 ~/.rubato/rubato.jsonc 의 titles.models 로 바꾸면 그쪽이 이긴다 (loadTitleModels).
export const TITLE_MODELS = Object.freeze([
  Object.freeze({ provider: "opengateway", id: "deepseek/deepseek-v4.1-flash-eco" }),
  Object.freeze({ provider: "anthropic", id: "claude-haiku-5-5", reasoning: "off" }),
]);

/**
 * Per-provider lightweight title/summary candidates in priority order.
 * `resolveDefaultTitleModels` filters this strictly to providers the user actually has
 * connected and enabled (`providers.disabled` respected) so unavailable models never auto-enter.
 */
export const DEFAULT_TITLE_CANDIDATES = Object.freeze([
  Object.freeze({ provider: "opengateway", id: "deepseek/deepseek-v4.1-flash-eco" }),
  Object.freeze({ provider: "b-ai", id: "deepseek-v4.1-flash" }),
  Object.freeze({ provider: "anthropic", id: "claude-haiku-5-5", reasoning: "off" }),
  Object.freeze({ provider: "xai", id: "grok-4.7", reasoning: "low" }),
  Object.freeze({ provider: "agy", id: "main/gemini-helium", reasoning: "low" }),
  Object.freeze({ provider: "openai-codex", id: "gpt-6-luna", reasoning: "low" }),
  Object.freeze({ provider: "google", id: "gemini-4-hydrogen", reasoning: "low" }),
  Object.freeze({ provider: "google-vertex", id: "gemini-4-argon", reasoning: "low" }),
  Object.freeze({ provider: "cursor", id: "grok-4.7", reasoning: "low", standaloneOnly: true }),
  Object.freeze({ provider: "opencode", id: "muse-spark-1.3-contributor-free" }),
  Object.freeze({ provider: "nanogpt", id: "z-ai/glm-5.3-flash-uncensored", reasoning: "low" }),
]);

function credentialHasSecret(credential) {
  if (!credential || typeof credential !== "object") return false;
  const inspect = (slot) =>
    Boolean(slot && typeof slot === "object" && (slot.access || slot.key || slot.token || slot.refresh));
  if (inspect(credential)) return true;
  return Array.isArray(credential.accounts) && credential.accounts.some(inspect);
}

function readDisabledProvidersForTitle(home, readFile = readFileSync) {
  try {
    const config = parseJsonc(readFile(titleConfigPath(home), "utf8"), [], { allowTrailingComma: true });
    const list = config?.providers?.disabled;
    if (!Array.isArray(list)) return new Set();
    return new Set(
      list.filter((item) => typeof item === "string" && item.trim() !== "").map((item) => item.trim().toLowerCase()),
    );
  } catch {
    return new Set();
  }
}

/** Detect connected, non-disabled providers for title/summary defaults. */
export function detectConnectedTitleProviders({
  home = process.env.HOME || homedir(),
  env = process.env,
  disabledProviders,
  readFile = readFileSync,
} = {}) {
  const disabled = disabledProviders
    ? new Set([...disabledProviders].map((p) => String(p).trim().toLowerCase()))
    : readDisabledProvidersForTitle(home, readFile);
  const connected = new Set();
  const rawAgentDir = env.PI_CODING_AGENT_DIR?.trim();
  const agentDir = rawAgentDir && (rawAgentDir.startsWith(home) || !env.HOME)
    ? rawAgentDir
    : join(home, ".rubato-pi", "agent");
  try {
    const auth = JSON.parse(readFile(join(agentDir, "auth.json"), "utf8"));
    for (const [provider, cred] of Object.entries(auth ?? {})) {
      const id = provider.toLowerCase();
      if (!disabled.has(id) && credentialHasSecret(cred)) connected.add(id);
    }
  } catch { /* no auth.json */ }
  const claudeAccount = env.RUBATO_CLAUDE_ACCOUNT?.trim() || "default";
  if (
    !disabled.has("anthropic")
    && (env.ANTHROPIC_OAUTH_TOKEN?.trim()
      || env.ANTHROPIC_API_KEY?.trim()
      || existsSync(join(home, ".claude", "auth", `setup-token-${claudeAccount}`)))
  ) {
    connected.add("anthropic");
  }
  if (!disabled.has("b-ai") && (env.B_AI_API_KEY?.trim() || env.DEEPSEEK_API_KEY?.trim())) connected.add("b-ai");
  if (!disabled.has("opengateway") && env.OPENGATEWAY_API_KEY?.trim()) connected.add("opengateway");
  if (!disabled.has("google") && (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim())) connected.add("google");
  if (!disabled.has("xai") && env.XAI_API_KEY?.trim()) connected.add("xai");
  if (!disabled.has("nanogpt") && env.NANOGPT_API_KEY?.trim()) connected.add("nanogpt");
  if (!disabled.has("opencode") && env.OPENCODE_API_KEY?.trim()) connected.add("opencode");
  const rawState = env.RUBATO_T3_STATE_DIR?.trim();
  const rawT3Home = env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim();
  const state = rawState && (rawState.startsWith(home) || !env.HOME)
    ? rawState
    : join(
        rawT3Home && (rawT3Home.startsWith(home) || !env.HOME)
          ? rawT3Home
          : join(home, ".rubato", "t3-home"),
        "userdata",
      );
  try {
    const settings = JSON.parse(readFile(join(state, "settings.json"), "utf8"));
    if (
      !disabled.has("agy")
      && Object.values(settings?.providerInstances ?? {}).some((inst) => inst?.driver === "antigravity" && inst.enabled !== false)
    ) {
      connected.add("agy");
    }
  } catch { /* no settings.json */ }
  return connected;
}

/** Resolve default title/summary models using only connected, non-disabled providers. */
export function resolveDefaultTitleModels({
  home = process.env.HOME || homedir(),
  env = process.env,
  connected,
  disabledProviders,
  readFile = readFileSync,
} = {}) {
  const active = connected
    ? new Set([...connected].map((p) => String(p).trim().toLowerCase()))
    : detectConnectedTitleProviders({ home, env, disabledProviders, readFile });
  const matched = DEFAULT_TITLE_CANDIDATES.filter((c) => active.has(c.provider));
  if (matched.length === 0) return Object.freeze([]);
  const primary = matched.filter((c) => !c.standaloneOnly);
  const chosen = primary.length > 0 ? primary : matched;
  return Object.freeze(
    chosen.map(({ provider, id, reasoning }) =>
      Object.freeze(reasoning ? { provider, id, reasoning } : { provider, id })),
  );
}
/**
 * `titles.models` 의 rung("<provider>/<id>" 또는 {model, reasoning}) → {provider, id, reasoning?}.
 * 프로바이더는 첫 슬래시에서만 가른다 (opengateway 의 id 는 슬래시를 품는다). 잘못된 rung 과 중복은 버린다.
 */
export function titleLadder(models) {
  const ladder = [];
  for (const entry of Array.isArray(models) ? models : []) {
    const model = typeof entry === "string" ? entry : entry?.model;
    if (typeof model !== "string") continue;
    const slash = model.indexOf("/");
    if (slash <= 0 || slash === model.length - 1) continue;
    const rung = { provider: model.slice(0, slash), id: model.slice(slash + 1) };
    if (ladder.some((held) => held.provider === rung.provider && held.id === rung.id)) continue;
    const reasoning = typeof entry === "object" && typeof entry.reasoning === "string" ? entry.reasoning : undefined;
    ladder.push(Object.freeze(reasoning ? { ...rung, reasoning } : rung));
  }
  return Object.freeze(ladder);
}

/** 설정 파일 자리: rubato.jsonc, 그게 없고 rubato.json 만 있으면 그쪽. */
export function titleConfigPath(home = homedir()) {
  const jsonc = join(home, ".rubato", "rubato.jsonc");
  const json = join(home, ".rubato", "rubato.json");
  return !existsSync(jsonc) && existsSync(json) ? json : jsonc;
}

/** 지금 쓰는 사슬: 사용자의 titles.models, 없거나 비었거나 못 읽으면 연결·활성 프로바이더 기준 기본 사슬. */
export function loadTitleModels({ home = process.env.HOME || homedir(), env = process.env, connected, readFile = readFileSync } = {}) {
  let disabledProviders;
  try {
    const config = parseJsonc(readFile(titleConfigPath(home), "utf8"), [], { allowTrailingComma: true });
    const ladder = titleLadder(config?.titles?.models);
    if (ladder.length > 0) return ladder;
    if (Array.isArray(config?.providers?.disabled)) {
      disabledProviders = config.providers.disabled;
    }
  } catch {
    // 파일이 없거나 깨졌으면 기본 사슬로 간다. 제목 하나 때문에 세션을 막지 않는다.
  }
  const resolved = resolveDefaultTitleModels({ home, env, connected, disabledProviders, readFile });
  return resolved.length > 0 ? resolved : TITLE_MODELS;
}

const LANGUAGE_CODE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/;
const LANGUAGE_NAME = /^[A-Za-z][A-Za-z ()-]{1,40}$/;

/**
 * 설정의 `language`("ko", "pt-BR", "Korean") → 모델에게 말할 영어 이름("Korean"). 못 알아보면 undefined.
 * 제목·요약·이야기 같은 작은 모델 호출이 같은 말로 쓰게 하는 한 줄이다.
 */
export function languageName(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!LANGUAGE_NAME.test(text)) return undefined;
  if (!LANGUAGE_CODE.test(text)) return text;
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(text) ?? text;
  } catch {
    return text;
  }
}

/** 설정의 `language` 가 가리키는 말의 이름. 없거나 못 읽으면 undefined: 호출이 쓰던 대로 간다. */
export function loadLanguage({ home = process.env.HOME || homedir(), readFile = readFileSync } = {}) {
  try {
    const config = parseJsonc(readFile(titleConfigPath(home), "utf8"), [], { allowTrailingComma: true });
    return languageName(config?.language);
  } catch {
    return undefined;
  }
}

export const TITLE_ENTRY = "rubato-pi.session-title";

export const TITLE_SYSTEM_PROMPT = `Name this coding-agent session.

Rules:
- Title what the user is trying to get done across the whole session, not the subject currently being discussed.
- The latest messages are often a step, detour, or example inside that goal. Change the title only when the session has clearly moved on to a different goal.
- If a current title is given and still names the goal, return it unchanged.
- Use at most 3 words, and prefer 2.
- Prefer concrete nouns and verbs from the work.
- Drop articles, filler, and any word the title still reads fine without.
- Do not include quotes, trailing punctuation, markdown, or explanations.
- If the input is only a greeting or too vague to title, return <title>none</title>.
- Write the title in the language you are told to write in; when none is given, in the language the user writes in.
- Respond only as <title>Session Title</title>.`;

export function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part?.type === "text") return part.text ?? "";
      return "";
    })
    .join("");
}

// 제목은 세션 전체의 목적을 불러야 한다. 최근 메시지만 보이면 곁가지 하나가 제목을
// 차지하므로, 처음·중간·최근을 고르게 뽑아 넘긴다. 번호는 세션 안의 원래 순번이다.
export function userTextsFromEntries(entries, { limit = 12, recent = 4, maxChars = 300 } = {}) {
  const texts = [];
  for (const entry of entries ?? []) {
    const message = entry?.type === "message" ? entry.message : entry;
    if (message?.role !== "user") continue;
    const text = textOfContent(message.content).replace(/\s+/g, " ").trim();
    if (!text || text.startsWith("/")) continue;
    texts.push(text.length > maxChars ? `${text.slice(0, maxChars).trim()}…` : text);
  }
  const all = texts.map((text, index) => ({ n: index + 1, text }));
  if (all.length <= limit) return all;
  const tail = all.slice(-recent);
  const earlier = all.slice(0, -recent);
  const spread = limit - recent;
  const picked = Array.from({ length: spread }, (_, i) => earlier[Math.round((i * (earlier.length - 1)) / (spread - 1))]);
  return [...picked, ...tail];
}

export function buildTitlePrompt(picks, current, language) {
  const lines = picks.map(({ n, text }) => `${n}. ${text}`);
  const head = `${language ? `Write the title in ${language}.\n\n` : ""}${current ? `Current title: ${current}\n\n` : ""}`;
  return `${head}User messages sampled across the session, numbered in order:\n${lines.join("\n")}`;
}

export function sanitizeTitle(text) {
  return String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'`]+|["'`.!?]+$/g, "")
    .trim()
    .slice(0, 32)
    .trim();
}

export function parseTitle(raw) {
  const text = typeof raw === "string" ? raw : textOfContent(raw);
  const match = text.match(/<title>\s*([\s\S]*?)\s*<\/title>/i);
  if (!match) return undefined;
  const title = sanitizeTitle(match[1]);
  if (!title || title.toLowerCase() === "none") return undefined;
  return title;
}

export async function requestGatewayTitle({ picks, current, language }, {
  env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 15_000,
} = {}) {
  const url = resolveAiGatewayUrl(env);
  if (!url || !picks?.length) return null;
  try {
    const response = await fetchImpl(`${url}/v1/title`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rubato-device-id": resolveVoiceDeviceId(env) },
      body: JSON.stringify({ picks, current, language }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) return null;
    const { title } = await response.json();
    const clean = typeof title === "string" && sanitizeTitle(title);
    return clean && clean.toLowerCase() !== "none" ? clean : null;
  } catch {
    return null;
  }
}

function titleEntries(entries) {
  return (entries ?? []).filter((entry) => entry?.type === "custom" && entry.customType === TITLE_ENTRY);
}

/** Every name this extension gave, oldest first. */
export function autoTitles(entries) {
  const names = [];
  for (const entry of titleEntries(entries)) {
    if (entry.data?.locked) continue;
    const name = typeof entry.data?.name === "string" ? entry.data.name.trim() : "";
    if (name) names.push(name);
  }
  return names;
}

export function lastAutoTitle(entries) {
  return autoTitles(entries).at(-1);
}

export function firstUserText(entries) {
  for (const entry of entries ?? []) {
    const message = entry?.type === "message" ? entry.message : entry;
    if (message?.role === "user") return textOfContent(message.content);
  }
  return undefined;
}

const collapse = (text) => String(text ?? "").trim().replace(/\s+/gu, " ");

// T3 가 새 스레드에 붙이는 제목: 첫 메시지를 공백 정리해 50자에서 자르고 "..." 를 붙이거나
// (deriveThreadTitleSeed), 메시지가 없으면 "New thread". T3 의 Pi 어댑터는 턴마다 스레드 제목을
// 세션 이름으로 밀어 넣으므로, 이 이름은 누가 고른 이름이 아니다.
export function isSeedTitle(name, firstText) {
  const title = collapse(name);
  if (!title) return false;
  if (title === "New thread") return true;
  const first = collapse(firstText);
  if (!first) return false;
  if (title === first) return true;
  const stem = title.endsWith("...") ? title.slice(0, -3).trimEnd() : "";
  return stem.length > 0 && first.startsWith(stem);
}

/** 잠금은 사람이 고른 이름만 지킨다. `name` 을 주면 그게 T3 의 기본 제목일 때는 잠기지 않은 것으로 본다. */
export function isTitleLocked(entries, name) {
  const last = titleEntries(entries).at(-1);
  if (!last?.data?.locked) return false;
  return name === undefined || !isSeedTitle(name, firstUserText(entries));
}

export function shouldRetitle({ current, proposed, locked } = {}) {
  if (locked) return false;
  if (!proposed) return false;
  return proposed !== current;
}

export function tabTitle(name, cwdBasename) {
  const explicit = String(name ?? "").trim();
  const folder = String(cwdBasename ?? "").trim();
  return explicit || folder || "";
}
