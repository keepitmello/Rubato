/** Authenticated POST /rubato/companion/apps. App ids are local to one room. */
export interface CompanionApp {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string;
  mode: "static" | "server" | "url";
  permissions: string[];
  pinned: boolean;
  lastOpenedAt: string | null;
  status: "ready" | "starting" | "running" | "stopped" | "error";
  error?: string;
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
export function appLaunchId(text: string): string | null {
  return marker.exec(text.trim())?.[1] ?? null;
}

export function appReplyParts(text: string): string[] {
  if (!text.includes("[[rubato-app:") || /^\s*(?:```|~~~)/m.test(text)) return [text];
  return text.split(/^[ \t]*(\[\[rubato-app:[a-z0-9][a-z0-9-]{0,63}\]\])[ \t]*\r?$/m).map(part => part.trim()).filter(Boolean);
}

const icons: Record<string, string> = { map: "🗺️", book: "📖", calendar: "📅", notes: "📝" };
export function appGlyph(icon = ""): string | undefined {
  if (Object.hasOwn(icons, icon)) return icons[icon];
  return icon.length <= 12 && /\p{Extended_Pictographic}/u.test(icon) ? icon : undefined;
}
