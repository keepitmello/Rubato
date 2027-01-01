/** Authenticated POST /rubato/companion/apps. App ids are local to one room. */
export interface CompanionApp {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string;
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

export type CompanionRoomItemKind = "app" | "widget";
export type CompanionRoomView = "chat" | "room";

export interface CompanionRoomItem {
  readonly id: string;
  readonly kind: "app" | "widget";
  readonly appId: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly title?: string;
}

export interface CompanionRoomState {
  readonly dock: readonly string[];
  readonly items: readonly CompanionRoomItem[];
  readonly shellAppId: string | null;
  readonly defaultView: "chat" | "room";
  readonly canUndo: boolean;
}

export interface CompanionRoomPatch {
  readonly dock?: readonly string[] | null;
  readonly items?: readonly CompanionRoomItem[] | null;
  readonly shellAppId?: string | null;
  readonly defaultView?: "chat" | "room" | null;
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
