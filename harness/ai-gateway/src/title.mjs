// Worker-safe mirror of pi-runtime/features/session-title/session-title.mjs.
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
