/** The room polls only compact objects. The document and its choices travel on open. */
export interface PresentationCard {
  readonly key: string;
  readonly sessionId: string;
  readonly title: string;
  readonly takeaway: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly resolved: { readonly actionId: string; readonly at: number; readonly replyText: string } | null;
}

export interface PresentationAction {
  readonly id: string;
  readonly kind: "choose" | "open";
  readonly label: string;
  readonly primary?: boolean;
  readonly replyText?: string;
  readonly target?: string;
}

export interface Presentation extends PresentationCard {
  readonly html: string;
  readonly actions: readonly PresentationAction[];
}

export interface RoomReadState {
  readonly lastReadAt: number;
  readonly lastUserMessageAt: number;
  readonly unreadCount: number;
  /** Server snapshot time. Never advance past a delivery the device hasn't fetched. */
  readonly asOf: number;
}

export interface RoomDelivery extends RoomReadState {
  readonly presentations: readonly PresentationCard[];
}

interface PanelEntry {
  readonly sessionId: string;
  readonly title: string | null;
  readonly summary?: string | null;
}

export interface RoomPanel {
  readonly leads: readonly (PanelEntry & {
    readonly state: "running" | "asked" | "queued";
    readonly since: number | null;
  })[];
  readonly finished: readonly (PanelEntry & {
    readonly outcome: "completed" | "stopped" | "failed" | "lost";
    readonly at: number;
  })[];
}

export interface RoomTask extends PanelEntry {
  readonly summary: string | null;
  readonly at: number | null;
  readonly status: RoomPanel["leads"][number]["state"] | RoomPanel["finished"][number]["outcome"];
}

/** A resumed lead can also have older endings. One line per task, most recent first.
 * Keep yesterday's news off the composer; the desktop panel still holds its history. */
export function roomTasks(panel: RoomPanel, now: number): RoomTask[] {
  const latest = new Map<string, RoomTask>();
  for (const { sessionId, title, summary, at, outcome } of panel.finished) {
    if (now - at >= 86_400_000 || (latest.get(sessionId)?.at ?? -1) >= at) continue;
    latest.set(sessionId, { sessionId, title, summary: summary?.trim() || null, at, status: outcome });
  }
  for (const { sessionId, title, summary, since, state } of panel.leads) {
    latest.set(sessionId, { sessionId, title, summary: summary?.trim() || null, at: since, status: state });
  }
  return [...latest.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** Only an app-rendered Open button navigates. Never take URLs or choices from a WebView message. */
export function presentationUrl(target: string | undefined): string | null {
  if (!target || !/^https:\/\//i.test(target)) return null;
  try {
    const url = new URL(target);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

interface PresentationPalette {
  readonly dark: boolean;
  readonly background: string;
  readonly foreground: string;
  readonly card: string;
  readonly muted: string;
  readonly accent: string;
  readonly line: string;
  readonly raised: string;
  readonly onAccent: string;
}

/** Prepend the policy even for full HTML documents. The isolated renderer can run inline
 * interactions, but receives no app bridge, approval callback, network or form access. */
export function presentationDocument(html: string, palette: PresentationPalette, mobile = false): string {
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root{color-scheme:${palette.dark ? "dark" : "light"};
--bg:${palette.background};--paper:${palette.card};--ink:${palette.foreground};--muted:${palette.muted};
--accent:${palette.accent};--on-accent:${palette.onAccent};--line:${palette.line};--raised:${palette.raised};
--background:var(--bg);--foreground:var(--ink);--card:var(--paper);--primary:var(--accent);
--muted-foreground:var(--muted);--hint:var(--muted);--border:var(--line);--primary-foreground:var(--on-accent);
--gap:${mobile ? 20 : 24}px;--radius:${mobile ? 16 : 10}px;--hit:${mobile ? 44 : 32}px}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:${mobile ? 16 : 14}px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
button,input,select,textarea{font:inherit}img,video,svg{max-width:100%}
</style>${html}`;
}
