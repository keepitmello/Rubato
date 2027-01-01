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
