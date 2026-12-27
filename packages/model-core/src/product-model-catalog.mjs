/** The single product catalog for every Rubato picker and spawn surface. */

import { shortModelLabel } from "./model-label.mjs";

export const PRODUCT_PROVIDER_ORDER = Object.freeze([
  "openai-codex",
  "anthropic",
  "agy",
  "xai",
  "google-vertex",
  "kiro",
  "cursor",
  "opencode",
  "b-ai",
  "opengateway",
  "nanogpt",
]);

/**
 * Cursor 의 Grok 행이 discovery 에서 오는 베이스 id.
 *
 * Cursor 는 4.7 부터 이 행을 `cursor-` 접두사 없이 내보낸다 (4.6 은 `cursor-grok-4.6`).
 * 네임스페이스가 Cursor 손에 있어서 우리가 정하지 못하므로, 값은 여기 한 곳에 두고
 * 표시 id·Fast 변형·라벨 판정이 전부 여기서 파생한다.
 */
export const CURSOR_GROK_BASE_ID = "grok-4.7";

export const PRODUCT_MODEL_ORDER = Object.freeze({
  "openai-codex": Object.freeze(["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6.3-astra", "gpt-6-astra", "gpt-daybreak-blue-latest"]),
  anthropic: Object.freeze([
    "claude-fable-5-2",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    // 옛 버전을 그 버전 그대로 돌리는 자리. 피커 목록(picker-catalog.mjs)과 짝이다.
    "claude-fable-5",
    "claude-opus-4-6",
  ]),
  agy: Object.freeze(["gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "gemini-helium", "gemini-4-hydrogen", "claude-opus-5-5", "claude-sonnet-5-5"]),
  xai: Object.freeze(["grok-4.7"]),
  "google-vertex": Object.freeze(["gemini-4-argon"]),
  kiro: Object.freeze(["gpt-5.6-sol", "claude-opus-5"]),
  cursor: Object.freeze(["gpt-5.6-sol", "claude-fable-5-1", "claude-opus-5", CURSOR_GROK_BASE_ID, "gemini-3.8-flash", "kimi-k3", "composer-2.5"]),
  opencode: Object.freeze(["muse-spark-1.3-contributor-free"]),
  "b-ai": Object.freeze(["deepseek-v4.1-flash"]),
  // OpenGateway 의 id 는 `제작사/모델` 이라 슬래시를 품는다. 슬러그는 첫 슬래시에서만 프로바이더를 가른다.
  opengateway: Object.freeze([
    "deepseek/deepseek-v4.1-flash-ultrafast",
    "deepseek/deepseek-v4.1-flash-eco",
    "deepseek/deepseek-v4.1-flash-santa",
  ]),
  nanogpt: Object.freeze(["z-ai/glm-5.3-uncensored", "z-ai/glm-5.3-flash-uncensored"]),
});

/**
 * Codex models whose `/codex/models` row lists the `ultrafast` service tier and actually speeds
 * up on it. 6.2 Astra accepts `service_tier: "ultrafast"` but serves it at the standard rate
 * (2026-11-18: 6.2 Sol ~500 tok/s vs 49 standard and 70 priority; 6.2 Astra 50 both).
 * 6.3 Astra lists Fast only and its model page says Ultrafast is unsupported, so it stays out.
 */
export const CODEX_ULTRAFAST_MODEL_IDS = Object.freeze(["gpt-6.2-sol"]);

export const CURSOR_GROK_PRESENTED_ID = `cursor/${CURSOR_GROK_BASE_ID}`;
export const CURSOR_GROK_DEFAULT_FAST_ID = `cursor/${CURSOR_GROK_BASE_ID}-high-fast`;
export const CURSOR_GROK_LIVE_IDS = Object.freeze([
  CURSOR_GROK_DEFAULT_FAST_ID,
  `cursor/${CURSOR_GROK_BASE_ID}-medium-fast`,
  `cursor/${CURSOR_GROK_BASE_ID}-low-fast`,
  `cursor/${CURSOR_GROK_BASE_ID}-xhigh-fast`,
  `cursor/${CURSOR_GROK_BASE_ID}-fast`,
]);

const LAUNCH_BY_PRESENTED = Object.freeze({
  [CURSOR_GROK_PRESENTED_ID]: CURSOR_GROK_DEFAULT_FAST_ID,
});

const ALIASES_BY_PRESENTED = Object.freeze({
  [CURSOR_GROK_PRESENTED_ID]: Object.freeze([CURSOR_GROK_PRESENTED_ID, ...CURSOR_GROK_LIVE_IDS]),
});

const PRESENTED_BY_ALIAS = new Map(
  Object.entries(ALIASES_BY_PRESENTED).flatMap(([presented, aliases]) =>
    aliases.map((alias) => [alias, presented]),
  ),
);

function rankedIndex(values, value) {
  const index = values.indexOf(value);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

/**
 * 같은 모델을 다른 계정으로 부르는 행의 꼬리. `-sub` 는 두 번째, `-sub2` 는 세 번째 계정이다.
 * 모델이 다른 게 아니라 계정이 다른 것이라, 꼬리를 떼면 원래 모델 id 가 된다.
 */
export const ACCOUNT_LANE_SUFFIXES = Object.freeze(["-sub", "-sub2"]);

const AGY_MODEL_LABELS = Object.freeze({
  "gemini-4-neon": "Neon 4",
  "gemini-4-carbon": "Carbon 4",
  "gemini-4-argon": "Argon 4",
  "gemini-helium": "Helium 4",
  "gemini-4-hydrogen": "Hydrogen 4",
  "claude-opus-5-5": "Opus 5.5 (Antigravity)",
  "claude-sonnet-5-5": "Sonnet 5.5 (Antigravity)",
});

const AGY_ACCOUNT_SEGMENT = /^[\w.:-]+$/;
export const AGY_GEMINI_MODEL = /^gemini-(?:\d[\w.-]*|helium(?:[.-][\w.-]*)?)$/;
export const AGY_CLAUDE_EFFORTS = Object.freeze(["low", "medium", "high"]);
export const AGY_CLAUDE_MODEL = /^claude-(?:opus|sonnet)-5-5(?:-(?:low|medium|high))?$/;
export const AGY_SUPPORTED_MODEL = new RegExp(`(?:${AGY_GEMINI_MODEL.source})|(?:${AGY_CLAUDE_MODEL.source})`);

export function isSupportedAgyModel(model) {
  return typeof model === "string" && AGY_SUPPORTED_MODEL.test(model);
}

export function parseAgyCatalogId(id) {
  if (typeof id !== "string") return { account: null, model: "" };
  const slash = id.indexOf("/");
  if (slash < 0) return { account: null, model: id };
  return { account: id.slice(0, slash), model: id.slice(slash + 1) };
}

export function isPrimaryAgyCatalogItem(item) {
  if (item?.agyAccount && typeof item.agyAccount.primary === "boolean") {
    return item.agyAccount.primary;
  }
  const { account } = parseAgyCatalogId(item?.id);
  if (!account) return true;
  const lower = account.toLowerCase();
  return lower === "main" || lower === "default";
}

function agyAccountLabelOf(item) {
  if (isPrimaryAgyCatalogItem(item)) return null;
  if (typeof item?.agyAccount?.label === "string" && item.agyAccount.label.trim()) {
    return item.agyAccount.label.trim();
  }
  const { account } = parseAgyCatalogId(item?.id);
  return account || null;
}

function agyAccountSortRank(account) {
  if (!account) return 0;
  const lower = account.toLowerCase();
  if (lower === "main" || lower === "default") return 0;
  if (lower === "sub") return 1;
  const subNum = /^sub(\d+)$/.exec(lower);
  if (subNum) return Number(subNum[1]);
  return 1000;
}

export function accountLaneSuffix(id) {
  if (typeof id !== "string") return undefined;
  return ACCOUNT_LANE_SUFFIXES.find((suffix) => id.endsWith(suffix));
}

export function productCatalogBaseId(id) {
  const suffix = accountLaneSuffix(id);
  return suffix ? id.slice(0, -suffix.length) : id;
}

function catalogOrderIds(order) {
  return order.flatMap((id) => [id, ...ACCOUNT_LANE_SUFFIXES.map((suffix) => `${id}${suffix}`)]);
}

export function catalogSlugs() {
  return PRODUCT_PROVIDER_ORDER.flatMap((provider) =>
    (PRODUCT_MODEL_ORDER[provider] ?? []).map((id) => `${provider}/${id}`),
  );
}

export function isProductCatalogRow(item) {
  if (item == null || item.provider === "openai") return false;
  if (item.provider === "agy") {
    const { account, model } = parseAgyCatalogId(item.id);
    if (account !== null && !AGY_ACCOUNT_SEGMENT.test(account)) return false;
    const order = PRODUCT_MODEL_ORDER.agy ?? [];
    return order.includes(model) || (Boolean(item.agyAccount) && isSupportedAgyModel(model));
  }
  const order = PRODUCT_MODEL_ORDER[item.provider] ?? [];
  return order.includes(item.id) || order.includes(productCatalogBaseId(item.id));
}

export function isProductCatalogSlug(model) {
  if (typeof model !== "string") return false;
  const identity = productCatalogIdentity(model);
  if (catalogSlugs().includes(identity)) return true;
  if (identity.startsWith("agy/")) {
    return isProductCatalogRow({ provider: "agy", id: identity.slice(4) });
  }
  if (!accountLaneSuffix(identity)) return false;
  return catalogSlugs().includes(productCatalogBaseId(identity));
}

/**
 * A row the user registered in `providers.customModels`. Its id cannot be in PRODUCT_MODEL_ORDER,
 * so every surface admits it by the mark `cloneModelRow` leaves on the registry row.
 */
export function isCustomModelRow(item) {
  return item?.customModel === true || item?.model?.customModel === true;
}

export function admitProductCatalogItems(models, options = {}) {
  const seen = new Set();
  const admitted = [];
  for (const item of models) {
    if (item?.provider === "openai") continue;
    const slug = typeof item?.provider === "string" && typeof item.id === "string" ? `${item.provider}/${item.id}` : "";
    const presented = slug.length > 0 ? productCatalogIdentity(slug) : "";
    const catalogHit = presented.length > 0 && (
      (item.provider === "agy" && isProductCatalogRow(item)) ||
      (isProductCatalogSlug(presented) && productCatalogAliases(presented).includes(slug))
    );
    if (!catalogHit && !isCustomModelRow(item) && !options.keep?.(item)) continue;
    const row = catalogHit && presented !== slug
      ? { ...item, id: presented.slice(item.provider.length + 1) }
      : item;
    const key = `${row.provider}/${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    admitted.push(row);
  }
  return admitted;
}

export function sortProductCatalogItems(models) {
  return [...models].sort((a, b) => {
    const rankForAccount = (item) =>
      item?.provider === "agy" ? Number(!isPrimaryAgyCatalogItem(item)) : Number(Boolean(accountLaneSuffix(item?.id)));
    const accountRank = rankForAccount(a) - rankForAccount(b);
    if (accountRank !== 0) return accountRank;
    const providerRank = rankedIndex(PRODUCT_PROVIDER_ORDER, a.provider) - rankedIndex(PRODUCT_PROVIDER_ORDER, b.provider);
    if (providerRank !== 0) return providerRank;
    const providerCompare = a.provider.localeCompare(b.provider);
    if (providerCompare !== 0) return providerCompare;
    if (a.provider === "agy") {
      const parsedA = parseAgyCatalogId(a.id);
      const parsedB = parseAgyCatalogId(b.id);
      const order = PRODUCT_MODEL_ORDER.agy ?? [];
      const modelRank = rankedIndex(order, parsedA.model) - rankedIndex(order, parsedB.model);
      if (modelRank !== 0) return modelRank;
      const laneRank = agyAccountSortRank(parsedA.account) - agyAccountSortRank(parsedB.account);
      if (laneRank !== 0) return laneRank;
      return a.id.localeCompare(b.id);
    }
    const order = PRODUCT_MODEL_ORDER[a.provider] ?? [];
    const ranked = catalogOrderIds(order);
    const modelRank = rankedIndex(ranked, a.id) - rankedIndex(ranked, b.id);
    return modelRank !== 0 ? modelRank : a.id.localeCompare(b.id);
  });
}

export function productCatalogLabel(item) {
  if (item?.provider === "agy") {
    const { model } = parseAgyCatalogId(item.id);
    const base = AGY_MODEL_LABELS[model.toLowerCase()] ?? shortModelLabel(model);
    const tag = agyAccountLabelOf(item);
    return tag ? `${base} [${tag}]` : base;
  }
  const slug = typeof item?.provider === "string" && typeof item?.id === "string" ? `${item.provider}/${item.id}` : "";
  if (isCustomModelRow(item) && (!slug || !isProductCatalogSlug(slug))) {
    const name = item.name ?? item.model?.name;
    if (name && name !== item.id) return name;
  }
  const lane = accountLaneSuffix(item.id);
  if (lane) {
    return `${productCatalogLabel({ ...item, id: productCatalogBaseId(item.id) })} [${lane.slice(1)}]`;
  }
  // Lane suffixes that the short label drops on purpose: the footer renders them as separate
  // badges, but the picker has no badge column, so these rows would otherwise be
  // indistinguishable from their plain siblings.
  if (item.provider === "cursor" && item.id === CURSOR_GROK_BASE_ID) return `${shortModelLabel(item.id)} fast`;
  if (item.id === "gemini-3.8-flash") return `${shortModelLabel(item.id)} Flash`;
  return shortModelLabel(item.id);
}

export function productCatalogIdentity(model) {
  return PRESENTED_BY_ALIAS.get(model) ?? model;
}

export function productCatalogAliases(model) {
  const presented = productCatalogIdentity(model);
  return ALIASES_BY_PRESENTED[presented] ?? [presented];
}

export function launchProductModel(model) {
  return LAUNCH_BY_PRESENTED[productCatalogIdentity(model)] ?? model;
}

export function availableProductModelIds(entries) {
  const raw = new Set();
  const customIds = new Set();
  for (const entry of entries ?? []) {
    if (typeof entry?.provider === "string" && typeof entry.id === "string") {
      const slug = `${entry.provider}/${entry.id}`;
      raw.add(slug);
      if (isCustomModelRow(entry) && !isProductCatalogSlug(slug)) customIds.add(slug);
    }
  }
  const ids = [];
  const accountIds = [];
  for (const slug of catalogSlugs()) {
    if (productCatalogAliases(slug).some((alias) => raw.has(alias))) ids.push(slug);
    for (const suffix of ACCOUNT_LANE_SUFFIXES) {
      if (raw.has(`${slug}${suffix}`)) accountIds.push(`${slug}${suffix}`);
    }
  }
  return [...ids, ...customIds, ...accountIds];
}

export function expandProductCatalogVisibility(visible) {
  const next = new Set(visible);
  for (const slug of catalogSlugs()) {
    const aliases = productCatalogAliases(slug);
    if (!aliases.some((alias) => visible.has(alias))) continue;
    next.add(slug);
    for (const alias of aliases) next.add(alias);
  }
  return next;
}
