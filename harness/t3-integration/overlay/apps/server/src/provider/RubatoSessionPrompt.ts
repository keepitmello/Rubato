// @effect-diagnostics globalDate:off -- pure prompt-envelope TTL outside Effect runtime.
const xmlAttr = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/** Formats an inter-session message as `<session_message ...>` for ACP agents while keeping the UI bubble clean. */
export function formatRubatoSessionPrompt(request: {
  readonly text: string;
  readonly kind?: string | undefined;
  readonly from?: {
    readonly sessionId?: string | undefined;
    readonly title?: string | null | undefined;
    readonly cwd?: string | null | undefined;
  } | null | undefined;
}): string {
  const attrs: Array<string> = [];
  if (typeof request.from?.title === "string" && request.from.title.trim()) {
    attrs.push(`from="${xmlAttr(request.from.title.trim())}"`);
  }
  if (typeof request.from?.sessionId === "string" && request.from.sessionId.trim()) {
    attrs.push(`session="${xmlAttr(request.from.sessionId.trim())}"`);
  }
  if (typeof request.from?.cwd === "string" && request.from.cwd.trim()) {
    attrs.push(`cwd="${xmlAttr(request.from.cwd.trim())}"`);
  }
  if (typeof request.kind === "string" && request.kind !== "" && request.kind !== "message") {
    attrs.push(`kind="${xmlAttr(request.kind)}"`);
  }
  const open = attrs.length > 0 ? `<session_message ${attrs.join(" ")}>` : "<session_message>";
  return `${open}\n${request.text}\n</session_message>`;
}

const SESSION_PROMPT_TTL_MS = 10 * 60_000;
const pendingSessionPrompts = new Map<string, Array<{ readonly envelope: string; readonly expiresAt: number }>>();

export function rememberRubatoSessionPrompt(rawText: string, envelope: string, now = Date.now()): void {
  if (!rawText || rawText === envelope) return;
  for (const [key, entries] of pendingSessionPrompts) {
    const fresh = entries.filter((entry) => entry.expiresAt > now);
    if (fresh.length === 0) pendingSessionPrompts.delete(key);
    else if (fresh.length !== entries.length) pendingSessionPrompts.set(key, fresh);
  }
  const bucket = pendingSessionPrompts.get(rawText) ?? [];
  bucket.push({ envelope, expiresAt: now + SESSION_PROMPT_TTL_MS });
  pendingSessionPrompts.set(rawText, bucket);
}

const HANDOFF_USER_MARK = "\n\nUser message:\n";

function consumeRubatoSessionText(text: string, now = Date.now()): string | null {
  const direct = pendingSessionPrompts.get(text);
  if (direct !== undefined) {
    while (direct.length > 0) {
      const next = direct.shift()!;
      if (direct.length === 0) pendingSessionPrompts.delete(text);
      if (next.expiresAt > now) return next.envelope;
    }
    pendingSessionPrompts.delete(text);
  }
  if (text.startsWith("Context handoff (")) {
    const at = text.lastIndexOf(HANDOFF_USER_MARK);
    if (at !== -1) {
      const tail = text.slice(at + HANDOFF_USER_MARK.length);
      const wrapped = consumeRubatoSessionText(tail, now);
      if (wrapped !== null) return `${text.slice(0, at + HANDOFF_USER_MARK.length)}${wrapped}`;
    }
  }
  return null;
}

/** Wraps matching ACP prompt text blocks in `<session_message ...>` right before `runtime.prompt`. */
export function applyRubatoSessionPrompt<T>(payload: T, now = Date.now()): T {
  if (pendingSessionPrompts.size === 0 || payload === null || typeof payload !== "object") return payload;
  const blocks = (payload as { readonly prompt?: unknown }).prompt;
  if (!Array.isArray(blocks)) return payload;
  let replaced = false;
  const nextBlocks = blocks.map((block) => {
    if (
      replaced ||
      block === null ||
      typeof block !== "object" ||
      (block as { readonly type?: unknown }).type !== "text" ||
      typeof (block as { readonly text?: unknown }).text !== "string"
    ) {
      return block;
    }
    const wrapped = consumeRubatoSessionText((block as { readonly text: string }).text, now);
    if (wrapped === null) return block;
    replaced = true;
    return { ...(block as Record<string, unknown>), text: wrapped };
  });
  return replaced ? ({ ...(payload as Record<string, unknown>), prompt: nextBlocks } as T) : payload;
}
