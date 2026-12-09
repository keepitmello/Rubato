// What the update-finishing window shows (RubatoUpdateSplash.ts opens it): the page, its copy in
// Korean or English, and the state the page is told as the unpack moves. No Electron here, so the
// copy and the page can be checked in a unit test and rendered by the preview script.
//
// The look follows rubato/DESIGN.md and matches Rubato's own installers (installer/windows/src/win/
// main.cpp, installer/macos/Sources/InstallerUI.swift): a 420 x 300 window, the icon and name lead,
// one status line, a thin Ocean accent bar with the numbers under it, buttons at the bottom right
// only when something failed. Ocean theme roles (overlay/packages/shared/src/rubatoThemes.ts) in
// sRGB, the same values the installers use, light or dark from the system.
import { RUBATO_SPLASH_ICON_DATA_URI } from "./RubatoUpdateSplashIcon.ts";

export type SplashLang = "ko" | "en";

export const SPLASH_WIDTH = 420;
export const SPLASH_HEIGHT = 300;
/** The window's background before the page paints, per appearance. */
export const SPLASH_CANVAS = { light: "#F5F7F8", dark: "#17212B" } as const;
/** Navigations the page makes for its buttons; the window intercepts them. */
export const SPLASH_ACTION_SCHEME = "rubato-splash:";

export type SplashErrorKind = "corrupt" | "disk-full" | "access" | "other";

export type SplashState =
  | {
      readonly kind: "working";
      readonly status: string;
      readonly detail: string;
      /** 0..1, or null for the sliding bar. */
      readonly fraction: number | null;
    }
  | {
      readonly kind: "error";
      readonly status: string;
      readonly message: string;
      readonly retry: string;
      readonly close: string;
    };

export const splashLangFromLocale = (locale: string | undefined | null): SplashLang =>
  typeof locale === "string" && /^ko\b/i.test(locale) ? "ko" : "en";

const TEXT = {
  en: {
    updating: "Finishing the Rubato {version} update…",
    updatingNoVersion: "Finishing the Rubato update…",
    settingUp: "Finishing the Rubato {version} setup…",
    settingUpNoVersion: "Finishing the Rubato setup…",
    waiting: "Getting Rubato ready…",
    checking: "Checking files…",
    opening: "Opening Rubato…",
    files: "{files} files",
    errorUpdate: "Couldn't finish the update",
    errorSetup: "Couldn't finish setting up Rubato",
    "disk-full": "Not enough disk space. Free up at least {size} on your system drive, then try again.",
    corrupt: "Rubato's files are damaged ({detail}). Try again, and reinstall Rubato if it keeps happening.",
    access: "Can't write Rubato's files ({detail}). Antivirus software may be blocking it.",
    other: "Something went wrong ({detail}). Try again.",
    retry: "Try again",
    close: "Close",
  },
  ko: {
    updating: "Rubato {version} 업데이트를 마무리하는 중…",
    updatingNoVersion: "Rubato 업데이트를 마무리하는 중…",
    settingUp: "Rubato {version} 설치를 마무리하는 중…",
    settingUpNoVersion: "Rubato 설치를 마무리하는 중…",
    waiting: "Rubato를 준비하는 중…",
    checking: "파일을 확인하는 중…",
    opening: "Rubato를 여는 중…",
    files: "파일 {files}개",
    errorUpdate: "업데이트를 마무리하지 못했습니다",
    errorSetup: "설치를 마무리하지 못했습니다",
    "disk-full": "디스크 공간이 부족합니다. 시스템 드라이브에서 {size} 이상 비운 뒤 다시 시도하세요.",
    corrupt: "Rubato 파일이 손상되었습니다 ({detail}). 다시 시도하고, 계속되면 Rubato를 다시 설치하세요.",
    access: "Rubato 파일을 쓸 수 없습니다 ({detail}). 백신 프로그램이 막고 있을 수 있습니다.",
    other: "예상하지 못한 문제가 생겼습니다 ({detail}). 다시 시도하세요.",
    retry: "다시 시도하기",
    close: "닫기",
  },
} as const;

type TextKey = keyof (typeof TEXT)["en"];

export function splashText(lang: SplashLang, key: TextKey, vars: Record<string, string> = {}): string {
  return TEXT[lang][key].replace(/\{(\w+)\}/g, (match, name: string) => vars[name] ?? match);
}

const integer = new Intl.NumberFormat("en-US");

/** `1.2 GB` / `640 MB`, rounded up so the advice is never short. */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(Math.ceil((bytes / 1024 ** 3) * 10) / 10).toFixed(1)} GB`;
  return `${Math.max(1, Math.ceil(bytes / 1024 ** 2))} MB`;
}

export interface SplashContext {
  readonly lang: SplashLang;
  /** The version being finished, or "" when the manifest could not be read. */
  readonly version: string;
  /** An earlier packaged Rubato ran for this account: say "update", not "setup". */
  readonly isUpdate: boolean;
}

const titleLine = (ctx: SplashContext) => ctx.version
  ? splashText(ctx.lang, ctx.isUpdate ? "updating" : "settingUp", { version: ctx.version })
  : splashText(ctx.lang, ctx.isUpdate ? "updatingNoVersion" : "settingUpNoVersion");

/** The working state for a progress report from the unpack (RubatoBundleUnpack.ts UnpackProgress). */
export function workingState(ctx: SplashContext, progress: {
  readonly phase: "starting" | "waiting" | "extracting" | "finishing" | "opening";
  readonly files?: number;
  readonly totalFiles?: number | null;
  readonly fraction?: number | null;
}): SplashState {
  const { lang } = ctx;
  if (progress.phase === "starting") return { kind: "working", status: titleLine(ctx), detail: "", fraction: null };
  if (progress.phase === "waiting") return { kind: "working", status: splashText(lang, "waiting"), detail: "", fraction: null };
  if (progress.phase === "opening") return { kind: "working", status: splashText(lang, "opening"), detail: "", fraction: 1 };
  const fraction = Math.max(0, Math.min(1, progress.fraction ?? 0));
  const percent = `${Math.floor(fraction * 100)}%`;
  const files = progress.files ?? 0;
  const counter = progress.totalFiles
    ? `${integer.format(Math.min(files, progress.totalFiles))} / ${integer.format(progress.totalFiles)}`
    : splashText(lang, "files", { files: integer.format(files) });
  return {
    kind: "working",
    status: progress.phase === "finishing" ? splashText(lang, "checking") : titleLine(ctx),
    detail: `${counter} · ${percent}`,
    fraction,
  };
}

/** What fits in the window's message: an error code as is, a longer text cut at 48 characters. */
export function shortDetail(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= 48 ? flat : `${flat.slice(0, 47).trimEnd()}…`;
}

export function errorState(ctx: SplashContext, failure: {
  readonly kind: SplashErrorKind;
  readonly detail: string;
  /** Bytes the runtime needs, for the disk-space message. */
  readonly neededBytes?: number | null;
}): SplashState {
  const { lang } = ctx;
  const detail = shortDetail(failure.detail) || failure.kind;
  const size = formatSize(Math.max(failure.neededBytes ?? 0, 1024 ** 3));
  return {
    kind: "error",
    status: splashText(lang, ctx.isUpdate ? "errorUpdate" : "errorSetup"),
    message: splashText(lang, failure.kind, { detail, size }),
    retry: splashText(lang, "retry"),
    close: splashText(lang, "close"),
  };
}

/** A JSON value safe to place inside an inline <script>. */
export const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

const CSS = `
:root {
  color-scheme: light dark;
  --canvas: #F5F7F8; --text: #241523; --muted: #746C75; --accent: #0A6F75; --on-accent: #FFFAFF;
  --track: #E4ECF2; --danger: #C10007; --edge: rgba(36, 21, 35, 0.12);
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: #17212B; --text: #FFFAFF; --muted: #8D8F97; --accent: #5BD0D6; --on-accent: #241523;
    --track: #293F52; --danger: #FF6467; --edge: rgba(255, 250, 255, 0.10);
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
body {
  position: relative; background: var(--canvas); color: var(--text);
  font-family: "Segoe UI Variable Text", "Segoe UI", "Malgun Gothic", system-ui, -apple-system, "Apple SD Gothic Neo", sans-serif;
  -webkit-font-smoothing: antialiased; user-select: none; cursor: default;
  -webkit-app-region: drag;
  box-shadow: inset 0 0 0 0.5px var(--edge);
}
.icon { position: absolute; top: 34px; left: calc(50% - 36px); width: 72px; height: 72px; }
.title, .status, .detail, .message { position: absolute; left: 40px; right: 40px; text-align: center; margin: 0; }
.title {
  top: 118px; height: 30px; font-family: "Segoe UI Variable Display", "Segoe UI", "Malgun Gothic", system-ui, -apple-system, sans-serif;
  font-size: 22px; line-height: 30px; font-weight: 600; letter-spacing: -0.01em;
}
.status { top: 152px; height: 22px; font-size: 14px; line-height: 22px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bar { position: absolute; top: 190px; left: calc(50% - 150px); width: 300px; height: 4px; border-radius: 2px; background: var(--track); overflow: hidden; }
.fill { position: absolute; top: 0; bottom: 0; left: 0; width: 0; border-radius: 2px; background: var(--accent); transition: width 180ms ease-out; }
.bar.indeterminate .fill { width: 28%; transition: none; animation: slide 1.5s ease-in-out infinite; }
@keyframes slide { from { left: -28%; } to { left: 100%; } }
@media (prefers-reduced-motion: reduce) { .bar.indeterminate .fill { animation-duration: 4s; } }
.detail { top: 202px; height: 18px; font-size: 12px; line-height: 18px; color: var(--muted); font-variant-numeric: tabular-nums; }
.message { top: 184px; font-size: 13px; line-height: 19px; color: var(--muted); display: none; text-wrap: pretty; }
.buttons { position: absolute; right: 20px; bottom: 20px; display: none; gap: 10px; -webkit-app-region: no-drag; }
button {
  height: 34px; min-width: 92px; padding: 0 16px; border: 0; border-radius: 6px; font: inherit; font-size: 13px;
  background: var(--track); color: var(--text); cursor: pointer; outline: none;
}
button.primary { background: var(--accent); color: var(--on-accent); }
button:hover { background: color-mix(in srgb, var(--track), var(--text) 8%); }
button.primary:hover { background: color-mix(in srgb, var(--accent), var(--text) 8%); }
button:active { background: color-mix(in srgb, var(--track), var(--text) 16%); }
button.primary:active { background: color-mix(in srgb, var(--accent), var(--text) 16%); }
button:focus-visible { box-shadow: 0 0 0 2px var(--canvas), 0 0 0 3.5px var(--accent); }
body.error .status { font-weight: 600; }
body.error .bar, body.error .detail { display: none; }
body.error .message { display: block; }
body.error .buttons { display: flex; }
`;

const SCRIPT = `
(() => {
  const $ = (id) => document.getElementById(id);
  const act = (name) => { location.href = ${JSON.stringify(SPLASH_ACTION_SCHEME)} + name; };
  $("retry").addEventListener("click", () => act("retry"));
  $("close").addEventListener("click", () => act("close"));
  document.addEventListener("keydown", (event) => {
    if (!document.body.classList.contains("error")) return;
    if (event.key === "Escape") act("close");
  });
  window.__rubatoSplash = (state) => {
    const error = state.kind === "error";
    document.body.classList.toggle("error", error);
    $("status").textContent = state.status;
    $("status").title = state.status;
    if (error) {
      $("message").textContent = state.message;
      $("retry").textContent = state.retry;
      $("close").textContent = state.close;
      $("retry").focus();
      return;
    }
    $("detail").textContent = state.detail;
    const indeterminate = state.fraction === null;
    $("bar").classList.toggle("indeterminate", indeterminate);
    $("bar").setAttribute("aria-valuenow", indeterminate ? "" : String(Math.round(state.fraction * 100)));
    $("fill").style.width = indeterminate ? "" : (state.fraction * 100).toFixed(2) + "%";
  };
  window.__rubatoSplash(window.__rubatoSplashInitial);
})();
`;

/** The whole page, self-contained: no network, no files, no preload. */
export function renderUpdateSplashHtml(lang: SplashLang, initial: SplashState): string {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Rubato</title>
<style>${CSS}</style>
</head>
<body>
<img class="icon" src="${RUBATO_SPLASH_ICON_DATA_URI}" alt="" draggable="false">
<h1 class="title" translate="no">Rubato</h1>
<p class="status" id="status" role="status" aria-live="polite"></p>
<div class="bar" id="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="fill" id="fill"></div></div>
<p class="detail" id="detail"></p>
<p class="message" id="message"></p>
<div class="buttons"><button id="close" type="button"></button><button id="retry" class="primary" type="button"></button></div>
<script>window.__rubatoSplashInitial = ${scriptJson(initial)};${SCRIPT}</script>
</body>
</html>
`;
}

/** The script that moves an open page to `state`. */
export const splashUpdateScript = (state: SplashState): string => `window.__rubatoSplash(${scriptJson(state)});`;
