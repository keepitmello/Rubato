#!/usr/bin/env node
// `rubato auth` — 상태, 방향키 로그인, 여러 계정 등록.
//
// TTY 에서는 명령어를 치지 않는다. 화살표로 고르고 Enter 로 들어가고 Esc 로 나온다.
// 붙여넣기가 본질인 자리(API 키, setup-token)만 줄 입력을 쓴다.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { readAgyUsage } from "../t3-integration/overlay/apps/server/src/provider/agyUsage.mjs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveLaunchAgentDir } from "../rubato-pi/src/launch.mjs";
import { resolveLaunchEngine } from "../rubato-pi/src/engine-selection.mjs";
import {
  CLAUDE_SETUP_TOKEN_PREFIX,
  claudeAccount,
  claudeSetupTokenPath,
  removeClaudeSetupToken,
} from "../rubato-pi/src/anthropic-setup-token.mjs";
import {
  getCredentialAccounts,
  pinCredentialAccount,
  removeCredentialAccount,
} from "../pi-runtime/features/providers/auth-pool/accounts.mjs";
import {
  SETUP_TOKEN_LANE,
  SETUP_TOKEN_SLOT_NAME,
} from "../pi-runtime/features/providers/auth-pool/setup-token-slots.mjs";
import {
  appendLoginSlot,
  findSlot,
  listSlots,
  mergeRefreshedSlot,
  projectSlot,
} from "../pi-runtime/features/providers/auth-pool/slots.mjs";
import { CredentialSlotRepository } from "../pi-runtime/features/providers/auth-pool/state-store.mjs";
import { readDisabledProviders, setProviderDisabled, readAccountLoadBalancing, setAccountLoadBalancing } from "../pi-runtime/features/providers/provider-switch.mjs";
import { readObservedUsage, usageObservedPath } from "../pi-runtime/features/providers/auth-pool/usage-observed.mjs";
import { createCustomModelStore } from "../t3-integration/src/auth/custom-models.mjs";
import { collectUsage, formatUsageOneLine, formatUsageText, leadPoolStates } from "./rubato-usage.mjs";
import { SEAT_IDS, formatRules, formatSeatPicks, readAllocation, writeCachedQuota } from "../pi-runtime/features/session-link/agent-allocation.mjs";
import { GEMINI_KEYCHAIN_SOURCE, GEMINI_PROVIDER_ID, deleteGeminiKeychainSecret, readGeminiKeychainSecret } from "../rubato-pi/src/gemini-keychain.mjs";
import { geminiRequestsPath } from "../rubato-pi/src/gemini-request-count.mjs";
import {
  VERTEX_PROVIDER_ID,
  VERTEX_KEYCHAIN_SOURCE,
  deleteVertexKeychainSecret,
  readVertexKeychainSecret,
  storeVertexKeychainSecret,
  vertexAuthFromSecret,
} from "../rubato-pi/src/vertex-keychain.mjs";
import { BACK, QUIT, SHOW_CURSOR, createKeyReader, runMenu } from "./auth-menu.mjs";

export const PROVIDERS = Object.freeze([
  { id: "openai-codex", label: "Codex", aliases: ["openai-codex", "codex"], methods: ["oauth"] },
  { id: "xai", label: "xAI", aliases: ["xai", "grok"], methods: ["oauth", "api_key"] },
  { id: "cursor", label: "Cursor", aliases: ["cursor"], methods: ["oauth"] },
  { id: "anthropic", label: "Anthropic", aliases: ["anthropic", "claude"], methods: ["oauth", "setup-token"] },
  { id: "kiro", label: "Kiro", aliases: ["kiro"], methods: ["api_key"] },
  { id: "opencode", label: "OpenCode", aliases: ["opencode"], methods: ["api_key"] },
  { id: "b-ai", label: "DeepSeek", aliases: ["b-ai", "deepseek"], methods: ["api_key"] },
  { id: "opengateway", label: "OpenGateway", aliases: ["opengateway"], methods: ["api_key"] },
  { id: "nanogpt", label: "NanoGPT", aliases: ["nanogpt", "nano-gpt"], methods: ["api_key"] },
  { id: VERTEX_PROVIDER_ID, label: "Vertex AI", aliases: [VERTEX_PROVIDER_ID, "vertex"], methods: ["api_key"] },
]);

// Vertex 자격증명은 auth.json 이 아니라 Keychain 서비스 `vertex` 에 산다. 계정은 그 항목 하나다.
const VERTEX_ACCOUNT = "keychain";

function vertexKeychainOf(ctx) {
  return ctx.vertexKeychain ?? {
    read: () => readVertexKeychainSecret(),
    store: (value) => storeVertexKeychainSecret(value),
    remove: () => deleteVertexKeychainSecret(),
  };
}

async function vertexAccounts(ctx) {
  let secret;
  try {
    secret = await vertexKeychainOf(ctx).read();
  } catch {
    return [];
  }
  if (!secret || !vertexAuthFromSecret(secret)) return [];
  return [{ name: VERTEX_ACCOUNT, source: VERTEX_KEYCHAIN_SOURCE, blocked: false, pinned: false }];
}

// Gemini API 키는 auth.json 에 넣을 수도 있고 Keychain 서비스 `gemini` 에 둘 수도 있다. Keychain 쪽은
// 계정 하나(`keychain`)로 보인다.
const GEMINI_KEYCHAIN_ACCOUNT = "keychain";

function geminiKeychainOf(ctx) {
  return ctx.geminiKeychain ?? {
    read: () => readGeminiKeychainSecret(),
    remove: () => deleteGeminiKeychainSecret(),
  };
}

async function geminiKeychainAccounts(ctx) {
  let secret;
  try {
    secret = await geminiKeychainOf(ctx).read();
  } catch {
    return [];
  }
  if (!secret) return [];
  return [{ name: GEMINI_KEYCHAIN_ACCOUNT, source: GEMINI_KEYCHAIN_SOURCE, blocked: false, pinned: false }];
}

/** 붙여넣은 값이 서비스 계정 키 파일의 경로면 그 파일 내용을 쓴다. 터미널 줄 입력은 여러 줄 JSON 을 못 받는다. */
function vertexSecretInput(value) {
  const trimmed = typeof value === "string" ? value.trim().replace(/^['"]|['"]$/g, "") : "";
  const path = trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed;
  if (path && !path.startsWith("{") && path.startsWith("/") && existsSync(path)) return readFileSync(path, "utf8");
  return trimmed;
}

const METHOD_ALIASES = Object.freeze({
  oauth: "oauth",
  key: "api_key",
  api_key: "api_key",
  "api-key": "api_key",
  token: "setup-token",
  "setup-token": "setup-token",
  "setup_token": "setup-token",
});

const GRN = "\x1b[32m";
const YEL = "\x1b[33m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RST = "\x1b[0m";

const LOGIN_ALIASES = Object.freeze(
  Object.fromEntries(PROVIDERS.flatMap((provider) => provider.aliases.map((alias) => [alias, provider.id]))),
);

const LOGIN_LABELS = Object.freeze(Object.fromEntries(PROVIDERS.map((provider) => [provider.id, provider.label])));

export function providerSpec(id) {
  return PROVIDERS.find((provider) => provider.id === id);
}

export function authJsonPath(env = process.env, home = env.HOME || env.USERPROFILE || homedir()) {
  const explicit = env.RUBATO_AUTH_PATH || env.SENPI_AUTH_PATH;
  if (explicit) return explicit;
  const agent = resolveLaunchAgentDir(env, home);
  return join(agent, "auth.json");
}

export function poolStatePath(env = process.env, home = env.HOME || env.USERPROFILE || homedir()) {
  const explicit = env.RUBATO_AUTH_POOL_STATE;
  if (explicit) return explicit;
  return join(dirname(authJsonPath(env, home)), "credential-pool-state.json");
}

export function resolveLoginProvider(name) {
  if (typeof name !== "string" || name.trim() === "") return undefined;
  const key = name.trim().toLowerCase();
  return LOGIN_ALIASES[key] ? { id: LOGIN_ALIASES[key] } : { error: "unknown", name };
}

export function resolveLoginMethod(providerId, name) {
  const spec = providerSpec(providerId);
  if (!spec) return { error: "unknown", name };
  if (name === undefined || name === "") return { id: spec.methods[0] };
  const method = METHOD_ALIASES[String(name).trim().toLowerCase()];
  if (!method || !spec.methods.includes(method)) {
    return { error: "method", name, methods: spec.methods };
  }
  return { id: method };
}

/**
 * 계정 하나의 상태. **남은 시간은 답이 아니다.**
 *
 * `auth.json` 의 `expires` 는 액세스 토큰 수명이고, 런타임(`auth/resolve.js`)이 쓰기
 * 직전에 5분 미만이면 스스로 갱신해 다시 저장한다. 그러니 "만료"는 고장이 아니라
 * 그 계정으로 최근에 호출하지 않았다는 뜻일 뿐이고, 카운트다운은 사용자가 어떤
 * 판단에도 쓸 수 없는 숫자다. 화면에서 뺀다.
 *
 * 진짜 신호는 두 개다. refresh 토큰조차 없는데 만료됐으면(`stale`) 갱신할 길이
 * 없고, 실제 호출에서 인증을 거부당해 pool 이 차단한 계정(`blocked`)은 쓰이지
 * 않는다. 나머지는 "연결됨"이고, 정말 살아 있는지는 `연결 확인`이 답한다.
 */
export function slotPresence(slot) {
  if (!slot || typeof slot !== "object") return { ok: false, state: "absent" };
  const access = typeof slot.access === "string" ? slot.access : "";
  const key = typeof slot.key === "string" ? slot.key : "";
  if (!access && !key) return { ok: false, state: "absent" };
  if (!access) return { ok: true, state: "connected" };
  const expires = typeof slot.expires === "number" && slot.expires > 0 ? slot.expires : undefined;
  if (expires === undefined || expires > Date.now()) return { ok: true, state: "connected" };
  return typeof slot.refresh === "string" && slot.refresh
    ? { ok: true, state: "connected" }
    : { ok: true, state: "stale" };
}

/** 화면에 쓸 계정 상태. pool 의 차단 기록이 파일의 내용보다 세다. */
export function accountState(slot, account) {
  if (account?.blocked) return "blocked";
  if (account && account.source !== "login") return "connected";
  return slotPresence(slot).state;
}

/** 슬롯이 무엇으로 들어왔나. 평평한 옛 항목은 `type` 없이 토큰만 들고 있다. */
function credentialType(slot) {
  if (!slot || typeof slot !== "object") return undefined;
  if (typeof slot.access === "string" && slot.access) return "oauth";
  if (typeof slot.key === "string" && slot.key) return "api_key";
  return typeof slot.type === "string" ? slot.type : undefined;
}

const STATE_RANK = Object.freeze({ connected: 0, stale: 1, blocked: 2, absent: 3 });

export function bestState(states) {
  return states.reduce((best, state) => (STATE_RANK[state] < STATE_RANK[best] ? state : best), "absent");
}

export function describeState(state) {
  if (state === "connected") return "연결됨";
  if (state === "blocked") return "차단됨 · 재로그인 필요";
  if (state === "stale") return "재로그인 필요";
  return "로그인 필요";
}

export function readAuthFile(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function createFileCredentials(authPath) {
  const load = () => (existsSync(authPath) ? readAuthFile(authPath) : {});
  const save = (all) => {
    mkdirSync(dirname(authPath), { recursive: true, mode: 0o700 });
    writeFileSync(authPath, `${JSON.stringify(all, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  };
  return {
    async read(provider) {
      return load()[provider];
    },
    async modify(provider, fn) {
      const all = load();
      const next = await fn(all[provider]);
      if (next === undefined) delete all[provider];
      else all[provider] = next;
      save(all);
      return next;
    },
    async delete(provider) {
      const all = load();
      delete all[provider];
      save(all);
    },
  };
}

export function setupTokenPresent({ env = process.env, home = env.HOME || env.USERPROFILE || homedir() } = {}) {
  const path = claudeSetupTokenPath(env, home);
  try {
    const head = existsSync(path) ? readFileSync(path, "utf8").slice(0, CLAUDE_SETUP_TOKEN_PREFIX.length) : "";
    return head.startsWith(CLAUDE_SETUP_TOKEN_PREFIX) ? path : undefined;
  } catch {
    return undefined;
  }
}

export function writeSetupToken(token, { env = process.env, home = env.HOME || env.USERPROFILE || homedir() } = {}) {
  const trimmed = typeof token === "string" ? token.trim() : "";
  if (!trimmed.startsWith(CLAUDE_SETUP_TOKEN_PREFIX) || trimmed.length <= CLAUDE_SETUP_TOKEN_PREFIX.length) {
    throw new Error(`setup-token must start with ${CLAUDE_SETUP_TOKEN_PREFIX}`);
  }
  const path = claudeSetupTokenPath(env, home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${trimmed}\n`, { encoding: "utf8", mode: 0o600 });
  return path;
}

export async function storeApiKey(credentials, providerId, key) {
  const trimmed = typeof key === "string" ? key.trim() : "";
  if (!trimmed) throw new Error("API key is empty");
  const current = await credentials.read(providerId);
  const next = appendLoginSlot(current, { type: "api_key", key: trimmed });
  await credentials.modify(providerId, async () => next);
  return next;
}

function credentialsOf(ctx) {
  return ctx.credentials ?? createFileCredentials(authJsonPath(ctx.env, ctx.home));
}

function repositoryOf(ctx) {
  return ctx.repository ?? new CredentialSlotRepository(poolStatePath(ctx.env, ctx.home));
}

function ok(stdout, text) {
  stdout.write(`  ${GRN}✓${RST} ${text}\n`);
}
function miss(stdout, text) {
  stdout.write(`  ${YEL}✗${RST} ${text}\n`);
}
function hint(stdout, text) {
  stdout.write(`      ${DIM}${text}${RST}\n`);
}

function methodHint(id) {
  const spec = providerSpec(id);
  if (!spec) return `rubato auth login ${id}`;
  if (spec.methods.length === 1 && spec.methods[0] === "setup-token") return `rubato auth login ${id} token`;
  if (spec.methods.includes("oauth") && spec.methods.includes("setup-token")) {
    return `rubato auth login ${id} oauth  |  rubato auth login ${id} token`;
  }
  if (spec.methods[0] === "api_key") return `rubato auth login ${id} key`;
  return `rubato auth login ${id}`;
}

/**
 * provider 별 상태. TUI 목록과 `rubato auth status` 가 같은 계산을 쓴다.
 *
 * `auth.json` 만 보지 않는다. 실제 호출에서 거부당한 기록은 `credential-pool-state.json`
 * 에 있고 그쪽이 더 센 증거다 — 파일에 멀쩡한 토큰이 있어도 pool 이 차단한 계정은
 * 아무 요청에도 쓰이지 않는다.
 */
/** 사용자 설정 자리의 홈. 테스트는 ctx.home 으로 격리한다. */
function homeOf(ctx) {
  return ctx.home ?? ctx.env?.HOME ?? ctx.env?.USERPROFILE ?? homedir();
}

export async function collectStatus(ctx) {
  const rows = [];
  const disabled = readDisabledProviders({ home: homeOf(ctx) });
  const balanced = readAccountLoadBalancing({ home: homeOf(ctx) });
  for (const provider of PROVIDERS) {
    const entry = await credentialsOf(ctx).read(provider.id);
    const slotByName = new Map(listSlots(entry).map((slot) => [slot.name, slot]));
    const accounts = (await listProviderAccounts(provider.id, ctx)).map((account) => ({
      ...account,
      type: account.source === VERTEX_KEYCHAIN_SOURCE || account.source === GEMINI_KEYCHAIN_SOURCE
        ? "api_key"
        : credentialType(slotByName.get(account.name)),
      state: accountState(slotByName.get(account.name), account),
    }));
    rows.push({
      provider,
      accounts,
      state: bestState(accounts.map((account) => account.state)),
      blockedCount: accounts.filter((account) => account.state === "blocked").length,
      // 꺼진 프로바이더: 인증은 그대로이고 모델만 피커와 Agent 목록에서 빠진다 (provider-switch.mjs).
      disabled: disabled.has(provider.id),
      loadBalancing: balanced.has(provider.id),
    });
  }
  return rows;
}

function summaryOf(row) {
  const parts = [describeState(row.state)];
  if (row.disabled) parts.push("꺼짐 (목록에서 숨김)");
  if (row.state === "connected" && row.blockedCount > 0) parts.push(`${row.blockedCount}개 차단됨`);
  if (row.accounts.length > 1) parts.push(`계정 ${row.accounts.length}`);
  return parts.join(" · ");
}

export async function printStatus(ctx = {}) {
  const stdout = ctx.stdout ?? process.stdout;
  stdout.write(`\n${BOLD}== rubato auth ==${RST}\n`);
  const rows = await collectStatus(ctx);
  rows.forEach((row, index) => {
    const write = row.state === "connected" ? ok : miss;
    write(stdout, `${index + 1}) ${row.provider.label} — ${summaryOf(row)}`);
    if (row.state !== "connected") hint(stdout, methodHint(row.provider.id));
    for (const account of row.accounts) {
      hint(stdout, `${account.name} | ${account.source} | ${describeState(account.state)}${account.pinned ? " | 고정됨" : ""}`);
    }
  });
  stdout.write("\n");
}

export function printUsage(stdout = process.stdout) {
  stdout.write("usage: rubato auth\n");
  stdout.write("       rubato auth login <provider> [oauth|token|key]\n");
  stdout.write("       rubato auth set-key <provider> (--key <v> | --key-env <VAR> | --key-stdin)\n");
  stdout.write("       rubato auth set-setup-token (--token <v> | --token-env <VAR> | --token-stdin)\n");
  stdout.write("       rubato auth list [provider]\n");
  stdout.write("       rubato auth pin <provider> <name>\n");
  stdout.write("       rubato auth unpin <provider>\n");
  stdout.write("       rubato auth remove <provider> <name>\n");
  stdout.write("       rubato auth check <provider> <name>\n");
  stdout.write("       rubato auth usage                      quota left per account, and Codex reset passes\n");
  stdout.write("       rubato auth disable|enable <provider>   hide or show its models; the login stays\n");
  stdout.write("       rubato auth balance anthropic on|off   automatic quota-aware account allocation\n");
  stdout.write("       rubato auth custom-models [provider]   list user-registered custom models\n");
  stdout.write("       rubato auth add-custom-model <provider> <baseId> <id> [--name <label>]\n");
  stdout.write("       rubato auth remove-custom-model <provider> <id>\n");
  stdout.write("       add --json to status, usage, login, set-key, set-setup-token, check, pin, unpin, remove, disable, enable, balance, custom-models, add-custom-model, remove-custom-model for the GUI contract\n");
  stdout.write(`providers: ${PROVIDERS.map((provider) => provider.id).join(", ")}\n`);
  stdout.write("Anthropic: oauth or token (sk-ant-oat setup-token). Token stays in ~/.claude, not auth.json.\n");
}

export function printLoginUsage(stdout = process.stdout) {
  printUsage(stdout);
}

function formatAccount(account) {
  const states = [account.name, account.source, account.blocked ? "blocked" : "available"];
  if (account.pinned) states.push("pinned");
  return states.join(" | ");
}

export async function listProviderAccounts(providerId, ctx) {
  if (providerId === VERTEX_PROVIDER_ID) return vertexAccounts(ctx);
  const accounts = await getCredentialAccounts(credentialsOf(ctx), providerId, ctx.env ?? {}, repositoryOf(ctx));
  if (providerId === GEMINI_PROVIDER_ID) return [...accounts, ...(await geminiKeychainAccounts(ctx))];
  return accounts;
}

export async function printProviderAccounts(providerId, ctx) {
  const stdout = ctx.stdout ?? process.stdout;
  const spec = providerSpec(providerId);
  const accounts = await listProviderAccounts(providerId, ctx);
  stdout.write(`${BOLD}${spec?.label ?? providerId}${RST}\n`);
  if (accounts.length === 0) hint(stdout, "(none)");
  else for (const account of accounts) hint(stdout, formatAccount(account));
  if (providerId === "anthropic" && !accounts.some((account) => account.source === "setup-token")) {
    hint(stdout, `setup-token 파일: ${claudeSetupTokenPath(ctx.env, ctx.home)}  (계정 ${claudeAccount(ctx.env)})`);
  }
  stdout.write("\n");
  return accounts;
}

export async function createCliInteraction({
  stdin = process.stdin,
  stdout = process.stdout,
  openUrl,
} = {}) {
  const open = openUrl ?? ((url) => {
    stdout.write(`${url}\n`);
  });
  // 열린 줄 입력을 붙잡아 둔다. Antigravity 는 브라우저 콜백과 수동 붙여넣기를
  // 경주시키는데, 콜백이 이기면 붙여넣기 프롬프트는 영영 답을 받지 못한다. 닫지
  // 않으면 그 readline 이 stdin 을 계속 쥐고 있어 로그인 후 메뉴가 키를 못 받는다.
  const open_prompts = new Set();
  const readLineHere = (signal) => readPromptLine(stdin, stdout, signal, open_prompts);
  // 빈 입력은 취소다. 방향키만으로 도는 화면에서 프롬프트를 빠져나갈 길은 Enter
  // 뿐인데, 그 빈 문자열을 그대로 흘려보내면 엔진이 키 없는 계정을 하나 만든다
  // (실측: xAI API 키 자리에서 Enter → `login-3 | 로그인 필요`).
  //
  // `manual_code` 만 예외다. Antigravity 는 브라우저 콜백과 이 프롬프트를 경주시켜서,
  // 여기서 던지면 콜백이 이길 수 있는 로그인까지 같이 무너진다.
  const answerOrCancel = async (prompt) => {
    const line = await readLineHere(prompt.signal);
    if (prompt.type !== "manual_code" && String(line).trim() === "") {
      throw new Error("취소했습니다.");
    }
    return line;
  };
  return {
    close() {
      for (const rl of open_prompts) rl.close();
      open_prompts.clear();
    },
    async prompt(prompt) {
      if (prompt.type === "select") {
        const browser = prompt.options.find((option) => /browser/i.test(`${option.id} ${option.label}`));
        if (browser && stdin.isTTY) return browser.id;
        stdout.write(`${prompt.message}\n`);
        prompt.options.forEach((option, index) => {
          stdout.write(`  ${index + 1}) ${option.label}\n`);
        });
        const line = await answerOrCancel(prompt);
        const asNumber = Number.parseInt(line, 10);
        if (Number.isInteger(asNumber) && prompt.options[asNumber - 1]) return prompt.options[asNumber - 1].id;
        const match = prompt.options.find((option) => option.id === line || option.label === line);
        if (match) return match.id;
        throw new Error(`고를 수 없는 항목입니다: ${line}`);
      }
      stdout.write(`${prompt.message}\n`);
      if (prompt.type !== "manual_code") stdout.write(`${DIM}그냥 Enter 를 누르면 취소됩니다.${RST}\n`);
      return answerOrCancel(prompt);
    },
    notify(event) {
      if (event.type === "auth_url") {
        if (event.instructions) stdout.write(`${event.instructions}\n`);
        stdout.write(`${event.url}\n`);
        open(event.url);
        return;
      }
      if (event.type === "device_code") {
        stdout.write(`Open ${event.verificationUri}\nEnter code: ${event.userCode}\n`);
        open(event.verificationUri);
        return;
      }
      if (event.type === "info" || event.type === "progress") stdout.write(`${event.message}\n`);
    },
  };
}

async function readPromptLine(stdin, stdout, signal, registry) {
  const rl = createInterface({ input: stdin, output: stdout });
  registry?.add(rl);
  const onAbort = () => rl.close();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) throw signal.reason ?? new Error("Login cancelled");
    return await rl.question("> ");
  } finally {
    signal?.removeEventListener("abort", onAbort);
    registry?.delete(rl);
    rl.close();
  }
}

async function readLine(ctx, prompt = "> ") {
  if (typeof ctx.readLine === "function") return String(await ctx.readLine(prompt) ?? "").trim();
  const stdin = ctx.stdin ?? process.stdin;
  const stdout = ctx.stdout ?? process.stdout;
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return String(await rl.question(prompt)).trim();
  } finally {
    rl.close();
  }
}

async function loadOpenBrowser(root) {
  const file = join(root, "node_modules/@earendil-works/pi-coding-agent/dist/utils/open-browser.js");
  const { openBrowser } = await import(pathToFileURL(file).href);
  return openBrowser;
}

async function loadModelRuntime(root) {
  const file = join(root, "node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js");
  const { ModelRuntime } = await import(pathToFileURL(file).href);
  return ModelRuntime;
}

/**
 * 스톡 엔진이 모르는 provider. 세션에서는 Rubato providers 확장이 붙여 주지만
 * `rubato auth` 는 맨 런타임을 만들므로 여기서 직접 등록해야 한다. 등록하지 않으면
 * `Unknown provider: google-antigravity` 로 로그인이 통째로 막힌다 (cursor 도 같다).
 */
const RUBATO_OWNED_PROVIDERS = Object.freeze({
  cursor: async (env, engineRoot) => {
    if (env?.RUBATO_CURSOR_BACKEND === "connect") {
      const { cursorDirectProvider } = await import("../rubato-pi/src/cursor-route.mjs");
      return cursorDirectProvider({ env, ...(engineRoot ? { engineRoot } : {}) });
    }
    const { cursorSdkDirectProvider } = await import("../rubato-pi/src/cursor-sdk-route.mjs");
    return cursorSdkDirectProvider({ env, ...(engineRoot ? { engineRoot } : {}) });
  },
  kiro: async (env) => {
    const { kiroDirectProvider } = await import("../rubato-pi/src/kiro-route.mjs");
    return kiroDirectProvider({ env });
  },
});

export async function ensureProviderRegistered(runtime, providerId, env, engineRoot) {
  if (runtime.models?.providers?.has?.(providerId)) return;
  const build = RUBATO_OWNED_PROVIDERS[providerId];
  if (!build) return;
  runtime.registerNativeProvider(await build(env, engineRoot));
}

export async function loginWithRuntime(runtime, providerId, type, interaction) {
  if (typeof type === "object" && type !== null) {
    interaction = type;
    type = "oauth";
  }
  await runtime.login(providerId, type ?? "oauth", interaction);
}

async function engineRuntime(providerId, ctx) {
  const env = ctx.env ?? process.env;
  const stdout = ctx.stdout ?? process.stdout;
  const selection = resolveLaunchEngine({ env });
  if (selection.warning) stdout.write(`${selection.warning}\n`);
  if (selection.error) throw new Error(selection.error);
  const agentDir = resolveLaunchAgentDir(env);
  env.PI_CODING_AGENT_DIR ??= agentDir;
  env.RUBATO_PI_CODING_AGENT_DIR ??= agentDir;
  const ModelRuntime = await loadModelRuntime(selection.root);
  const runtime = await ModelRuntime.create({
    authPath: authJsonPath(env, ctx.home),
    refreshOnCreate: false,
  });
  await ensureProviderRegistered(runtime, providerId, env, selection.root);
  return { runtime, root: selection.root, env };
}

async function runEngineLogin(providerId, type, ctx) {
  const stdout = ctx.stdout ?? process.stdout;
  const stdin = ctx.stdin ?? process.stdin;
  const { runtime, root, env } = await engineRuntime(providerId, ctx);
  const openBrowser = ctx.openUrl ? undefined : await loadOpenBrowser(root);
  const interaction = await createCliInteraction({
    stdin,
    stdout,
    openUrl: ctx.openUrl ?? ((url) => openBrowser(url)),
  });
  stdout.write(`${LOGIN_LABELS[providerId] ?? providerId} 에 로그인합니다 (${type})…\n`);
  try {
    await loginWithRuntime(runtime, providerId, type, interaction);
  } finally {
    interaction.close?.();
  }
  stdout.write(`로그인했습니다. 자격증명 위치: ${authJsonPath(env, ctx.home)}\n`);
}

/**
 * 계정 하나로 실제 갱신을 한 번 돌려 본다. 파일만 보고 추측하지 않고, 호출이
 * 되는지를 직접 묻는 유일한 자리다.
 *
 * 성공하면 회전된 자격증명을 저장하고 pool 의 차단 기록을 지운다. `auth_error` 는
 * pool 안에서 영구 차단이라 그 계정은 다시 선택되지 않고, 따라서 정상 경로의
 * `onSuccess` 가 영영 실행되지 않는다 — 사람이 확인해 주는 이 자리가 유일한 해제다.
 */
export async function verifyAccount(providerId, accountName, ctx) {
  const credentials = credentialsOf(ctx);
  const current = await credentials.read(providerId);
  const slot = findSlot(current, accountName);
  if (!slot || typeof slot.refresh !== "string" || slot.refresh === "") {
    return { kind: "unsupported" };
  }
  const { runtime } = await (ctx.engineRuntime ?? engineRuntime)(providerId, ctx);
  const refresh = runtime.models?.providers?.get(providerId)?.auth?.oauth?.refresh;
  if (typeof refresh !== "function") return { kind: "unsupported" };
  const view = projectSlot(current, accountName) ?? current;
  let refreshed;
  try {
    // Providers take the signal as given: Anthropic passes it to AbortSignal.any, which threw on
    // `undefined` before any request, so every check reported a healthy sub as "not renewing"
    // (2026-11-18). The runtime's own refresh always passes one.
    refreshed = await refresh(view, AbortSignal.timeout(60_000));
  } catch (error) {
    // 갱신 실패가 곧 사용 불가는 아니다. Cursor 의 액세스 토큰은 한 달 넘게 살아
    // 있는데 갱신 엔드포인트는 따로 죽을 수 있다 — 지금은 되고 만료되면 끝나는
    // 상태다. 그 둘을 한 낱말로 뭉뚱그리면 화면이 거짓말을 하게 된다.
    const usable = slotPresence(slot).state === "connected"
      && typeof slot.expires === "number" && slot.expires > Date.now();
    return { kind: usable ? "renew_failed" : "stale", reason: error instanceof Error ? error.message : String(error), expires: slot.expires };
  }
  await credentials.modify(providerId, async (now) => mergeRefreshedSlot(now, accountName, refreshed));
  await repositoryOf(ctx).mutateSlotState(providerId, "stored", accountName, (state) => (state
    ? { ...state, failureCount: 0, lease: undefined, blockedUntil: undefined, blockReason: undefined, lastSuccessAt: Date.now() }
    : state));
  return { kind: "ok" };
}

async function addSetupToken(ctx) {
  const stdout = ctx.stdout ?? process.stdout;
  stdout.write("sk-ant-oat… 로 시작하는 토큰을 붙여넣어 주세요. 그냥 Enter 를 누르면 취소됩니다.\n");
  stdout.write(`토큰이 없으면 먼저 실행해 주세요: claude setup-token\n`);
  const existing = setupTokenPresent(ctx);
  if (existing) stdout.write(`기존 파일을 덮어씁니다: ${existing}\n`);
  const token = await readLine(ctx);
  if (!token) {
    stdout.write("취소했습니다.\n");
    return;
  }
  const path = writeSetupToken(token, ctx);
  stdout.write(`setup-token 을 저장했습니다: ${path}\n`);
  stdout.write(`${DIM}이 토큰은 ~/.claude 에만 있고 auth.json 으로 복사하지 않습니다.${RST}\n`);
}

/** 엔진을 거치지 않고 키를 auth.json 에 바로 넣는 provider. */
const STORED_KEY_PROVIDERS = new Set(["kiro", "opencode", "b-ai", "opengateway", "nanogpt", VERTEX_PROVIDER_ID]);

/** 키를 auth.json 이 아니라 provider 가 읽는 자리에 넣는 provider. */
async function saveProviderKey(providerId, key, ctx) {
  if (providerId === VERTEX_PROVIDER_ID) {
    await vertexKeychainOf(ctx).store(vertexSecretInput(key));
    return;
  }
  await storeApiKey(credentialsOf(ctx), providerId, key);
}

function apiKeyNotes(providerId) {
  if (providerId === "kiro") return ["키 대신 이 스크립트를 써도 됩니다: harness/scripts/kiro-setup.sh"];
  if (providerId === "opencode") return ["Keychain 서비스 opencode.ai 에 넣어 두어도 됩니다."];
  if (providerId === "b-ai") return ["B.AI 키입니다. 모델은 DeepSeek V4.1 Flash."];
  if (providerId === "opengateway") return ["opengateway.ai 대시보드(API Keys → Create Key)에서 만든 키입니다. 모델은 DeepSeek V4.1 Flash Ultrafast, Eco, Santa."];
  if (providerId === VERTEX_PROVIDER_ID) return ["서비스 계정 JSON(키 파일 경로도 됩니다)이나 Vertex express API 키입니다. macOS Keychain 서비스 vertex 에 저장합니다. 모델은 Gemini 4 Argon."];
  if (providerId === GEMINI_PROVIDER_ID) return ["Google AI Studio 에서 만든 Gemini API 키입니다. Keychain 서비스 gemini 에 넣어 두어도 됩니다. 모델은 Gemini 4 Hydrogen."];
  if (providerId === "nanogpt") return ["nano-gpt.com/api 에서 만든 키입니다. 모델은 GLM 5.3 Uncensored 와 GLM 5.3 Flash Uncensored."];
  return [];
}

async function addStoredApiKey(providerId, ctx) {
  const stdout = ctx.stdout ?? process.stdout;
  stdout.write(`${LOGIN_LABELS[providerId] ?? providerId} API 키를 붙여넣어 주세요. 그냥 Enter 를 누르면 취소됩니다.\n`);
  for (const note of apiKeyNotes(providerId)) stdout.write(`${note}\n`);
  const key = await readLine(ctx);
  if (!key) {
    stdout.write("취소했습니다.\n");
    return;
  }
  await saveProviderKey(providerId, key, ctx);
  stdout.write(`${LOGIN_LABELS[providerId] ?? providerId} API 키를 ${providerId === VERTEX_PROVIDER_ID ? "Keychain 에" : "auth.json 에"} 저장했습니다.\n`);
}

export async function defaultLogin(providerId, method, ctx) {
  if (method === "setup-token") {
    await addSetupToken(ctx);
    return;
  }
  if (method === "api_key" && STORED_KEY_PROVIDERS.has(providerId)) {
    await addStoredApiKey(providerId, ctx);
    return;
  }
  await runEngineLogin(providerId, method === "api_key" ? "api_key" : "oauth", ctx);
}

async function loginProvider(providerId, method, ctx) {
  const login = ctx.login ?? defaultLogin;
  await login(providerId, method, ctx);
}

function writeError(ctx, message) {
  (ctx.stdout ?? process.stdout).write(`${message}\n`);
}

export async function runLoginCommand(args, ctx) {
  const resolved = resolveLoginProvider(args[0]);
  if (!resolved || resolved.error === "unknown") {
    printUsage(ctx.stdout ?? process.stdout);
    if (resolved?.name) writeError(ctx, `Unknown provider: ${resolved.name}`);
    return "usage";
  }
  const method = resolveLoginMethod(resolved.id, args[1]);
  if (method.error) {
    writeError(ctx, `Unknown method for ${resolved.id}: ${args[1] ?? ""}`);
    writeError(ctx, `methods: ${method.methods.join(", ")}`);
    return "usage";
  }
  await loginProvider(resolved.id, method.id, ctx);
  return "ok";
}

async function runPinCommand(providerId, name, ctx) {
  await pinCredentialAccount(credentialsOf(ctx), providerId, name, ctx.env ?? {}, repositoryOf(ctx));
  (ctx.stdout ?? process.stdout).write(
    name === null ? `Unpinned ${providerId}.\n` : `Pinned ${providerId} account '${name}'.\n`,
  );
}

async function runRemoveCommand(providerId, name, ctx) {
  if (providerId === VERTEX_PROVIDER_ID) {
    if (name !== VERTEX_ACCOUNT || (await vertexAccounts(ctx)).length === 0) throw new Error(`Provider account not found: ${name}`);
    await vertexKeychainOf(ctx).remove();
    (ctx.stdout ?? process.stdout).write(`Removed ${providerId} account '${name}'.\n`);
    return;
  }
  if (providerId === GEMINI_PROVIDER_ID && name === GEMINI_KEYCHAIN_ACCOUNT) {
    if ((await geminiKeychainAccounts(ctx)).length === 0) throw new Error(`Provider account not found: ${name}`);
    await geminiKeychainOf(ctx).remove();
    (ctx.stdout ?? process.stdout).write(`Removed ${providerId} account '${name}'.\n`);
    return;
  }
  if (providerId === "anthropic" && name === SETUP_TOKEN_SLOT_NAME) {
    const remover = ctx.removeSetupToken ?? removeClaudeSetupToken;
    const result = await remover({ env: ctx.env ?? {}, home: homeOf(ctx) });
    if (!result?.removed) throw new Error(`Provider account not found: ${name}`);
    const repo = repositoryOf(ctx);
    await repo.mutateSlotState(providerId, SETUP_TOKEN_LANE, name, () => undefined);
    const creds = credentialsOf(ctx);
    const stored = await creds.read(providerId);
    if (stored?.pinned === name) {
      const { pinned: _pinned, ...unpinned } = stored;
      await creds.modify(providerId, async () => unpinned);
    }
    (ctx.stdout ?? process.stdout).write(`Removed ${providerId} account '${name}'.\n`);
    return;
  }
  await removeCredentialAccount(credentialsOf(ctx), providerId, name, ctx.env ?? {}, repositoryOf(ctx));
  (ctx.stdout ?? process.stdout).write(`Removed ${providerId} account '${name}'.\n`);
}

/** 프로바이더 끄기·켜기. 인증은 건드리지 않는다. */
function runSwitchCommand(providerId, disabled, ctx) {
  setProviderDisabled(providerId, disabled, { home: homeOf(ctx) });
  (ctx.stdout ?? process.stdout).write(disabled
    ? `${providerId} 를 껐습니다. 로그인은 그대로이고, 모델은 피커와 Agent 목록에서 빠집니다.\n`
    : `${providerId} 를 켰습니다.\n`);
}

async function resolveProviderArg(name, ctx) {
  const resolved = resolveLoginProvider(name);
  if (!resolved?.id) {
    writeError(ctx, `Unknown provider: ${name ?? ""}`);
    return undefined;
  }
  return resolved.id;
}

async function readAllStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
  return chunks.join("");
}

async function resolveSecretOption(args, { valueFlag, envFlag, stdinFlag, env = process.env, stdin = process.stdin }) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === valueFlag && i + 1 < args.length) return args[i + 1].trim();
    if (arg.startsWith(`${valueFlag}=`)) return arg.slice(valueFlag.length + 1).trim();
    if (arg === envFlag && i + 1 < args.length) {
      const name = args[i + 1];
      const val = env[name];
      if (typeof val !== "string" || !val.trim()) throw new Error(`Environment variable ${name} is empty or unset.`);
      return val.trim();
    }
    if (arg.startsWith(`${envFlag}=`)) {
      const name = arg.slice(envFlag.length + 1);
      const val = env[name];
      if (typeof val !== "string" || !val.trim()) throw new Error(`Environment variable ${name} is empty or unset.`);
      return val.trim();
    }
    if (arg === stdinFlag) return (await readAllStream(stdin)).trim();
  }
  return null;
}

export async function runSetKeyDirect(providerId, args, ctx) {
  const method = resolveLoginMethod(providerId, "api_key");
  if (method.error) throw new Error(`${providerId} does not accept an API key (methods: ${method.methods.join(", ")})`);
  const secret = await resolveSecretOption(args, {
    valueFlag: "--key",
    envFlag: "--key-env",
    stdinFlag: "--key-stdin",
    env: ctx.env,
    stdin: ctx.stdin,
  });
  if (!secret) throw new Error("Provide the API key with --key <value>, --key-env <VAR>, or --key-stdin.");
  await saveProviderKey(providerId, secret, ctx);
  return { ok: true, provider: providerId, method: "api_key" };
}

export async function runSetSetupTokenDirect(args, ctx) {
  const token = await resolveSecretOption(args, {
    valueFlag: "--token",
    envFlag: "--token-env",
    stdinFlag: "--token-stdin",
    env: ctx.env,
    stdin: ctx.stdin,
  });
  if (!token) throw new Error("Provide the setup-token with --token <value>, --token-env <VAR>, or --token-stdin.");
  const savedPath = writeSetupToken(token, ctx);
  return { ok: true, provider: "anthropic", method: "setup-token", path: savedPath };
}

function customModelStoreOf(ctx) {
  return ctx.customModels ?? createCustomModelStore({ env: ctx.env ?? process.env, home: homeOf(ctx) });
}

function parseCustomModelAddArgs(rest) {
  const positional = [];
  let name;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--name") {
      if (i + 1 >= rest.length) return { error: "--name requires a value" };
      name = rest[++i];
      continue;
    }
    if (typeof arg === "string" && arg.startsWith("--name=")) {
      name = arg.slice("--name=".length);
      continue;
    }
    positional.push(arg);
  }
  const [provider, baseId, id, ...extraName] = positional;
  if (!provider || !baseId || !id) return { error: "usage" };
  if (name === undefined && extraName.length > 0) name = extraName.join(" ");
  return { provider, baseId, id, ...(name !== undefined ? { name } : {}) };
}

function formatCustomModels(map, providerFilter) {
  const entries = providerFilter
    ? (Object.hasOwn(map, providerFilter) ? [[providerFilter, map[providerFilter]]] : [])
    : Object.entries(map);
  if (entries.length === 0) return "(no custom models)\n";
  const lines = [];
  for (const [provider, list] of entries) {
    lines.push(`${provider}`);
    for (const item of list) {
      const label = item.name ? ` (${item.name})` : "";
      lines.push(`  ${item.id}${label}  <- ${item.baseId}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function handleAuthArgs(argv, ctx) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "custom-models") {
      const providerFilter = rest[0] ? (resolveLoginProvider(rest[0])?.id ?? rest[0]) : undefined;
      const { providers } = customModelStoreOf(ctx).list();
      (ctx.stdout ?? process.stdout).write(formatCustomModels(providers, providerFilter));
      return "ok";
    }
    if (cmd === "add-custom-model") {
      const parsed = parseCustomModelAddArgs(rest);
      if (parsed.error === "usage") return "usage";
      if (parsed.error) { writeError(ctx, parsed.error); return "error"; }
      const id = await resolveProviderArg(parsed.provider, ctx);
      if (!id) return "usage";
      const result = customModelStoreOf(ctx).add({ ...parsed, provider: id });
      const added = result.providers[id]?.find((entry) => entry.id === parsed.id);
      (ctx.stdout ?? process.stdout).write(`Added custom model ${id}/${parsed.id}${added?.name ? ` (${added.name})` : ""} from ${parsed.baseId}.\n`);
      return "ok";
    }
    if (cmd === "remove-custom-model") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id || rest[1] === undefined) return "usage";
      customModelStoreOf(ctx).remove({ provider: id, id: rest[1] });
      (ctx.stdout ?? process.stdout).write(`Removed custom model ${id}/${rest[1]}.\n`);
      return "ok";
    }
    if (cmd === "login" || cmd === "add") return runLoginCommand(rest, ctx);
    if (cmd === "set-key") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id) return "usage";
      await runSetKeyDirect(id, rest.slice(1), ctx);
      (ctx.stdout ?? process.stdout).write(`${LOGIN_LABELS[id] ?? id} API 키를 저장했습니다.\n`);
      return "ok";
    }
    if (cmd === "set-setup-token") {
      const saved = await runSetSetupTokenDirect(rest, ctx);
      (ctx.stdout ?? process.stdout).write(`setup-token 을 저장했습니다: ${saved.path}\n`);
      return "ok";
    }
    if (cmd === "list") {
      if (!rest[0]) {
        await printStatus(ctx);
        return "ok";
      }
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id) return "usage";
      await printProviderAccounts(id, ctx);
      return "ok";
    }
    if (cmd === "pin") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id || rest[1] === undefined) return "usage";
      await runPinCommand(id, rest[1], ctx);
      return "ok";
    }
    if (cmd === "unpin") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id) return "usage";
      await runPinCommand(id, null, ctx);
      return "ok";
    }
    if (cmd === "remove") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id || rest[1] === undefined) return "usage";
      await runRemoveCommand(id, rest[1], ctx);
      return "ok";
    }
    if (cmd === "disable" || cmd === "enable") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id) return "usage";
      runSwitchCommand(id, cmd === "disable", ctx);
      return "ok";
    }
    if (cmd === "balance") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id || !["on", "off"].includes(rest[1])) return "usage";
      setAccountLoadBalancing(id, rest[1] === "on", { home: homeOf(ctx) });
      (ctx.stdout ?? process.stdout).write(`Account load balancing ${rest[1]} for ${id}.\n`);
      return "ok";
    }
    if (cmd === "check") {
      const id = await resolveProviderArg(rest[0], ctx);
      if (!id || rest[1] === undefined) return "usage";
      const result = await verifyAccount(id, rest[1], ctx);
      writeError(ctx, describeCheck(result));
      return result.kind === "ok" || result.kind === "unsupported" ? "ok" : "error";
    }
    return "usage";
  } catch (error) {
    writeError(ctx, error instanceof Error ? error.message : String(error));
    return "error";
  }
}

/** 연결 확인 결과를 한 문장으로. 방향키 화면과 `check` 명령이 같은 말을 한다. */
export function describeCheck(result) {
  if (result.kind === "ok") return "연결됐습니다.";
  if (result.kind === "unsupported") return "이 계정은 미리 확인할 방법이 없습니다. 실제로 써 봐야 알 수 있습니다.";
  if (result.kind === "stale") return `갱신이 실패했고 지금 토큰도 만료됐습니다. 다시 로그인해 주세요. (${result.reason})`;
  return `지금 토큰은 쓸 수 있지만 갱신이 되지 않습니다. ${untilDate(result.expires)} 까지 쓰이고, 그 뒤에는 다시 로그인해야 합니다. (${result.reason})`;
}

// ── GUI 계약 (--json) ────────────────────────────────────────────────────────
//
// T3 설정의 Providers 화면이 서는 자리다. 화면은 경로도 파일도 모르고 이 계약만 안다:
//   status --json                     공급자별 상태와 계정 한 덩어리
//   usage --json                      계정별 구독 사용량 한 덩어리 (rubato-usage.mjs)
//   check|pin|unpin|remove ... --json  결과 한 덩어리 ({ ok } 또는 { error })
//   disable|enable <provider> --json   { ok, disabled: [꺼진 프로바이더 id] }
//   balance anthropic on|off --json   { ok, loadBalancing }
//   login <provider> <method> --json   stdout 으로 이벤트를 한 줄씩, stdin 으로 답을 한 줄씩
//     out  {type:"auth_url",url,instructions} {type:"device_code",userCode,verificationUri}
//          {type:"info",message} {type:"prompt",id,kind,message,placeholder?,options?}
//          {type:"prompt_closed",id} {type:"done",message} {type:"error",message} {type:"cancelled"}
//     in   {id,value}  {type:"cancel"}
// 엔진이 stdout 에 쓰는 안내는 계약을 깨므로 JSON 모드에서는 stderr 로 돌린다.

export async function statusJson(ctx) {
  const rows = await collectStatus(ctx);
  return {
    providers: rows.map((row) => ({
      id: row.provider.id,
      label: row.provider.label,
      methods: row.provider.methods,
      state: row.state,
      disabled: row.disabled,
      loadBalancing: row.loadBalancing,
      accounts: row.accounts.map((account) => ({
        name: account.name,
        source: account.source,
        modelSuffix: account.modelSuffix ?? null,
        type: account.source === "setup-token" ? "setup-token" : account.type ?? null,
        state: account.state,
        pinned: Boolean(account.pinned),
        removable: account.source !== "env",
      })),
    })),
    setupToken: { path: claudeSetupTokenPath(ctx.env, ctx.home), account: claudeAccount(ctx.env) },
  };
}

/**
 * 설정 › 모델의 에이전트 배치를 지금 쿼터 순서로. 리드가 Agent·team_create 로 모델을 고르기 전에
 * 이 명령 하나로 쿼터와 자리별 순서를 같이 본다 (agent-allocation.mjs 가 설정의 정본).
 */
export function formatAllocationNow(usage, env = process.env) {
  const { allocation } = readAllocation({ env });
  const pools = leadPoolStates(usage);
  const seats = SEAT_IDS.map((id) => formatSeatPicks(allocation, [id], pools));
  const rules = formatRules(allocation);
  return ["Allocation (Settings › Models), in the order to use now:", ...seats, ...(rules ? [rules.split(" | ").join("\n")] : [])].join("\n");
}

/** 연결된 계정마다 구독 사용량. GUI 의 Usage 화면이 서는 자리다 (rubato-usage.mjs). */
export async function usageJson(ctx, overrides = {}) {
  const env = ctx.env ?? process.env;
  const credentials = credentialsOf(ctx);
  const disabled = readDisabledProviders({ home: homeOf(ctx) });
  const observedPath = usageObservedPath(authJsonPath(env, ctx.home));
  const usage = await collectUsage({
    providers: PROVIDERS.filter((provider) => !disabled.has(provider.id)),
    accountsOf: (providerId) => listProviderAccounts(providerId, ctx),
    credentialOf: (providerId) => credentials.read(providerId),
    slotOf: (credential, name) => findSlot(credential, name),
    observed: readObservedUsage(observedPath),
    observedPath,
    geminiRequestsPath: geminiRequestsPath(authJsonPath(env, ctx.home)),
    readAgyProfiles: () => readAgyProfiles(env, homeOf(ctx)),
    readAgy: (input) => readAgyUsage({ env, home: homeOf(ctx), ...input }),
    ...overrides,
  });
  const cacheEnv = ctx.home ? { ...env, HOME: homeOf(ctx) } : env;
  const line = formatUsageOneLine(usage);
  const pools = leadPoolStates(usage);
  if (line || pools.length > 0) {
    writeCachedQuota({ line, checkedAt: Date.now(), pools }, { env: cacheEnv });
  }
  return usage;
}

/** T3's Antigravity logins: one per isolated profile owner, as its driver keys them. */
async function readAgyProfiles(env, home) {
  const state = env.RUBATO_T3_STATE_DIR || join(env.RUBATO_T3_HOME || env.T3CODE_HOME || join(home, ".rubato", "t3-home"), "userdata");
  let settings;
  try {
    settings = JSON.parse(await readFile(join(state, "settings.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const instances = new Map(Object.entries(settings?.providerInstances ?? {}));
  const label = (value) => typeof value === "string" ? value.trim() : "";
  const profiles = new Map();
  for (const [id, instance] of instances) {
    if (instance?.driver !== "antigravity" || !instance.enabled || instance.config?.enabled === false
      || (instance.config?.authMethod ?? "oauth-personal") !== "oauth-personal") continue;
    const flags = Array.isArray(instance.environment) ? instance.environment : [];
    const flag = (name) => label(flags.find((entry) => entry?.name === `RUBATO_LOCAL_AGY_${name}`)?.value);
    if (!flag("AGENT") || !/^(1|true)$/i.test(flag("ISOLATED"))) continue;
    // Match T3's Antigravity driver: alias agents share the owner's profile. The directory
    // is keyed by the instance ID, not by its editable display name (e.g. "main").
    const account = flag("LOGIN") || id;
    if (profiles.has(account)) continue;
    const accountLabel = label(settings.rubatoAccountNames?.[account]) || label(instances.get(account)?.displayName) || account;
    const key = createHash("sha256").update(account).digest("hex");
    const executable = label(instances.get(account)?.config?.binaryPath ?? instance.config?.binaryPath);
    profiles.set(account, {
      account,
      accountLabel,
      profileDirectory: join(state, "providers", "antigravity", key),
      ...(executable ? { executable } : {}),
    });
  }
  return [...profiles.values()];
}

export function createJsonInteraction({ stdin = process.stdin, stdout = process.stdout } = {}) {
  const cancel = new AbortController();
  const pending = new Map();
  let nextId = 0;
  const emit = (event) => stdout.write(`${JSON.stringify(event)}\n`);
  const cancelled = () => new Error("취소했습니다.");
  const abortAll = () => {
    if (!cancel.signal.aborted) cancel.abort(cancelled());
    for (const waiter of pending.values()) waiter.reject(cancelled());
    pending.clear();
  };
  const rl = createInterface({ input: stdin });
  rl.on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message?.type === "cancel") {
      abortAll();
      return;
    }
    const waiter = pending.get(message?.id);
    if (!waiter) return;
    pending.delete(message.id);
    waiter.resolve(typeof message.value === "string" ? message.value : "");
  });
  // 부모가 사라지면 답할 사람도 없다. 브라우저 콜백을 기다리며 영영 떠 있지 않는다.
  rl.on("close", abortAll);

  const ask = (prompt) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const signal = prompt.signal;
    const onAbort = () => {
      if (!pending.delete(id)) return;
      emit({ type: "prompt_closed", id });
      reject(signal?.reason ?? cancelled());
    };
    if (signal?.aborted || cancel.signal.aborted) {
      reject(signal?.reason ?? cancelled());
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    pending.set(id, {
      resolve: (value) => {
        signal?.removeEventListener("abort", onAbort);
        // 빈 답은 취소다 — CLI 와 같은 이유(키 없는 계정이 생긴다). manual_code 만
        // 예외인 것도 같다: 브라우저 콜백과 경주하는 자리라 던지면 로그인이 무너진다.
        if (prompt.type !== "manual_code" && value.trim() === "") {
          abortAll();
          reject(cancelled());
        } else resolve(value);
      },
      reject: (error) => {
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      },
    });
    emit({
      type: "prompt",
      id,
      kind: prompt.type,
      message: prompt.message,
      ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
      ...(Array.isArray(prompt.options)
        ? { options: prompt.options.map((option) => ({ id: option.id, label: option.label })) }
        : {}),
    });
  });

  return {
    signal: cancel.signal,
    emit,
    close() {
      rl.off("close", abortAll);
      rl.close();
    },
    interaction: {
      signal: cancel.signal,
      prompt: ask,
      notify(event) {
        if (event.type === "auth_url") emit({ type: "auth_url", url: event.url, instructions: event.instructions ?? null });
        else if (event.type === "device_code") emit({ type: "device_code", userCode: event.userCode, verificationUri: event.verificationUri });
        else if (event.type === "info" || event.type === "progress") emit({ type: "info", message: event.message });
      },
    },
  };
}

export async function runJsonLogin(providerId, method, ctx) {
  const io = createJsonInteraction({ stdin: ctx.stdin ?? process.stdin, stdout: ctx.stdout ?? process.stdout });
  const label = LOGIN_LABELS[providerId] ?? providerId;
  try {
    if (method === "setup-token") {
      const existing = setupTokenPresent(ctx);
      const token = await io.interaction.prompt({
        type: "secret",
        message: [
          "sk-ant-oat… 로 시작하는 토큰을 붙여넣어 주세요. 토큰이 없으면 터미널에서 `claude setup-token` 을 먼저 실행해 주세요.",
          ...(existing ? [`기존 파일을 덮어씁니다: ${existing}`] : []),
        ].join("\n"),
        placeholder: "sk-ant-oat…",
      });
      const path = writeSetupToken(token, ctx);
      io.emit({ type: "done", message: `setup-token 을 저장했습니다: ${path}` });
    } else if (method === "api_key" && STORED_KEY_PROVIDERS.has(providerId)) {
      const key = await io.interaction.prompt({
        type: "secret",
        message: [`${label} API 키를 붙여넣어 주세요.`, ...apiKeyNotes(providerId)].join("\n"),
      });
      await saveProviderKey(providerId, key, ctx);
      io.emit({ type: "done", message: `${label} API 키를 저장했습니다.` });
    } else {
      const { runtime } = await engineRuntime(providerId, { ...ctx, stdout: ctx.stderr ?? process.stderr });
      await loginWithRuntime(runtime, providerId, method === "api_key" ? "api_key" : "oauth", io.interaction);
      io.emit({ type: "done", message: `${label} 에 로그인했습니다.` });
    }
    return "ok";
  } catch (error) {
    if (io.signal.aborted) io.emit({ type: "cancelled" });
    else io.emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
    return "error";
  } finally {
    io.close();
  }
}

export async function handleJsonArgs(argv, ctx) {
  const stdout = ctx.stdout ?? process.stdout;
  const reply = (value) => stdout.write(`${JSON.stringify(value)}\n`);
  const fail = (code, message) => {
    reply({ error: { code, message } });
    return code === "usage" ? "usage" : "error";
  };
  const [cmd, ...rest] = argv;
  const commands = new Set(["status", "list", "usage", "login", "add", "set-key", "set-setup-token", "check", "pin", "unpin", "remove", "disable", "enable", "balance", "custom-models", "add-custom-model", "remove-custom-model"]);
  if (cmd !== undefined && !commands.has(cmd)) return fail("usage", `Unknown command: ${cmd}`);
  try {
    if (cmd === "status" || cmd === "list" || cmd === undefined) {
      reply(await statusJson(ctx));
      return "ok";
    }
    if (cmd === "usage") {
      reply(await usageJson(ctx));
      return "ok";
    }
    if (cmd === "set-setup-token") {
      reply(await runSetSetupTokenDirect(rest, ctx));
      return "ok";
    }
    if (cmd === "custom-models") {
      const { providers } = customModelStoreOf(ctx).list();
      if (rest[0]) {
        const filter = resolveLoginProvider(rest[0])?.id ?? rest[0];
        reply({ providers: Object.hasOwn(providers, filter) ? { [filter]: providers[filter] } : {} });
      } else {
        reply({ providers });
      }
      return "ok";
    }
    if (cmd === "add-custom-model") {
      const parsed = parseCustomModelAddArgs(rest);
      if (parsed.error === "usage") return fail("usage", "add-custom-model needs <provider> <baseId> <id> [--name <label>]");
      if (parsed.error) return fail("usage", parsed.error);
      const resolvedProvider = resolveLoginProvider(parsed.provider);
      if (!resolvedProvider?.id) return fail("usage", `Unknown provider: ${parsed.provider}`);
      reply(customModelStoreOf(ctx).add({ ...parsed, provider: resolvedProvider.id }));
      return "ok";
    }
    if (cmd === "remove-custom-model") {
      const resolvedProvider = resolveLoginProvider(rest[0]);
      if (!resolvedProvider?.id) return fail("usage", `Unknown provider: ${rest[0] ?? ""}`);
      if (rest[1] === undefined) return fail("usage", "remove-custom-model needs <provider> <id>");
      reply(customModelStoreOf(ctx).remove({ provider: resolvedProvider.id, id: rest[1] }));
      return "ok";
    }
    const resolved = resolveLoginProvider(rest[0]);
    if (!resolved?.id) return fail("usage", `Unknown provider: ${rest[0] ?? ""}`);
    const id = resolved.id;
    if (cmd === "set-key") {
      reply(await runSetKeyDirect(id, rest.slice(1), ctx));
      return "ok";
    }
    if (cmd === "login" || cmd === "add") {
      const method = resolveLoginMethod(id, rest[1]);
      if (method.error) return fail("usage", `Unknown method for ${id}: ${rest[1] ?? ""}`);
      return runJsonLogin(id, method.id, ctx);
    }
    if (cmd === "unpin") {
      await runPinCommand(id, null, quietly(ctx));
      reply({ ok: true });
      return "ok";
    }
    if (cmd === "disable" || cmd === "enable") {
      reply({ ok: true, disabled: setProviderDisabled(id, cmd === "disable", { home: homeOf(ctx) }) });
      return "ok";
    }
    if (cmd === "balance") {
      if (!["on", "off"].includes(rest[1])) return fail("usage", "balance needs on or off");
      reply({ ok: true, loadBalancing: setAccountLoadBalancing(id, rest[1] === "on", { home: homeOf(ctx) }) });
      return "ok";
    }
    if (rest[1] === undefined) return fail("usage", `${cmd} needs an account name`);
    if (cmd === "check") {
      const result = await verifyAccount(id, rest[1], { ...ctx, stdout: ctx.stderr ?? process.stderr });
      reply({ ...result, message: describeCheck(result) });
      return "ok";
    }
    if (cmd === "pin") {
      await runPinCommand(id, rest[1], quietly(ctx));
      reply({ ok: true });
      return "ok";
    }
    if (cmd === "remove") {
      await runRemoveCommand(id, rest[1], quietly(ctx));
      reply({ ok: true });
      return "ok";
    }
    return fail("usage", `Unknown command: ${cmd}`);
  } catch (error) {
    return fail("failed", error instanceof Error ? error.message : String(error));
  }
}

// ── 방향키 화면들 ────────────────────────────────────────────────────────────

export const METHOD_LABELS = Object.freeze({
  oauth: "브라우저로 로그인",
  api_key: "API 키 붙여넣기",
  "setup-token": "setup-token 붙여넣기 (sk-ant-oat…)",
});

const STATE_GLYPH = Object.freeze({
  connected: `${GRN}✓${RST}`,
  blocked: `${YEL}✗${RST}`,
  stale: `${YEL}✗${RST}`,
  absent: `${DIM}·${RST}`,
});

const NAV_HINT = `${DIM}↑↓ 이동 · Enter 선택 · Esc 뒤로 · q 종료${RST}`;

function separator(label = "") {
  return { separator: true, label: `${DIM}${label}${RST}` };
}

/** 로그인·붙여넣기처럼 줄 출력이 필요한 자리. 메뉴의 raw 모드를 잠시 놓는다. */
async function withPlainTerminal(ctx, fn) {
  const stdout = ctx.stdout ?? process.stdout;
  ctx.keys?.suspend();
  stdout.write(SHOW_CURSOR);
  try {
    return await fn();
  } finally {
    ctx.keys?.resume();
  }
}

async function pause(ctx, message) {
  const stdout = ctx.stdout ?? process.stdout;
  stdout.write(`${message}\n${DIM}아무 키나 누르면 돌아갑니다.${RST}\n`);
  await ctx.keys?.next();
}

async function runGuarded(ctx, fn) {
  try {
    await withPlainTerminal(ctx, fn);
  } catch (error) {
    await pause(ctx, `${YEL}${error instanceof Error ? error.message : String(error)}${RST}`);
  }
}

/**
 * 성공 문구를 삼키고 돌리는 자리. 메뉴가 곧바로 다시 그려지면서 결과를 그대로
 * 보여 주므로(고정됨 표시, 사라진 계정), 확인 한 줄은 화면에 남는 찌꺼기일 뿐이다.
 * 실패는 예외로 올라오므로 `runGuarded` 가 그대로 보여 준다.
 */
function quietly(ctx) {
  return { ...ctx, stdout: { write() {} } };
}

function accountDetail(account) {
  const parts = [account.source, describeState(account.state)];
  if (account.pinned) parts.push("고정됨");
  return parts.join(" · ");
}

function untilDate(expires) {
  return typeof expires === "number" && expires > 0
    ? new Date(expires).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })
    : "알 수 없음";
}

async function checkAccount(providerId, account, ctx) {
  const stdout = ctx.stdout ?? process.stdout;
  await runGuarded(ctx, async () => {
    stdout.write(`${account.name} 계정으로 실제 갱신을 한 번 시도합니다…\n`);
    const result = await verifyAccount(providerId, account.name, ctx);
    if (result.kind === "unsupported") {
      await pause(ctx, `${DIM}이 계정은 미리 확인할 방법이 없습니다. 실제로 써 봐야 알 수 있습니다.${RST}`);
      return;
    }
    if (result.kind === "stale") {
      await pause(ctx, `${YEL}갱신이 실패했고 지금 토큰도 만료됐습니다. 다시 로그인해 주세요.${RST}\n${DIM}${result.reason}${RST}`);
      return;
    }
    if (result.kind === "renew_failed") {
      await pause(ctx, [
        `${YEL}지금 토큰은 쓸 수 있지만 갱신이 되지 않습니다.${RST}`,
        `${DIM}${untilDate(result.expires)} 까지는 그대로 쓰이고, 그 뒤에는 다시 로그인해야 합니다.${RST}`,
        `${DIM}${result.reason}${RST}`,
      ].join("\n"));
      return;
    }
    await pause(ctx, `${GRN}연결됐습니다.${RST}${account.state === "blocked" ? " 차단 기록도 지웠습니다." : ""}`);
  });
}

async function accountScreen(providerId, account, ctx) {
  const spec = providerSpec(providerId);
  const removable = account.source !== "env";
  const items = [
    { label: "연결 확인", value: "check" },
    account.pinned
      ? { label: "고정 해제", value: "unpin" }
      : { label: "이 계정만 쓰도록 고정", value: "pin" },
    removable
      ? { label: "이 계정 삭제", value: "remove" }
      : { label: "여기서는 삭제할 수 없습니다 (원본 파일에서 관리합니다)", value: undefined, disabled: true },
    separator(),
    { label: "뒤로", value: BACK },
  ];
  const choice = await runMenu({
    stdout: ctx.stdout ?? process.stdout,
    keys: ctx.keys,
    title: `\n${BOLD}${spec?.label ?? providerId} / ${account.name}${RST}`,
    hint: NAV_HINT,
    items,
  });
  if (choice === QUIT) return QUIT;
  if (choice === BACK || choice === undefined) return BACK;
  if (choice === "check") await checkAccount(providerId, account, ctx);
  if (choice === "pin") await runGuarded(ctx, () => runPinCommand(providerId, account.name, quietly(ctx)));
  if (choice === "unpin") await runGuarded(ctx, () => runPinCommand(providerId, null, quietly(ctx)));
  if (choice === "remove") {
    const confirm = await runMenu({
      stdout: ctx.stdout ?? process.stdout,
      keys: ctx.keys,
      title: `\n${BOLD}'${account.name}' 계정을 삭제합니다. 되돌릴 수 없습니다.${RST}`,
      hint: NAV_HINT,
      items: [{ label: "취소", value: BACK }, { label: "삭제", value: "yes" }],
    });
    if (confirm === QUIT) return QUIT;
    if (confirm === "yes") await runGuarded(ctx, () => runRemoveCommand(providerId, account.name, quietly(ctx)));
  }
  return BACK;
}

async function providerScreen(providerId, ctx) {
  const spec = providerSpec(providerId);
  let index = 0;
  while (true) {
    const row = (await collectStatus(ctx)).find((candidate) => candidate.provider.id === providerId);
    const accounts = row?.accounts ?? [];
    const items = accounts.map((account) => ({
      label: account.name,
      detail: accountDetail(account),
      value: { kind: "account", account },
    }));
    if (items.length > 0) items.push(separator());
    for (const method of spec.methods) {
      items.push({ label: METHOD_LABELS[method] ?? method, value: { kind: "add", method } });
    }
    items.push(separator(), row?.disabled
      ? { label: "켜기 (모델을 피커와 Agent 목록에 다시 보이기)", value: { kind: "switch", disabled: false } }
      : { label: "끄기 (로그인은 두고 모델만 피커와 Agent 목록에서 숨기기)", value: { kind: "switch", disabled: true } });
    items.push(separator(), { label: "뒤로", value: BACK });
    const header = accounts.length === 0 ? [`  ${DIM}등록된 계정이 없습니다.${RST}`] : [];
    if (row?.disabled) header.push(`  ${DIM}꺼져 있습니다. 로그인은 그대로이고 모델만 목록에서 빠져 있습니다.${RST}`);
    if (providerId === "anthropic" && !accounts.some((account) => account.source === "setup-token")) {
      header.push(`  ${DIM}setup-token 파일: ${claudeSetupTokenPath(ctx.env, ctx.home)} (계정 ${claudeAccount(ctx.env)})${RST}`);
    }
    const choice = await runMenu({
      stdout: ctx.stdout ?? process.stdout,
      keys: ctx.keys,
      title: `\n${BOLD}${spec.label}${RST}`,
      header,
      hint: NAV_HINT,
      items,
      index,
    });
    if (choice === QUIT) return QUIT;
    if (choice === BACK || choice === undefined) return BACK;
    index = items.findIndex((item) => item.value === choice);
    if (choice.kind === "add") {
      await runGuarded(ctx, () => loginProvider(providerId, choice.method, ctx));
      continue;
    }
    if (choice.kind === "switch") {
      await runGuarded(ctx, () => runSwitchCommand(providerId, choice.disabled, quietly(ctx)));
      continue;
    }
    if (choice.kind === "account") {
      const result = await accountScreen(providerId, choice.account, ctx);
      if (result === QUIT) return QUIT;
    }
  }
}

async function runInteractive(ctx) {
  let index = 0;
  while (true) {
    const rows = await collectStatus(ctx);
    const items = rows.map((row) => ({
      label: `${STATE_GLYPH[row.state]} ${row.provider.label}`,
      detail: summaryOf(row),
      value: row.provider.id,
    }));
    items.push(separator(), { label: "종료", value: QUIT });
    const choice = await runMenu({
      stdout: ctx.stdout ?? process.stdout,
      keys: ctx.keys,
      title: `\n${BOLD}== rubato auth ==${RST}`,
      hint: NAV_HINT,
      items,
      index,
      quitOnBack: true,
    });
    if (choice === QUIT || choice === BACK || choice === undefined) return;
    index = items.findIndex((item) => item.value === choice);
    if (await providerScreen(choice, ctx) === QUIT) return;
  }
}

function withIo(io = {}) {
  const env = io.env ?? process.env;
  return {
    stdout: io.stdout ?? process.stdout,
    stderr: io.stderr ?? process.stderr,
    stdin: io.stdin ?? process.stdin,
    env,
    home: io.home ?? env.HOME ?? env.USERPROFILE ?? homedir(),
    interactive: io.interactive,
    readLine: io.readLine,
    keys: io.keys,
    login: io.login,
    credentials: io.credentials,
    repository: io.repository,
    openUrl: io.openUrl,
  };
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const ctx = withIo(io);
  const stdout = ctx.stdout;
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printUsage(stdout);
    return;
  }
  if (argv.includes("--json")) {
    const result = await handleJsonArgs(argv.filter((arg) => arg !== "--json"), ctx);
    if (result === "usage") process.exitCode = 2;
    else if (result === "error") process.exitCode = 1;
    return;
  }
  if (argv[0] === "--status" || argv[0] === "status") {
    await printStatus(ctx);
    return;
  }
  if (argv[0] === "usage" && argv.length === 1) {
    const usage = await usageJson(ctx);
    stdout.write(`${formatUsageText(usage)}\n\n${formatAllocationNow(usage, { ...(ctx.env ?? process.env), HOME: homeOf(ctx) })}\n`);
    return;
  }
  if (argv.length === 0) {
    const interactive = ctx.interactive ?? Boolean(ctx.stdin?.isTTY);
    if (!interactive) {
      await printStatus(ctx);
      return;
    }
    const keys = ctx.keys ?? createKeyReader({ stdin: ctx.stdin ?? process.stdin });
    ctx.keys = keys;
    try {
      await runInteractive(ctx);
    } finally {
      stdout.write(SHOW_CURSOR);
      if (!io.keys) keys.close();
    }
    return;
  }
  const result = await handleAuthArgs(argv, ctx);
  if (result === "usage") {
    printUsage(stdout);
    process.exitCode = 2;
  } else if (result === "error") {
    process.exitCode = 1;
  }
}

function isDirectEntrypoint(argv1, moduleUrl, platform = process.platform) {
  if (!argv1) return false;
  const resolvedArg = resolve(argv1);
  const resolvedMod = resolve(fileURLToPath(moduleUrl));
  return platform === "win32"
    ? resolvedArg.toLowerCase() === resolvedMod.toLowerCase()
    : resolvedArg === resolvedMod || pathToFileURL(resolvedArg).href === moduleUrl;
}
const invoked = isDirectEntrypoint(process.argv[1], import.meta.url);
if (invoked) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
