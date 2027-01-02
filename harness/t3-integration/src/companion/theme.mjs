import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const RUBATO_THEME_IDS = Object.freeze([
  'ocean', 'ink', 'ocean-reverse', 'nocturne', 'manuscript', 'studio', 'dusk', 'moss', 'garnet',
]);
export const RUBATO_THEME_APPEARANCES = Object.freeze(['light', 'dark', 'system']);
export const RUBATO_THEME_OVERRIDE_TOKENS = Object.freeze([
  'canvas', 'chrome', 'surface', 'surfaceRaised', 'surfaceOverlay',
  'text', 'textMuted', 'border', 'input', 'focus',
  'accent', 'accentForeground', 'accentSurface', 'accentSurfaceForeground',
  'secondary', 'secondaryForeground', 'muted', 'mutedForeground',
  'sidebar', 'sidebarForeground', 'sidebarMutedForeground', 'sidebarBorder',
  'messageSurface', 'messageForeground',
  'codeBackground', 'codeForeground',
]);

const THEME_ID_SET = new Set(RUBATO_THEME_IDS);
const APPEARANCE_SET = new Set(RUBATO_THEME_APPEARANCES);
const TOKEN_SET = new Set(RUBATO_THEME_OVERRIDE_TOKENS);
const CUSTOM_CSS_MAX_BYTES = 32 * 1024;
const HISTORY_LIMIT = 10;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color|color-mix)\([^;{}<>\\"'`]+\)|var\(--[\w-]+(?:\s*,[^;{}<>\\"'`]+)?\)|transparent|currentcolor|[a-z]{3,24})$/i;
const UNSAFE_CSS_RE = /[;{}<>\\]|<\/\s*style|@import\b|@font-face\b|\b(?:url|image-set|cross-fade|src|element)\s*\(/i;
const FORBIDDEN_CUSTOM_CSS_RE = /\0|<\/\s*style|\\|@import\b|@font-face\b|\b(?:url|image-set|cross-fade|src|element)\s*\(/i;
const ICON_EXT_RE = /\.(?:png|webp|jpe?g|svg|gif|avif|ico)$/i;

function hasBalancedOuterParens(value) {
  const openIdx = value.indexOf('(');
  if (openIdx < 0 || !value.endsWith(')')) return false;
  let depth = 0;
  for (let i = openIdx; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && i < value.length - 1) return false;
    }
  }
  return depth === 0;
}

function fail(message) {
  return Object.assign(new Error(message), { status: 400, code: 'ERR_INVALID_THEME' });
}

export function themeFilePath(env = process.env) {
  const root = env.RUBATO_HOME?.trim()
    || path.join(env.HOME || env.USERPROFILE || homedir(), '.rubato');
  return path.join(root, 'theme.json');
}

function normalizeColor(raw, field, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg);
  };
  if (typeof raw !== 'string') return reject(`${field} must be a CSS color string or null`);
  const value = raw.trim();
  if (!value) return null;
  if (value.length > 128 || CTRL_RE.test(value) || UNSAFE_CSS_RE.test(value)) {
    return reject(`${field} contains unsafe or invalid CSS`);
  }
  if (!COLOR_RE.test(value) || ICON_EXT_RE.test(value) || (value.includes('(') && !hasBalancedOuterParens(value))) {
    return reject(`${field} must be a valid CSS color`);
  }
  return value;
}

function normalizeCustomCss(raw, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg);
  };
  if (typeof raw !== 'string') return reject('customCss must be a string or null');
  if (FORBIDDEN_CUSTOM_CSS_RE.test(raw)) return reject('customCss contains forbidden sequence');
  if (!raw.trim()) return null;
  if (Buffer.byteLength(raw, 'utf8') > CUSTOM_CSS_MAX_BYTES) {
    return reject(`customCss exceeds ${CUSTOM_CSS_MAX_BYTES} byte limit`);
  }
  return raw;
}

function normalizeOverrides(raw, base = {}, { lenient = false } = {}) {
  if (raw === null) return {};
  const reject = (msg) => {
    if (lenient) return { ...base };
    throw fail(msg);
  };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return reject('overrides must be an object mapping theme token names to CSS colors, or null');
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) return {};
  const next = { ...base };
  for (const [key, val] of entries) {
    if (!TOKEN_SET.has(key)) {
      if (lenient) continue;
      throw fail(`Unknown theme override token "${key}"`);
    }
    const color = normalizeColor(val, `overrides.${key}`, { lenient });
    if (color === null) delete next[key];
    else next[key] = color;
  }
  return next;
}

function normalizeSnapshot(raw, { lenient = false } = {}) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  let themeId = null;
  if (obj.themeId !== undefined && obj.themeId !== null && obj.themeId !== '') {
    if (typeof obj.themeId === 'string' && THEME_ID_SET.has(obj.themeId)) themeId = obj.themeId;
    else if (!lenient) throw fail(`themeId must be one of ${RUBATO_THEME_IDS.join(', ')} or null`);
  }
  let appearance = null;
  if (obj.appearance !== undefined && obj.appearance !== null && obj.appearance !== '') {
    if (typeof obj.appearance === 'string' && APPEARANCE_SET.has(obj.appearance)) appearance = obj.appearance;
    else if (!lenient) throw fail(`appearance must be one of ${RUBATO_THEME_APPEARANCES.join(', ')} or null`);
  }
  const overrides = obj.overrides !== undefined && obj.overrides !== null
    ? normalizeOverrides(obj.overrides, {}, { lenient })
    : {};
  const customCss = obj.customCss !== undefined && obj.customCss !== null
    ? normalizeCustomCss(obj.customCss, { lenient })
    : null;
  return {
    themeId,
    appearance,
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
    ...(customCss !== null ? { customCss } : {}),
  };
}

function emptyState() {
  return { themeId: null, appearance: null, overrides: {}, customCss: null, updatedAt: null, history: [] };
}

function cloneSnap(state) {
  return {
    themeId: state.themeId ?? null,
    appearance: state.appearance ?? null,
    ...(state.overrides && Object.keys(state.overrides).length > 0 ? { overrides: { ...state.overrides } } : {}),
    ...(state.customCss ? { customCss: state.customCss } : {}),
  };
}

function readThemeState(env) {
  try {
    const raw = JSON.parse(readFileSync(themeFilePath(env), 'utf8'));
    const snap = normalizeSnapshot(raw, { lenient: true });
    const history = Array.isArray(raw?.history)
      ? raw.history
        .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
        .map((e) => normalizeSnapshot(e, { lenient: true }))
        .slice(-HISTORY_LIMIT)
      : [];
    return {
      themeId: snap.themeId,
      appearance: snap.appearance,
      overrides: snap.overrides ?? {},
      customCss: snap.customCss ?? null,
      updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
      history,
    };
  } catch {
    return emptyState();
  }
}

function writeThemeState(env, state) {
  const file = themeFilePath(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const payload = {
    version: 1,
    ...cloneSnap(state),
    updatedAt: state.updatedAt,
    ...(state.history.length > 0 ? { history: state.history.slice(-HISTORY_LIMIT).map(cloneSnap) } : {}),
  };
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  try { renameSync(tmp, file); } catch (err) { try { rmSync(tmp, { force: true }); } catch {} throw err; }
}

function publicTheme(state) {
  const hasOverrides = state.overrides && Object.keys(state.overrides).length > 0;
  const hasCustom = state.themeId !== null || state.appearance !== null || hasOverrides || state.customCss !== null;
  return {
    themeId: state.themeId ?? null,
    appearance: state.appearance ?? null,
    ...(hasOverrides ? { overrides: { ...state.overrides } } : {}),
    ...(state.customCss ? { customCss: state.customCss } : {}),
    updatedAt: state.updatedAt ?? null,
    canUndo: state.history.length > 0 || hasCustom,
  };
}

export function themeChoices() {
  return {
    themeIds: [...RUBATO_THEME_IDS],
    appearances: [...RUBATO_THEME_APPEARANCES],
    overrideTokens: [...RUBATO_THEME_OVERRIDE_TOKENS],
  };
}

export function manageAppTheme(env = process.env, input = {}) {
  const action = typeof input?.action === 'string' && input.action.trim() ? input.action.trim() : 'get';
  const state = readThemeState(env);
  if (action === 'get') {
    return { theme: publicTheme(state), choices: themeChoices() };
  }
  if (action === 'set') {
    const { themeId, appearance, overrides, customCss } = input ?? {};
    if (themeId === undefined && appearance === undefined && overrides === undefined && customCss === undefined) {
      throw fail('set requires at least one of themeId, appearance, overrides, or customCss');
    }
    let nextThemeId = state.themeId;
    if (themeId !== undefined) {
      if (themeId === null || themeId === '') nextThemeId = null;
      else if (typeof themeId === 'string' && THEME_ID_SET.has(themeId)) nextThemeId = themeId;
      else throw fail(`themeId must be one of ${RUBATO_THEME_IDS.join(', ')} or null`);
    }
    let nextAppearance = state.appearance;
    if (appearance !== undefined) {
      if (appearance === null || appearance === '') nextAppearance = null;
      else if (typeof appearance === 'string' && APPEARANCE_SET.has(appearance)) nextAppearance = appearance;
      else throw fail(`appearance must be one of ${RUBATO_THEME_APPEARANCES.join(', ')} or null`);
    }
    const nextOverrides = overrides === undefined ? { ...state.overrides } : normalizeOverrides(overrides, state.overrides);
    const nextCustomCss = customCss === undefined ? state.customCss : normalizeCustomCss(customCss);
    const prevSnap = cloneSnap(state);
    const nextSnap = cloneSnap({ themeId: nextThemeId, appearance: nextAppearance, overrides: nextOverrides, customCss: nextCustomCss });
    const nextHistory = state.history.map(cloneSnap);
    if (JSON.stringify(prevSnap) !== JSON.stringify(nextSnap)) {
      nextHistory.push(prevSnap);
      if (nextHistory.length > HISTORY_LIMIT) nextHistory.splice(0, nextHistory.length - HISTORY_LIMIT);
    }
    const next = {
      themeId: nextThemeId,
      appearance: nextAppearance,
      overrides: nextOverrides,
      customCss: nextCustomCss,
      updatedAt: new Date().toISOString(),
      history: nextHistory,
    };
    writeThemeState(env, next);
    return { theme: publicTheme(next) };
  }
  if (action === 'undo') {
    if (input?.reset !== undefined && typeof input.reset !== 'boolean') {
      throw fail('undo reset must be a boolean');
    }
    let next = state;
    if (input?.reset === true) {
      next = { themeId: null, appearance: null, overrides: {}, customCss: null, updatedAt: new Date().toISOString(), history: state.history };
      writeThemeState(env, next);
    } else if (state.history.length > 0) {
      const restored = cloneSnap(state.history.at(-1));
      next = {
        themeId: restored.themeId,
        appearance: restored.appearance,
        overrides: restored.overrides ?? {},
        customCss: restored.customCss ?? null,
        updatedAt: new Date().toISOString(),
        history: state.history.slice(0, -1),
      };
      writeThemeState(env, next);
    } else if (state.themeId !== null || state.appearance !== null || Object.keys(state.overrides).length > 0 || state.customCss !== null) {
      next = { themeId: null, appearance: null, overrides: {}, customCss: null, updatedAt: new Date().toISOString(), history: [] };
      writeThemeState(env, next);
    }
    return { theme: publicTheme(next) };
  }
  if (action === 'reset') {
    const next = { themeId: null, appearance: null, overrides: {}, customCss: null, updatedAt: new Date().toISOString(), history: [] };
    writeThemeState(env, next);
    return { theme: publicTheme(next) };
  }
  throw fail(`Unknown theme action "${action}"`);
}
