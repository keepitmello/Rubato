import { basename } from "node:path";
import { isAgyModelId, runAgyAcpTurn } from "./model-core/agy-acp-run.mjs";
import {
  TITLE_ENTRY,
  TITLE_SYSTEM_PROMPT,
  autoTitles,
  buildTitlePrompt,
  firstUserText,
  isSeedTitle,
  isTitleLocked,
  loadLanguage,
  loadTitleModels,
  parseTitle,
  shouldRetitle,
  tabTitle,
  userTextsFromEntries,
} from "./session-title.mjs";

function cwdName(ctx) {
  return basename(ctx?.cwd ?? ctx?.sessionManager?.getCwd?.() ?? "");
}

// Rate-limit for the title LLM call: generate on the first settled turn of the
// session, then only every Nth settled turn after that (turns 1, 16, 31, ...).
// Painting the tab is free and still happens on every settle.
export const TITLE_EVERY_N_SETTLED_TURNS = 15;

function currentName(pi, ctx) {
  return pi.getSessionName?.() ?? ctx?.sessionManager?.getSessionName?.();
}

export function paintTabTitle(ctx, name) {
  ctx?.ui?.setTitle?.(tabTitle(name, cwdName(ctx)));
}

// 후보(기본은 loadTitleModels 가 읽은 사슬)를 앞에서부터 훑어 인증이 서 있는 첫 모델을 고른다. find() 는 인증을 보지
// 않으므로, 자격이 없는 후보로 complete() 를 부르면 제목이 통째로 실패한다.
// 마지막 폴백은 세션 모델이다.
export function pickTitleModel(registry, fallback, models = loadTitleModels()) {
  for (const candidate of models) {
    const found = registry?.find?.(candidate.provider, candidate.id);
    if (!found) continue;
    if (typeof registry.hasConfiguredAuth === "function" && !registry.hasConfiguredAuth(found)) continue;
    return { model: found, ...(candidate.reasoning ? { reasoning: candidate.reasoning } : {}) };
  }
  return { model: fallback };
}

export function titleFromResponse(response) {
  return parseTitle(response?.content ?? response);
}

export async function refreshSessionTitle(pi, ctx, state, {
  loadModels = loadTitleModels,
  language = loadLanguage,
  runAgyTitle = runAgyAcpTurn,
  env = process.env,
} = {}) {
  if (state.locked) return;
  const texts = userTextsFromEntries(ctx.sessionManager?.getEntries?.() ?? ctx.sessionManager?.getBranch?.() ?? []);
  if (texts.length === 0) return;

  const prompt = buildTitlePrompt(texts, state.lastAuto, language());
  const complete = ctx.modelRegistry?.complete;
  let proposed = null;

  for (const candidate of loadModels()) {
    const modelId = `${candidate.provider}/${candidate.id}`;
    if (isAgyModelId(modelId)) {
      const res = await runAgyTitle({
        model: modelId,
        thinking: candidate.reasoning,
        systemPrompt: TITLE_SYSTEM_PROMPT,
        message: prompt,
        cwd: ctx?.cwd ?? ctx?.sessionManager?.getCwd?.(),
        env,
        tools: false,
        timeoutMs: 30_000,
        clientName: "rubato-session-title",
      }).catch(() => ({ code: 1, stdout: "" }));
      if (res?.code === 0) {
        proposed = parseTitle(res.stdout);
        if (proposed) break;
      }
      continue;
    }
    if (typeof complete !== "function") continue;
    const found = ctx.modelRegistry?.find?.(candidate.provider, candidate.id);
    if (!found) continue;
    if (typeof ctx.modelRegistry.hasConfiguredAuth === "function" && !ctx.modelRegistry.hasConfiguredAuth(found)) continue;
    const response = await complete.call(ctx.modelRegistry, found, {
      systemPrompt: TITLE_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          // 엔진이 첫 메시지를 잘라 붙인 기본 이름은 제목이 아니므로, 자동 제목만 넘긴다.
          content: [{ type: "text", text: prompt }],
          timestamp: Date.now(),
        },
      ],
    }, {
      cacheRetention: "none",
      sessionId: `rubato-title-${Date.now()}`,
      ...(candidate.reasoning ? { reasoning: candidate.reasoning } : {}),
    });
    proposed = titleFromResponse(response);
    if (proposed) break;
  }

  if (!proposed && ctx.model && typeof complete === "function") {
    const response = await complete.call(ctx.modelRegistry, ctx.model, {
      systemPrompt: TITLE_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: prompt }],
          timestamp: Date.now(),
        },
      ],
    }, {
      cacheRetention: "none",
      sessionId: `rubato-title-${Date.now()}`,
    });
    proposed = titleFromResponse(response);
  }
  if (!proposed) return;
  const current = currentName(pi, ctx);
  if (!shouldRetitle({ current, proposed, locked: state.locked })) {
    paintTabTitle(ctx, current);
    return;
  }

  state.lastAuto = proposed;
  state.autoNames?.add(proposed);
  state.applyingAuto = true;
  try {
    pi.setSessionName?.(proposed);
    pi.appendEntry?.(TITLE_ENTRY, { name: proposed });
    paintTabTitle(ctx, proposed);
  } finally {
    state.applyingAuto = false;
  }
}

function isNameCommand(text) {
  return /^\/name\s+\S/.test(String(text ?? "").trim());
}

function lockExplicitTitle(pi, state) {
  if (state.locked) return;
  state.locked = true;
  pi.appendEntry?.(TITLE_ENTRY, { locked: true });
}

function decorateInteractiveControl(control, setSessionName) {
  const wrapper = {};
  for (const key of Reflect.ownKeys(control)) {
    const descriptor = Object.getOwnPropertyDescriptor(control, key);
    if (!descriptor) continue;
    if (key === "setSessionName" && typeof descriptor.value === "function") {
      Object.defineProperty(wrapper, key, { ...descriptor, value: setSessionName });
      continue;
    }
    if (typeof descriptor.value === "function") {
      Object.defineProperty(wrapper, key, { ...descriptor, value: descriptor.value.bind(control) });
      continue;
    }
    Object.defineProperty(wrapper, key, descriptor);
  }
  return wrapper;
}

function installRenameLock(pi, state) {
  const original = pi.getInteractiveControl;
  if (typeof original !== "function") return;
  const wrappers = new WeakMap();
  pi.getInteractiveControl = () => {
    let control;
    try {
      control = original.call(pi);
    } catch {
      // switchSession invalidates the captured pi. A throw here aborts the
      // resumed turn and senpi then process.exit(1).
      return undefined;
    }
    if (!control || typeof control.setSessionName !== "function") return control;
    const cached = wrappers.get(control);
    if (cached) return cached;
    const setSessionName = control.setSessionName.bind(control);
    const wrapper = decorateInteractiveControl(control, (name) => {
      if (!state.applyingAuto) lockExplicitTitle(pi, state);
      return setSessionName(name);
    });
    wrappers.set(control, wrapper);
    return wrapper;
  };
}

export function installSessionTitle(pi) {
  const state = { lastAuto: undefined, autoNames: new Set(), locked: false, inFlight: false, applyingAuto: false, settled: 0, skipFirst: false };
  installRenameLock(pi, state);

  pi.on("session_start", (_event, ctx) => {
    const entries = ctx.sessionManager?.getEntries?.() ?? [];
    const given = autoTitles(entries);
    state.autoNames = new Set(given);
    state.lastAuto = given.at(-1);
    state.locked = isTitleLocked(entries, currentName(pi, ctx));
    state.settled = 0;
    // A resume already carrying an auto title counts that title as the
    // turn-1 generation, so the first settle skips the LLM call and the
    // 15-turn cadence continues from there (next call on the 16th settle).
    state.skipFirst = state.lastAuto !== undefined;
    paintTabTitle(ctx, currentName(pi, ctx));
  });

  pi.on("input", (event) => {
    if (isNameCommand(event?.text)) lockExplicitTitle(pi, state);
    return { action: "continue" };
  });

  pi.on("session_info_changed", (event, ctx) => {
    if (!event?.name) state.locked = false;
    // A name this extension never gave is someone's choice: the app's /name or thread rename, or
    // another conversation renaming this one (session_rename). Later auto titles must not replace it.
    // The T3 Pi adapter also pushes the thread title back on each turn; when that is one of our own
    // titles it is not a choice, and when it is the app's first-message seed agent_settled lets it go.
    else if (!state.applyingAuto && !state.autoNames.has(event.name)) lockExplicitTitle(pi, state);
    paintTabTitle(ctx, event?.name);
  });

  pi.on("agent_settled", (_event, ctx) => {
    // The adapter pushes the seed before the first message lands, so only now can it be told apart.
    if (state.locked && isSeedTitle(currentName(pi, ctx), firstUserText(ctx.sessionManager?.getEntries?.()))) state.locked = false;
    if (state.locked) return;
    state.settled += 1;
    const due = (state.settled - 1) % TITLE_EVERY_N_SETTLED_TURNS === 0 && !(state.settled === 1 && state.skipFirst);
    state.skipFirst = false;
    if (!due || state.inFlight) {
      paintQuietly(pi, ctx);
      return;
    }
    // The engine awaits every settle handler before it tells clients the run ended,
    // and a wake can start the next run meanwhile. Awaiting the title model here held
    // that signal for the whole call, so the title runs beside the session instead.
    state.inFlight = true;
    void refreshSessionTitle(pi, ctx, state)
      .catch(() => paintQuietly(pi, ctx))
      .finally(() => {
        state.inFlight = false;
      });
  });
}

// A title that lands after a session switch holds a stale ctx; painting it must not
// turn into an unhandled rejection.
function paintQuietly(pi, ctx) {
  try {
    paintTabTitle(ctx, currentName(pi, ctx));
  } catch {
    // the tab keeps its previous title
  }
}

export default function sessionTitleExtension(pi) {
  installSessionTitle(pi);
}
