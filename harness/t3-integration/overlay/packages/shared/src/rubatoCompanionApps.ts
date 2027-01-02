/** Authenticated POST /rubato/companion/apps. App ids are local to one room. */
export interface CompanionApp {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string;
  iconUrl?: string;
  mode: "static" | "server" | "url";
  permissions: string[];
  source?: string | Record<string, unknown>;
  pinned: boolean;
  lastOpenedAt: string | null;
  status: "ready" | "starting" | "running" | "stopped" | "error";
  error?: string;
}

export type CompanionTabKind = "chat" | "apps" | "app";

export interface CompanionTab {
  readonly id: string;
  readonly kind: CompanionTabKind;
  readonly label: string;
  readonly appId?: string;
  readonly icon?: string;
}

export const COMPANION_ROOM_BUILTIN_WIDGETS = ["clock", "calendar", "tasks", "records"] as const;
export type CompanionRoomBuiltinWidget = (typeof COMPANION_ROOM_BUILTIN_WIDGETS)[number];
export type CompanionRoomItemKind = "app" | "widget" | "builtin";
export type CompanionRoomView = "chat" | "room";

export interface CompanionRoomItem {
  readonly id: string;
  readonly kind: CompanionRoomItemKind;
  /** App slug for kind "app" | "widget", or built-in widget id for kind "builtin". */
  readonly appId: string;
  /** Present when kind === "builtin". */
  readonly builtin?: CompanionRoomBuiltinWidget;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly title?: string;
}

export interface CompanionRoomPortal {
  readonly title?: string;
  readonly subtitle?: string;
  readonly icon?: string;
  readonly iconUrl?: string;
  readonly background?: string;
  readonly backgroundUrl?: string;
  readonly showPreview?: boolean;
  readonly customCss?: string;
}

export interface CompanionRoomPortalPatch {
  readonly title?: string | null;
  readonly subtitle?: string | null;
  readonly icon?: string | null;
  readonly background?: string | null;
  readonly showPreview?: boolean | null;
  readonly customCss?: string | null;
}

export interface CompanionChatTheme {
  readonly wallpaper?: string;
  readonly wallpaperUrl?: string;
  readonly sentBubble?: string;
  readonly sentBubbleText?: string;
  readonly receivedBubble?: string;
  readonly receivedBubbleText?: string;
  readonly accent?: string;
}

export interface CompanionChatThemePatch {
  readonly wallpaper?: string | null;
  readonly sentBubble?: string | null;
  readonly sentBubbleText?: string | null;
  readonly receivedBubble?: string | null;
  readonly receivedBubbleText?: string | null;
  readonly accent?: string | null;
}

export const RUBATO_THEME_IDS = [
  "ocean", "ink", "ocean-reverse", "nocturne", "manuscript", "studio", "dusk", "moss", "garnet",
] as const;
export type RubatoThemeId = (typeof RUBATO_THEME_IDS)[number];
export const RUBATO_THEME_APPEARANCES = ["light", "dark", "system"] as const;
export type RubatoThemeAppearance = (typeof RUBATO_THEME_APPEARANCES)[number];
export const RUBATO_THEME_OVERRIDE_TOKENS = [
  "canvas", "chrome", "surface", "surfaceRaised", "surfaceOverlay",
  "text", "textMuted", "border", "input", "focus",
  "accent", "accentForeground", "accentSurface", "accentSurfaceForeground",
  "secondary", "secondaryForeground", "muted", "mutedForeground",
  "sidebar", "sidebarForeground", "sidebarMutedForeground", "sidebarBorder",
  "messageSurface", "messageForeground",
  "codeBackground", "codeForeground",
] as const;
export type RubatoThemeOverrideToken = (typeof RUBATO_THEME_OVERRIDE_TOKENS)[number];

export interface RubatoAppThemeState {
  readonly themeId: RubatoThemeId | null;
  readonly appearance: RubatoThemeAppearance | null;
  readonly overrides?: Partial<Record<RubatoThemeOverrideToken, string>>;
  readonly customCss?: string | null;
  readonly updatedAt: string | null;
  readonly canUndo: boolean;
}

export interface RubatoAppThemePatch {
  readonly themeId?: RubatoThemeId | null;
  readonly appearance?: RubatoThemeAppearance | null;
  readonly overrides?: Partial<Record<RubatoThemeOverrideToken, string | null>> | null;
  readonly customCss?: string | null;
}

export function isBuiltinRoomWidget(value: unknown): value is CompanionRoomBuiltinWidget {
  return (
    typeof value === "string" &&
    (COMPANION_ROOM_BUILTIN_WIDGETS as readonly string[]).includes(value)
  );
}

export const DEFAULT_ROOM_BUILTIN_ITEMS: readonly CompanionRoomItem[] = Object.freeze([
  Object.freeze({ id: "builtin-clock", kind: "builtin", appId: "clock", builtin: "clock", x: 0, y: 0, w: 3, h: 2 }),
  Object.freeze({ id: "builtin-calendar", kind: "builtin", appId: "calendar", builtin: "calendar", x: 3, y: 0, w: 3, h: 2 }),
  Object.freeze({ id: "builtin-tasks", kind: "builtin", appId: "tasks", builtin: "tasks", x: 6, y: 0, w: 6, h: 2 }),
  Object.freeze({ id: "builtin-records", kind: "builtin", appId: "records", builtin: "records", x: 0, y: 2, w: 6, h: 2 }),
]);

export interface CompanionRoomState {
  readonly dock: readonly string[];
  readonly items: readonly CompanionRoomItem[];
  /** True once room.items has been explicitly saved (distinguishes intentional items: [] from uncustomized defaults). */
  readonly itemsCustomized?: boolean;
  readonly shellAppId: string | null;
  readonly defaultView: "chat" | "room";
  readonly wallpaper?: string | null;
  readonly wallpaperUrl?: string | null;
  readonly customCss?: string | null;
  readonly portal?: CompanionRoomPortal | null;
  readonly chatTheme?: CompanionChatTheme | null;
  readonly canUndo: boolean;
}

export interface CompanionRoomPatch {
  readonly dock?: readonly string[] | null;
  readonly items?: readonly CompanionRoomItem[] | null;
  readonly shellAppId?: string | null;
  readonly defaultView?: "chat" | "room" | null;
  readonly wallpaper?: string | null;
  readonly customCss?: string | null;
  readonly portal?: CompanionRoomPortalPatch | null;
  readonly chatTheme?: CompanionChatThemePatch | null;
}

export interface CompanionRoomResult {
  readonly room: CompanionRoomState;
}

export interface CompanionAppUrlResult {
  readonly app: CompanionApp;
  readonly url: string;
  readonly path?: string;
}

export interface CompanionTabsResult {
  readonly tabs: CompanionTab[];
  readonly defaultTab: string;
}

export interface CompanionAppsListResult {
  readonly apps: CompanionApp[];
  readonly room: CompanionRoomState;
  readonly tabs?: CompanionTab[];
  readonly defaultTab?: string;
}

export interface CompanionAppOpenParams {
  readonly appId: string;
  readonly mode?: "split" | "tab" | "fullscreen";
}

export interface CompanionAppTheme {
  mode: "light" | "dark";
  palette: string;
  locale: string;
  colors: Record<string, string>;
}

export interface CompanionAppRequest {
  type: "rubato-app";
  id: string;
  method: string;
  params: Record<string, unknown>;
}

export type CompanionAppResponse =
  | { type: "rubato-result"; id: string; result?: unknown; error?: string }
  | { type: "rubato-theme"; theme: CompanionAppTheme };

// Only a standalone line in a companion reply is a card. Leave examples in code blocks alone.
const marker = /^\[\[rubato-app:([a-z0-9][a-z0-9-]{0,63})\]\]$/;
const standaloneMarker = /^[ \t]*(\[\[rubato-app:[a-z0-9][a-z0-9-]{0,63}\]\])[ \t]*$/;
const fenceOpen = /^[ \t]*(`{3,}|~{3,})/;

export function appLaunchId(text: string): string | null {
  return marker.exec(text.trim())?.[1] ?? null;
}

export function appReplyParts(text: string): string[] {
  if (!text.includes("[[rubato-app:")) return [text];
  const lines = text.split(/\r?\n/);
  const parts: string[] = [];
  let buf: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let found = false;
  const flush = () => {
    const chunk = buf.join("\n").trim();
    if (chunk) parts.push(chunk);
    buf = [];
  };
  for (const line of lines) {
    if (fenceChar) {
      buf.push(line);
      const trimmed = line.trim();
      if (trimmed.length >= fenceLen && [...trimmed].every(ch => ch === fenceChar)) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const open = fenceOpen.exec(line);
    if (open) {
      const seq = open[1]!;
      const rest = line.slice(open[0].length);
      if (seq[0] === "~" || !rest.includes("`")) {
        fenceChar = seq[0] as "`" | "~";
        fenceLen = seq.length;
        buf.push(line);
        continue;
      }
    }
    const match = standaloneMarker.exec(line);
    if (match) {
      found = true;
      flush();
      parts.push(match[1]!);
    } else {
      buf.push(line);
    }
  }
  flush();
  return found ? parts : [text];
}

const icons: Record<string, string> = {
  map: "🗺️", "map-pin": "📍", pin: "📍", location: "📍", places: "📍",
  book: "📖", diary: "📓", journal: "📓", notebook: "📓",
  calendar: "📅", schedule: "📅", clock: "⏰", timer: "⏱️",
  notes: "📝", note: "📝", edit: "✏️", todo: "✅", checklist: "✅", tasks: "✅",
  chart: "📊", dashboard: "📊", analytics: "📈", finance: "💰", budget: "💰",
  music: "🎵", audio: "🎧", video: "🎬", camera: "📷", photo: "🖼️", gallery: "🖼️",
  folder: "📁", files: "📁", search: "🔍", globe: "🌐", web: "🌐", link: "🔗",
  star: "⭐", heart: "❤️", home: "🏠", coffee: "☕", food: "🍽️", utensils: "🍽️",
  weather: "🌤️", sun: "☀️", moon: "🌙", sparkles: "✨", bolt: "⚡", zap: "⚡",
  terminal: "💻", code: "💻", wrench: "🔧", settings: "⚙️", inbox: "📥", mail: "✉️", chat: "💬",
};
export function appGlyph(icon = ""): string | undefined {
  const trimmed = icon.trim();
  if (!trimmed) return undefined;
  const key = trimmed.toLowerCase();
  if (Object.hasOwn(icons, key)) return icons[key];
  if (trimmed.length <= 12 && /\p{Extended_Pictographic}/u.test(trimmed)) return trimmed;
  if (trimmed.length <= 4 && /^[\p{So}\p{Sm}\uFE0E\uFE0F]+$/u.test(trimmed)) return trimmed;
  return undefined;
}

// One vector vocabulary for SVG on desktop and react-native-svg on phones.
// Legacy glyphs are lookup keys only; never put manifest values into icon text or path data.
const appVectors = [
  ["🗺📍🌐", "M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z M9 3v15 M15 6v15"],
  ["🎯✅⏱⏰", "M21 12a9 9 0 1 1-4-7.5 M8 11l4 4 9-10"],
  ["📖📓", "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14"],
  ["📊📈💰", "M4 20v-7h3v7z M10.5 20V4h3v16z M17 20V9h3v11z"],
  [
    "🎧🎵♪♫",
    "M9 17V6l11-3v12 M9 9l11-3 M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0 M20 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0",
  ],
  ["📝✏", "M11 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-5 M9 15l1-4 9-9 3 3-9 9z"],
  [
    "🌤⛅☀🌙",
    "M4 12a4 4 0 0 1 6-6 M8 2V1 M2 8H1 M3 3l1 1 M8 20a4 4 0 1 1 1-8 5 5 0 0 1 10 1 3.5 3.5 0 0 1 0 7z",
  ],
  ["🌱🌿🍃", "M12 21v-4q0-8-10-8 0 8 10 8 M12 17v-4Q12 3 22 3q0 10-10 10"],
  ["📅", "M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4 M8 15h3"],
  ["📷🖼🎬", "M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0"],
  ["💻", "M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18"],
  ["⭐★✨", "M12 2l3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1z"],
  ["📁📥", "M2 5h8l2 3h10v12H2z M2 11h20"],
  ["💬✉", "M3 4h18v14H9l-6 4z M7 9h10 M7 13h6"],
  ["☕🍽", "M3 6h14v6a7 7 0 0 1-14 0z M17 7h2a3 3 0 0 1 0 6h-2 M3 22h15"],
  ["❤", "M12 21L3 12C-2 5 7 0 12 7c5-7 14-2 9 5z"],
  ["🏠", "M2 11l10-9 10 9 M5 9v12h5v-7h4v7h5V9"],
] as const;

const vectorAliases: Record<string, string> = {
  routine: "todo",
  target: "todo",
  sprout: "🌱",
  plant: "🌱",
  headphones: "music",
  "book-open": "book",
  "cloud-sun": "weather",
  "chart-column": "chart",
};
export function appVector(icon = "") {
  const key = icon.trim().toLowerCase();
  const glyph = Array.from(
    appGlyph(Object.hasOwn(vectorAliases, key) ? vectorAliases[key] : key) ?? "",
  )[0];
  const index = appVectors.findIndex(([keys]) => glyph && keys.includes(glyph));
  return {
    path: appVectors[index]?.[1] ?? "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M17.5 14v7 M14 17.5h7",
    tone: index < 0 ? 0 : index % 8,
  };
}

export interface NativeGradientStop {
  readonly color: string;
  readonly offset?: string;
}

export interface NativeWallpaperGradient {
  readonly kind: "linear" | "radial";
  readonly angleDeg: number;
  readonly stops: readonly NativeGradientStop[];
}

export type ParsedRoomWallpaper =
  | { readonly kind: "asset"; readonly path: string }
  | { readonly kind: "url"; readonly url: string }
  | {
      readonly kind: "css";
      readonly value: string;
      readonly nativeColor?: string;
      readonly nativeGradient?: NativeWallpaperGradient;
    };

export type ParsedPortalIcon =
  | { readonly kind: "asset"; readonly path: string }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "key"; readonly key: string };

const PORTAL_ICON_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const WALLPAPER_GRADIENT_START_RE = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i;
const WALLPAPER_GRADIENT_RE =
  /^(?:repeating-)?(?:linear|radial|conic)-gradient\([^;{}<>\\"'`]+\)$/i;
const WALLPAPER_COLOR_RE =
  /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color|color-mix)\([^;{}<>\\"'`]+\)|var\(--[\w-]+(?:\s*,[^;{}<>\\"'`]+)?\)|transparent|currentcolor|[a-z]{3,24})$/i;
const NATIVE_COLOR_RE =
  /^(?:#[0-9a-f]{3,8}|rgba?\([^;{}]+\)|hsla?\([^;{}]+\)|transparent|[a-z]{3,24})$/i;
const WALLPAPER_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|svg|ico)$/i;
const UNSAFE_WALLPAPER_CSS_RE =
  /[;{}<>\\]|<\/\s*style|@import\b|@font-face\b|\b(?:url|image-set|cross-fade|src|element)\s*\(/i;
const FORBIDDEN_SCOPED_CSS_RE =
  /\0|@import\b|@font-face\b|\b(?:url|image-set|cross-fade|src|element)\s*\(/i;

function hasBalancedOuterParens(value: string): boolean {
  const openIdx = value.indexOf("(");
  if (openIdx < 0 || !value.endsWith(")")) return false;
  let depth = 0;
  for (let i = openIdx; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && i < value.length - 1) return false;
    }
  }
  return depth === 0;
}

function splitCssArgs(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = inner.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseNativeGradient(css: string): NativeWallpaperGradient | undefined {
  const match = /^(linear|radial)-gradient\(([\s\S]+)\)$/i.exec(css);
  if (!match) return undefined;
  const kind = match[1]!.toLowerCase() as "linear" | "radial";
  const args = splitCssArgs(match[2]!);
  if (args.length < 2) return undefined;
  let angleDeg = 180;
  let startIndex = 0;
  if (kind === "linear") {
    const first = args[0]!;
    const deg = /^(-?\d+(?:\.\d+)?)deg$/i.exec(first);
    if (deg) {
      angleDeg = Number(deg[1]);
      startIndex = 1;
    } else if (/^to\s+/i.test(first)) {
      const dir = first.toLowerCase().replace(/\s+/g, " ");
      if (dir === "to top") angleDeg = 0;
      else if (dir === "to right") angleDeg = 90;
      else if (dir === "to bottom") angleDeg = 180;
      else if (dir === "to left") angleDeg = 270;
      else if (dir === "to top right" || dir === "to right top") angleDeg = 45;
      else if (dir === "to bottom right" || dir === "to right bottom") angleDeg = 135;
      else if (dir === "to bottom left" || dir === "to left bottom") angleDeg = 225;
      else if (dir === "to top left" || dir === "to left top") angleDeg = 315;
      startIndex = 1;
    }
  } else if (args[0] && /^(?:circle|ellipse|closest|farthest|at\s)/i.test(args[0])) {
    startIndex = 1;
  }
  const stops: NativeGradientStop[] = [];
  for (let i = startIndex; i < args.length; i += 1) {
    const token = args[i]!;
    const stopMatch = /^((?:rgba?|hsla?)\([^)]+\)|#[0-9a-f]{3,8}|[a-z]{3,24})(?:\s+(\d+(?:\.\d+)?%))?$/i.exec(
      token,
    );
    if (!stopMatch) continue;
    stops.push({
      color: stopMatch[1]!,
      ...(stopMatch[2] ? { offset: stopMatch[2] } : {}),
    });
  }
  if (stops.length < 2) return undefined;
  return { kind, angleDeg, stops };
}

export function parseRoomWallpaper(raw: string | null | undefined): ParsedRoomWallpaper | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  if (/^https:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === "https:" && parsed.hostname) {
        return { kind: "url", url: parsed.toString() };
      }
    } catch {
      return null;
    }
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  if (WALLPAPER_GRADIENT_START_RE.test(value)) {
    if (
      !WALLPAPER_GRADIENT_RE.test(value) ||
      !hasBalancedOuterParens(value) ||
      UNSAFE_WALLPAPER_CSS_RE.test(value)
    ) {
      return null;
    }
    const nativeGradient = parseNativeGradient(value);
    return {
      kind: "css",
      value,
      ...(nativeGradient ? { nativeGradient } : {}),
    };
  }
  if (WALLPAPER_COLOR_RE.test(value) && !WALLPAPER_IMAGE_EXT_RE.test(value)) {
    if (
      UNSAFE_WALLPAPER_CSS_RE.test(value) ||
      (value.includes("(") && !hasBalancedOuterParens(value))
    ) {
      return null;
    }
    return {
      kind: "css",
      value,
      ...(NATIVE_COLOR_RE.test(value) ? { nativeColor: value } : {}),
    };
  }
  if (value.startsWith("/") || value.startsWith("\\") || /(^|[\\/])\.\.([\\/]|$)/.test(value)) {
    return null;
  }
  const normalized = value.replace(/^(?:\.\/)+/, "").replace(/\\/g, "/");
  if (!normalized || !WALLPAPER_IMAGE_EXT_RE.test(normalized)) return null;
  return { kind: "asset", path: normalized };
}

export function parsePortalIcon(raw: string | null | undefined): ParsedPortalIcon | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value) || /\p{Extended_Pictographic}/u.test(value)) {
    return null;
  }
  if (/^https:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === "https:" && parsed.hostname) {
        return { kind: "url", url: parsed.toString() };
      }
    } catch {
      return null;
    }
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  if (PORTAL_ICON_KEY_RE.test(value) && !WALLPAPER_IMAGE_EXT_RE.test(value)) {
    return { kind: "key", key: value.toLowerCase() };
  }
  if (value.startsWith("/") || value.startsWith("\\") || /(^|[\\/])\.\.([\\/]|$)/.test(value)) {
    return null;
  }
  const normalized = value.replace(/^(?:\.\/)+/, "").replace(/\\/g, "/");
  if (!normalized || !WALLPAPER_IMAGE_EXT_RE.test(normalized)) return null;
  return { kind: "asset", path: normalized };
}

export function roomWallpaperAssetPath(companionId: string, relativePath: string): string {
  return `/rubato/companion-apps/${encodeURIComponent(companionId)}/_asset?path=${encodeURIComponent(relativePath)}`;
}

function sanitizeScopedCssBody(input: string): string {
  if (input.includes("\0")) return "";
  const out: string[] = [];
  const stack: Array<"{" | "(" | "["> = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "/" && input[i + 1] === "*") {
      const end = input.indexOf("*/", i + 2);
      if (end >= 0) {
        out.push(input.slice(i, end + 2));
        i = end + 2;
      } else {
        out.push(input.slice(i), "*/");
        i = input.length;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out.push(quote);
      i += 1;
      let closed = false;
      while (i < input.length) {
        const c = input[i]!;
        if (c === "\\") {
          if (i + 1 >= input.length) {
            i += 1;
            break;
          }
          if (input[i + 1] === "\r" && input[i + 2] === "\n") {
            out.push("\\\r\n");
            i += 3;
            continue;
          }
          out.push("\\", input[i + 1]!);
          i += 2;
          continue;
        }
        if (c === quote) {
          out.push(quote);
          i += 1;
          closed = true;
          break;
        }
        if (c === "\n" || c === "\r" || c === "\f") {
          // Per CSS Syntax Level 3, an unescaped newline ends a string as <bad-string-token>.
          out.push(quote, c);
          i += 1;
          closed = true;
          break;
        }
        out.push(c);
        i += 1;
      }
      if (!closed) out.push(quote);
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        i += 1;
        continue;
      }
      const next = input[i + 1]!;
      if (next === "\n" || next === "\r" || next === "\f") {
        out.push(next);
        i += 2;
        continue;
      }
      if (/[0-9a-zA-Z@_-]/.test(next)) {
        return "";
      }
      out.push(" ");
      i += 2;
      continue;
    }
    if (ch === "{" || ch === "(" || ch === "[") {
      stack.push(ch);
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === "}" || ch === ")" || ch === "]") {
      const expected = ch === "}" ? "{" : ch === ")" ? "(" : "[";
      if (stack.at(-1) === expected) {
        stack.pop();
        out.push(ch);
      }
      i += 1;
      continue;
    }
    out.push(ch);
    i += 1;
  }
  while (stack.length > 0) {
    const open = stack.pop();
    out.push(open === "{" ? "}" : open === "(" ? ")" : "]");
  }
  // Neutralize </style AFTER delimiter balancing so dropped tokens cannot reconstruct it.
  const cleaned = out
    .join("")
    .replace(/<\/(?=\s*style)/gi, "< /")
    .trim();
  if (!cleaned || FORBIDDEN_SCOPED_CSS_RE.test(cleaned)) return "";
  return cleaned;
}

export function scopeRoomCss(
  css: string | null | undefined,
  selector = "[data-rubato-apps-canvas]",
): string {
  if (typeof css !== "string") return "";
  const trimmed = css.trim();
  if (!trimmed) return "";
  const body = sanitizeScopedCssBody(trimmed);
  if (!body) return "";
  return `@scope (${selector}) {\n${body}\n}`;
}

export function scopePortalCss(css: string | null | undefined): string {
  return scopeRoomCss(css, "[data-rubato-room-portal]");
}

export function sanitizeAppThemeCss(css: string | null | undefined): string {
  if (typeof css !== "string") return "";
  const trimmed = css.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("\\") || /<\/\s*style/i.test(trimmed)) {
    return "";
  }
  return sanitizeScopedCssBody(trimmed);
}
