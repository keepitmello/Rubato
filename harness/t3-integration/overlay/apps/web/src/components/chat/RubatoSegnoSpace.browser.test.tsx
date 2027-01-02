import { adoptRubatoCss, useRubatoAppThemeSync } from "../../rubatoWindowMaterial";
import { refreshTheme, setAppearanceMode, setTheme } from "../../hooks/useTheme";
import { COMPANION_ROOM_BUILTIN_WIDGETS, DEFAULT_ROOM_BUILTIN_ITEMS, RUBATO_THEME_OVERRIDE_TOKENS, type CompanionRoomState } from "@t3tools/shared/rubatoCompanionApps";
import { starterRoom } from "./RubatoCompanionApps";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { rubatoCompanion } from "../../state/rubatoCompanion";
import { useComposerDraftStore } from "../../composerDraftStore";
import { Activity, type ReactNode } from "react";
import "~/index.css";
import "~/rubatoPolish.css";
import { applyThemePalette, getThemeColorVariable } from "../../themePalette";
import { setUiLanguage } from "../../rubatoI18n";
import type { TimelineEntry } from "../../session-logic";
import { render } from "../../../test/render";
import { HiddenThreadContext } from "./backgroundThread";
import { RubatoSegnoChat } from "./RubatoSegnoChat";
import { RubatoRoomSearchButton } from "./RubatoRoomFind";
import { RubatoCompanionHeaderActionsSlot, RubatoSegnoSpace } from "./RubatoSegnoSpace";

// 804x1100 SVG silhouette matching the bundled Segno illustration aspect ratio.
const FALLBACK_ART_SVG =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 804 1100">
      <rect x="62" y="90" width="680" height="990" rx="220" fill="#7c6cf0" fill-opacity="0.22" stroke="#7c6cf0" stroke-width="10"/>
      <circle cx="402" cy="310" r="155" fill="#7c6cf0" fill-opacity="0.34"/>
      <text x="402" y="640" text-anchor="middle" font-size="64" font-family="sans-serif" fill="#7c6cf0">Segno</text>
    </svg>`,
  );

const artDataUrl = (import.meta.env.VITE_RUBATO_SEGNO_ART_URL as string | undefined) || FALLBACK_ART_SVG;
const captureScreenshots = Boolean(import.meta.env.VITE_RUBATO_SCREENSHOTS);

const tools = vi.fn();
const readTheme = vi.fn();
let roomTitle = "Segno";
vi.mock("../../state/session", async original => ({
  ...(await original<typeof import("../../state/session")>()),
  readPreparedConnection: () => ({ httpBaseUrl: window.location.origin }),
}));

const heldMessages = [
  { id: "h1", text: "내일 오전 미팅 일정 10시로 확정해서 메일 보낼까요?", createdAt: "2026-12-28T09:00:00Z", to: { name: "도윤", chatId: "1" } },
  { id: "h2", text: "시연 자료 최신 버전 링크도 같이 첨부해 두었습니다.", createdAt: "2026-12-28T09:05:00Z", to: { name: "지민", chatId: "2" } },
  { id: "h3", text: "오후 3시 전에 회신 부탁드린다는 안내를 덧붙일까요?", createdAt: "2026-12-28T09:10:00Z", to: { name: "민수", chatId: "3" } },
];

vi.mock("../../state/rubatoCompanion", async (original) => {
  const mod = await original<typeof import("../../state/rubatoCompanion")>();
  return {
    ...mod,
    useReadyEnvironmentId: () => EnvironmentId.make("local"),
    useRubatoCompanion: () => ({
      companions: [
        { id: "segno", title: roomTitle, threadId: "segno-thread", settings: { enabled: true }, pictureSet: false },
      ],
    }),
    rubatoCompanion: {
      ...mod.rubatoCompanion,
      panel: async () => ({
        leads: [
          { sessionId: "l1", title: "컴패니언 방 반응형 레이아웃 정리", cwd: "/work/rubato", state: "running", since: Date.now() - 180_000 },
        ],
        finished: [],
        dismissed: [],
        held: tools.getMockImplementation() ? [] : heldMessages,
      }),
      art: async () => ({ art: { url: artDataUrl, version: 1 } }),
    },
  };
});

vi.mock("../../state/rubatoSegnoMemory", async (original) => {
  const mod = await original<typeof import("../../state/rubatoSegnoMemory")>();
  return {
    ...mod,
    rubatoSegnoMemory: {
      ...mod.rubatoSegnoMemory,
      memory: async () => ({
        id: "segno",
        title: "세뇨",
        home: "/home/segno",
        exists: true,
        status: {
          path: "memory/status.md",
          updatedAt: "2026-12-28T10:00:00.000Z",
          sections: [
            {
              title: "진행 중",
              items: [
                { id: "s1", text: "컴패니언 방 확대 시 레이아웃 단일 트랙 정리", refs: "12-28" },
                { id: "s2", text: "오른쪽 기록 패널 좁은 화면 자동 오버레이 전환", refs: "12-28" },
              ],
            },
          ],
        },
        questions: {
          path: "memory/to-ask.md",
          updatedAt: null,
          items: [{ id: "q1", text: "주간 리포트는 금요일 오후에 보내드릴까요?", refs: null, proposal: false }],
        },
        about: [
          { id: "u1", file: "memory/user.md", kind: "user", updatedAt: "2026-12-20T00:00:00.000Z", text: "맡긴 일은 끝까지 검증해서 가져오는 걸 선호한다.", refs: null },
        ],
        records: [{ date: "2026-12-28", daily: "memory/2026-12-28.md", diary: null, headline: "컴패니언 방 반응형 구조 개편" }],
        weekly: [],
        entities: [],
        dream: null,
      }),
    },
  };
});

vi.mock("../../state/rubatoSidebarCompanionWork", () => ({
  moveThreadToCompanion: vi.fn(),
  promoteCompanionThread: vi.fn(),
  useCompanionThreadPlacements: () => ({}),
}));

vi.mock("../../state/rubatoHttp", async (original) => ({
  ...(await original<typeof import("../../state/rubatoHttp")>()),
  postRubato: async (_env: unknown, route: string, action: string, input: unknown) => {
    if (action === "theme") return readTheme(input);
    if (action === "apps") return tools(input) ?? { apps: [] };
    if (route.includes("call") || action === "calls") return { calls: [] };
    if (action === "presentations") return { presentations: [], readThrough: null };
    if (action === "proposals") return { proposals: [], waking: false };
    if (action === "timeline") {
      const dayKey = "2026-12-28";
      const iso = new Date(2026, 11, 28, 21, 0).toISOString();
      return {
        dayKey,
        days: [{ dayKey, turnCount: 4, eventCount: 1, firstAt: iso, lastAt: iso, matchCount: 0 }],
        ticks: [0, 1, 2, 3].map((i) => ({
          entryId: `m-${i}`,
          messageId: `m-${i}`,
          role: i % 2 === 0 ? "user" : "assistant",
          createdAt: new Date(2026, 11, 28, 21, i).toISOString(),
          preview: `메시지 ${i + 1}`,
        })),
        matches: [],
      };
    }
    return { days: [], dayKey: null, ticks: [], matches: [], calls: [], summaries: [] };
  },
}));

vi.mock("../ui/sidebar", () => ({
  useSidebar: () => ({ open: false, isMobile: false, setOpen() {} }),
}));

vi.mock("../../state/rubatoCall", () => ({
  useRoomCalls: () => [],
}));

const now = new Date(2026, 11, 28, 21, 0).getTime();
const sampleEntries: TimelineEntry[] = [
  { role: "user", text: "세뇨, PC에서 Ctrl+로 확대해도 방 정렬이 안 깨지게 정리했어!" },
  { role: "assistant", text: "와 훨씬 깔끔해졌어요! 말풍선 열이랑 입력창이 정확히 같은 선에 맞고, 제가 서 있는 자리도 확대 배율에 맞춰 자연스럽게 줄어들어요." },
  { role: "user", text: "오른쪽 기록 패널도 좁아지면 자동으로 접히고 버튼 누르면 오버레이로 뜨게 바꿨어." },
  { role: "assistant", text: "승인 대기 카드도 제 머리 위까지만 스크롤돼서 이제 화면이 겹치지 않아요." },
].map((msg, i) => ({
  id: `m-${i}`,
  kind: "message",
  createdAt: new Date(now + i * 60_000).toISOString(),
  message: {
    id: `m-${i}`,
    role: msg.role,
    text: msg.text,
    createdAt: new Date(now + i * 60_000).toISOString(),
    streaming: false,
  },
} as unknown as TimelineEntry));

function MockRoomShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      <div className="flex w-[52px] shrink-0 flex-col items-center border-border border-r bg-sidebar py-3 text-xs text-muted-foreground">
        <span>S</span>
      </div>
      <div data-rubato-segno-space-host="" className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <RubatoSegnoSpace companionId="segno">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <header
              data-chat-header=""
              className="flex h-[var(--workspace-topbar-height,3.25rem)] shrink-0 items-center justify-between px-4"
            >
              <span className="font-semibold text-sm">세뇨</span>
              <div className="flex items-center gap-1">
                <RubatoRoomSearchButton onClick={() => {}} />
                <RubatoCompanionHeaderActionsSlot />
              </div>
            </header>
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
            <div data-chat-composer-overlay="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-20 pb-3">
              <div className="chat-composer-lane w-full">
                <div
                  data-chat-composer-stack="true"
                  className="pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
                >
                  <div
                    data-chat-composer-surface=""
                    className="flex h-12 items-center border border-border bg-card px-4 text-sm text-muted-foreground shadow-sm"
                  >
                    세뇨에게 메시지 보내기…
                  </div>
                </div>
              </div>
            </div>
          </div>
        </RubatoSegnoSpace>
      </div>
    </div>
  );
}

it("aligns bubbles and composer, scales Segno across zoom viewports, keeps task card above Segno, and toggles records overlay", async () => {
  const env = EnvironmentId.make("local");
  const threadId = ThreadId.make("segno-thread");
  const threadKey = scopedThreadKey(scopeThreadRef(env, threadId));
  const rootEl = document.documentElement;
  rootEl.style.setProperty("--chat-width-percent", "50");
  window.localStorage.setItem("rubato:segno-panel", "open");
  window.localStorage.setItem("rubato:companion-room-illustration", "visible");
  await setUiLanguage("ko");
  onTestFinished(async () => {
    await setUiLanguage("en");
    rootEl.classList.remove("dark");
    applyThemePalette("ocean", "light");
    window.localStorage.clear();
  });

  const capture = async (name: string) => {
    if (!captureScreenshots) return;
    await document.fonts.ready;
    await page.screenshot({ path: `companion-layout-${name}.png` });
  };

  await page.viewport(1440, 900);
  applyThemePalette("ocean", "light");
  await using screen = await render(
    <MockRoomShell>
      <RubatoSegnoChat
        entries={sampleEntries}
        working={false}
        cwd={undefined}
        environmentId={env}
        bottomInset={72}
        threadId={threadId}
        threadKey={threadKey}
      />
    </MockRoomShell>,
    { locale: "ko" },
  );

  const one = (sel: string) => screen.container.querySelector<HTMLElement>(sel);
  await expect.poll(() => one("[data-rubato-segno-art][data-shown]")).toBeTruthy();
  await expect.poll(() => one("[data-rubato-segno-side-panel]")).toBeTruthy();

  const expectAligned = () => {
    const lane = one("[data-rubato-segno-scroller] .chat-content-lane")!.getBoundingClientRect();
    const composer = one('[data-chat-composer-stack="true"]')!.getBoundingClientRect();
    const rail = one("[data-rubato-room-rail]")!.getBoundingClientRect();
    expect(Math.abs(lane.left - composer.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(lane.width - composer.width)).toBeLessThanOrEqual(1);
    expect(rail.right).toBeLessThan(lane.left);
  };

  // 1) 1440x900 (100%): docked records panel, Segno visible, task card strictly above Segno, controls in header.
  expectAligned();
  expect(one("[data-rubato-segno-side-panel]")!.dataset.mode).toBe("docked");
  const art1440 = one("[data-rubato-segno-state]")!.getBoundingClientRect();
  const space1440 = one("[data-rubato-segno-space]")!.getBoundingClientRect();
  expect(art1440.width).toBeGreaterThan(250);
  expect(art1440.right).toBeLessThanOrEqual(space1440.right + 1);
  const taskCard = one("[data-rubato-segno-panel]")!.getBoundingClientRect();
  expect(taskCard.bottom).toBeLessThanOrEqual(art1440.top + 1);
  expect(one("header [data-rubato-companion-header-actions] button")).toBeTruthy();
  await capture("01-1440-ocean-light");

  // Dark Nocturne at 1440x900
  rootEl.classList.add("dark");
  applyThemePalette("nocturne", "dark");
  await capture("02-1440-nocturne-dark");

  // 2) 1152x720 (125% zoom equivalent): records panel auto-collapses, Segno stays intact, chat & composer aligned.
  await page.viewport(1152, 720);
  await expect.poll(() => one("[data-rubato-segno-side-panel]")?.checkVisibility() ?? false).toBe(false);
  expectAligned();
  const art125 = one("[data-rubato-segno-state]")!.getBoundingClientRect();
  expect(art125.width).toBeGreaterThan(200);
  await capture("03-1152-zoom125-dark");

  // 3) 960x600 (150% zoom equivalent): Segno scales down smoothly and remains visible; clicking Records opens overlay.
  await page.viewport(960, 600);
  applyThemePalette("dusk", "dark");
  await expect.poll(() => {
    const r = one("[data-rubato-segno-state]")?.getBoundingClientRect();
    return r ? r.width < art125.width && r.width >= 140 : false;
  }).toBe(true);
  expectAligned();
  await capture("04-960-zoom150-dusk-dark");

  // Open records panel in narrow/zoomed viewport -> floating overlay without shrinking Segno or chat.
  await page.elementLocator(one("[data-rubato-room-more]")!).click();
  await expect.poll(() => document.querySelector<HTMLElement>("[data-rubato-segno-panel-open]")).toBeTruthy();
  await page.elementLocator(document.querySelector<HTMLElement>("[data-rubato-segno-panel-open]")!).click();
  await expect.poll(() => one("[data-rubato-segno-side-panel]")?.dataset.mode).toBe("overlay");
  await capture("05-960-records-overlay-dark");

  // Close overlay with Escape.
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  await expect.poll(() => one("[data-rubato-segno-side-panel]")?.checkVisibility() ?? false).toBe(false);

  // 4) 823x514 (175% zoom equivalent): Segno still visible, inline task card yields to header button so Segno is never covered.
  await page.viewport(823, 514);
  rootEl.classList.remove("dark");
  applyThemePalette("ocean", "light");
  await expect.poll(() => one("[data-rubato-segno-panel]")).toBeNull();
  expectAligned();
  expect(one("[data-rubato-segno-state]")!.getBoundingClientRect().width).toBeGreaterThanOrEqual(140);
  await capture("06-823-zoom175-light");

  // 5) 520x600 (extreme narrow): Segno yields cleanly, chat centers without overlapping rail.
  await page.viewport(520, 600);
  await expect.poll(() => one("[data-rubato-segno-state]")).toBeNull();
  expectAligned();
  await capture("07-520-narrow-light");
});

it("keeps an unsent records answer when the room narrows, reopens as an overlay and docks again", async () => {
  window.localStorage.setItem("rubato:segno-panel", "open");
  onTestFinished(() => window.localStorage.removeItem("rubato:segno-panel"));
  await page.viewport(1440, 900);
  await using screen = await render(<MockRoomShell><span>Chat</span></MockRoomShell>);
  const one = (sel: string) => screen.container.querySelector<HTMLElement>(sel);
  const panel = () => one("[data-rubato-segno-side-panel]");
  const answer = () => screen.container.querySelector<HTMLTextAreaElement>('[data-rubato-segno-question="q1"] textarea');
  await expect.poll(() => panel()?.dataset.mode).toBe("docked");
  await page.elementLocator(one('[data-rubato-segno-panel-tab="questions"]')!).click();
  await expect.poll(() => one('[data-rubato-segno-question="q1"] button')).toBeTruthy();
  await page.elementLocator(one('[data-rubato-segno-question="q1"] button')!).click();
  await expect.poll(answer).toBeTruthy();
  await page.elementLocator(answer()!).fill("Friday at 2");

  await page.viewport(960, 600);
  await expect.poll(() => panel()?.checkVisibility() ?? false).toBe(false);
  await page.elementLocator(one("[data-rubato-room-more]")!).click();
  await expect.poll(() => document.querySelector<HTMLElement>("[data-rubato-segno-panel-open]")).toBeTruthy();
  await page.elementLocator(document.querySelector<HTMLElement>("[data-rubato-segno-panel-open]")!).click();
  await expect.poll(() => panel()?.dataset.mode).toBe("overlay");
  await expect.poll(() => answer()?.value).toBe("Friday at 2");
  await page.viewport(1440, 900);
  await expect.poll(() => panel()?.dataset.mode).toBe("docked");
  await expect.poll(() => answer()?.value).toBe("Friday at 2");
});

it("localizes only the default room name as the language changes", async () => {
  tools.mockImplementation(() => ({ apps: [] }));
  localStorage.setItem("rubato:segno-panel", "closed");
  onTestFinished(async () => {
    roomTitle = "Segno";
    tools.mockReset();
    localStorage.clear();
    await setUiLanguage("en");
  });
  await page.viewport(1280, 800);
  await setUiLanguage("ko");
  await using screen = await render(<MockRoomShell>{null}</MockRoomShell>, { locale: "ko" });
  const portal = () => screen.container.querySelector(".room-portal")?.textContent;
  await expect.poll(portal).toContain("세뇨의 방 열기");
  await setUiLanguage("en");
  await expect.poll(portal).toContain("Open Segno’s room");
  roomTitle = "Sun"; // Also a dictionary key. Here it's a name, not a weekday.
  await setUiLanguage("ko");
  await expect.poll(portal).toContain("Sun의 방 열기");
});

async function selectBubbleText(row: HTMLElement, phrase: string) {
  const paragraph = row.querySelector("p")!;
  const text = paragraph.firstChild!;
  const start = text.textContent!.indexOf(phrase);
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, start + phrase.length);
  const target = range.getBoundingClientRect();
  const box = paragraph.getBoundingClientRect();
  const move = (x: number) => userEvent.hover(paragraph, {
    position: { x: Math.round(x - box.left), y: Math.round(target.top + target.height / 2 - box.top) },
  });
  await move(target.left);
  await commands.pointerDown();
  try {
    await move(target.right);
  } finally {
    await commands.pointerUp();
  }
  expect(window.getSelection()?.toString()).toBe(phrase);
  expect(paragraph.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))).toBe(true);
  expect(row.querySelector("[data-rubato-segno-menu]")).toBeNull();
  const actions = row.querySelector<HTMLElement>("[data-rubato-segno-actions]")!;
  await expect.poll(() => getComputedStyle(actions).opacity).toBe("1");
  expect(actions.querySelector("button")!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    row.querySelector("[data-rubato-segno-bubble]")!.getBoundingClientRect().bottom,
  );
}

it("keeps Room widgets, app windows, and a recoverable custom shell independent of chat", async () => {
  const environmentId = EnvironmentId.make("local");
  const threadId = ThreadId.make("segno-thread");
  const ref = scopeThreadRef(environmentId, threadId);
  const draft = useComposerDraftStore.getState();
  draft.setPrompt(ref, "메모");
  const themeBridgeScript = `
    parent.postMessage({type:'rubato-app',id:'1',method:'theme',params:{}}, '*');
    onmessage = ({data}) => {
      const theme = data.theme || data.result;
      if (theme?.mode) {
        document.documentElement.dataset.mode = theme.mode;
        document.documentElement.style.setProperty('--bg', theme.colors?.background || (theme.mode === 'dark' ? '#121318' : '#f8fafc'));
        document.documentElement.style.setProperty('--fg', theme.colors?.foreground || (theme.mode === 'dark' ? '#eef1f6' : '#0f172a'));
        document.documentElement.style.setProperty('--card', theme.colors?.card || (theme.mode === 'dark' ? '#1a1c24' : '#ffffff'));
        document.documentElement.style.setProperty('--bd', theme.colors?.border || (theme.mode === 'dark' ? '#2c3040' : '#e2e8f0'));
        document.documentElement.style.setProperty('--primary', theme.colors?.primary || '#3b82f6');
        parent.postMessage({type:'rubato-app',id:'2',method:'message',params:{text:theme.mode+':'+theme.locale}}, '*');
      }
    };
  `;
  const samples = [
    ["lunch", "점심 지도", "🗺️"],
    ["routine", "루틴 체크", "🎯"],
    ["diary", "오늘의 일기", "📖"],
    ["budget", "가계부", "📊"],
    ["music", "음악", "🎧"],
    ["notes", "메모", "📝"],
    ["weather", "날씨", "🌤️"],
    ["desktop", "하루 한눈에", "🌱"],
  ] as const;
  const appsList = samples.map(([id, name, icon]) => ({
    id,
    name,
    icon,
    description: id === "lunch" ? "가 보고 싶은 동네 맛집 3곳" : "",
    mode: "static",
    version: "1",
    permissions: [],
    status: "ready",
    pinned: false,
    lastOpenedAt: id === "music" ? "2026-12-28T20:00:00Z" : null,
  }));
  const starter = {
    itemsCustomized: true,
    dock: appsList.slice(0, 4).map((a) => a.id),
    shellAppId: null as string | null,
    defaultView: "chat",
    canUndo: false,
    items: [
      ...appsList.slice(0, 4).map(({ id }, i) => ({
        kind: "widget",
        id: `w-${id}`,
        appId: id,
        ...[
          { x: 0, y: 0, w: 4, h: 3 },
          { x: 4, y: 0, w: 2, h: 2 },
          { x: 6, y: 0, w: 2, h: 2 },
          { x: 0, y: 3, w: 4, h: 1 },
        ][i]!,
      })),
      ...appsList.map(({ id }, i) => ({
        kind: "app",
        id,
        appId: id,
        x: 4 + (i % 4),
        y: 2 + Math.floor(i / 4),
        w: 1,
        h: 1,
      })),
    ],
  };
  let room = starter;
  const cards: Record<string, string> = {
    lunch: `<svg viewBox="0 0 330 230" preserveAspectRatio="xMidYMid slice" width="100%" height="100%"><rect width="330" height="230" fill="#dce9dd"/><path d="M-10 120 Q100 90 207 142T360 143" fill="none" stroke="#91caea" stroke-width="24"/><path d="M20 50L200 0L266 66L180 98Z M44 189L80 155L130 224Z" fill="#add7ae"/><g stroke="#fff" stroke-width="6" fill="none"><path d="M0 36L330 104 M-8 162L358 73M0 85L250 0M45 -8L85 230M130 -8L269 235M250 -10L171 246M-10 179L345 211 M311 -10L295 245"/></g>${[
      [83, 91],
      [202, 70],
      [245, 160],
    ]
      .map(
        ([x, y]) =>
          `<g transform="translate(${x} ${y})"><path d="M0 11Q-23 -13 0 -16Q23 -13 0 11" stroke="white" fill="#ef5e45" stroke-width="2"/><circle cy="-5" r="4" fill="white"/></g>`,
      )
      .join(
        "",
      )}</svg><div class="caption"><b>점심 지도</b>　저장한 곳 3개</div><div class="large"><b>서촌 손국수</b>　도보 6분 · 잔치국수 8,000원<hr>광화문 우동　 ·　 을지로 커피</div>`,
    routine: `<article><b>루틴 체크</b><div class="ring"><strong>75<small>%</small></strong></div><center>4개 중 3개 완료</center><div class="large">✓　아침 스트레칭<hr>✓　책 20분 읽기<hr>✓　물 여섯 잔 마시기<hr>○　저녁 산책</div></article>`,
    diary: `<article class="diary"><b>오늘의 일기</b><p>12월 28일 월요일</p><h2>겨울 햇살</h2>창가에 드리운 긴 그림자.<br>커피가 식는 동안 가만히<br>햇살을 따라 앉았다.</article>`,
    budget: `<article class="budget"><b>가계부</b><p>이번 주 지출</p><strong>128,400원</strong><div class="bars">${[29, 53, 32, 77, 45, 66, 92].map((h, i) => `<div style="height:${h}%;opacity:${i === 6 ? 1 : 0.35}"></div>`).join("")}</div><footer>월 화 수 목 금 토 일</footer></article>`,
  };
  const doc = (id: string) => `<!DOCTYPE html><meta charset="utf-8"><style>
  *{box-sizing:border-box}body{margin:0;font:14px/1.55 system-ui;color:var(--fg);background:var(--card)}section{position:relative;height:100vh;overflow:hidden;background:var(--card)}article{padding:20px;height:100%}b{font-size:16px}strong{font-size:25px;letter-spacing:-.7px}small{font-size:13px}p{opacity:.67;font-size:12px;margin:12px 0 3px}h2{margin:13px 0 7px}.diary{background:linear-gradient(145deg,#ffca6d38,#e4965422);line-height:1.75}.ring{display:grid;place-items:center;margin:13px auto 9px;width:112px;height:112px;border-radius:50%;background:conic-gradient(#31b397 75%,#30ae912b 0)}.ring strong{width:90px;height:90px;border-radius:50%;background:var(--card);text-align:center;line-height:90px}.caption,.large{position:absolute;bottom:14px;left:14px;right:14px;background:var(--card);border-radius:14px;padding:11px 14px;font-size:13px}.large{display:none}.bars,footer{display:flex;justify-content:space-between;align-items:end;height:76px}.bars div{width:10%;background:var(--primary);border-radius:5px}footer{height:21px;font-size:11px;word-spacing:1px;opacity:.6;text-align:justify;display:block;text-align-last:justify}hr{border:none;border-top:1px solid var(--bd);margin:12px 0}
  [data-mode=dark] section>svg {filter:brightness(.64) saturate(.82)}
  @media(max-height:160px){.budget{padding:12px 20px}.budget p{margin:0}.budget strong{font-size:22px}.bars,footer{position:absolute;left:44%;right:5%}.bars{top:14px;height:54px}footer{bottom:9px}}
  @media(min-height:360px){.large{display:block;padding:20px;font-size:15px}.caption{bottom:auto;top:16px;width:max-content}.ring{margin-top:32px;width:155px;height:155px}.ring strong{width:124px;height:124px;line-height:124px;font-size:34px}}
  main{background:linear-gradient(155deg,#47835320,#e6af4820),var(--bg);min-height:100vh;padding:9vh 8vw}main section{height:230px;border-radius:18px;cursor:pointer}main .large{display:none}main .ring{margin:13px auto;width:104px;height:104px}main .ring strong{width:84px;height:84px;line-height:84px;font-size:24px}main h1{font-size:36px;font-weight:500;letter-spacing:-1.4px;margin:4px 0 32px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}aside{margin-top:32px;font-size:17px}aside b{margin-right:20px}
  </style>${
    id === "desktop"
      ? `<main>12월 28일 월요일<h1>오늘은 어디로 걸어 볼까요?</h1><div class="cards">${Object.entries(
          cards,
        )
          .map(
            ([key, card]) =>
              `<section onclick="parent.postMessage({type:'rubato-app',id:'go',method:'apps.open',params:{appId:'${key}'}},'*')">${card}</section>`,
          )
          .join(
            "",
          )}</div><aside><b>다가오는 일정</b> 18:30　경복궁 돌담길 산책<hr>20:00　독서 모임</aside></main>`
      : `<section>${cards[id] ?? id}</section>`
  }<script>${themeBridgeScript}</script>`;
  tools.mockImplementation(({ action, appId, companionId: _, ...args }) => {
    if (action === "host" && args.method === "apps.url")
      return {
        result: {
          app: appsList.find((a) => a.id === appId),
          url: `data:text/html;charset=utf-8,${encodeURIComponent(doc(appId))}`,
        },
      };
    if (action === "open")
      return {
        app: appsList.find((a) => a.id === appId),
        url: `data:text/html;charset=utf-8,${encodeURIComponent(doc(appId))}`,
      };
    if (action === "list") return { apps: appsList, room };
    if (action === "set_room") {
      room = { ...room, ...args, canUndo: true };
      return { room };
    }
    if (action === "undo_shell") {
      room = starter;
      return { room };
    }
    return { result: true };
  });
  const entries = sampleEntries.slice(0, 3).map((entry, i) =>
    entry.kind === "message"
      ? {
          ...entry,
          message: {
            ...entry.message,
            role: i ? ("assistant" as const) : ("user" as const),
            text: [
              "우리 자주 가는 동네 맛집을 지도에 모아 보고 싶어.",
              "지난번에 이야기한 세 곳을 넣었어요. 갈 때마다 한 곳씩 더해 봐요.",
              "[[rubato-app:lunch]]",
            ][i]!,
          },
        }
      : entry,
  );
  const root = document.documentElement;
  root.classList.remove("dark");
  localStorage.setItem("rubato:segno-panel", "closed");
  await setUiLanguage("ko");
  applyThemePalette("ocean", "light");
  onTestFinished(async () => {
    tools.mockReset();
    draft.setPrompt(ref, "");
    localStorage.clear();
    root.classList.remove("dark");
    applyThemePalette("ocean", "light");
    await setUiLanguage("en");
  });
  await page.viewport(1280, 800);
  const view = (hidden: boolean) => (
    <Activity mode={hidden ? "hidden" : "visible"}>
      <HiddenThreadContext value={hidden}>
        <MockRoomShell>
          <RubatoSegnoChat
            entries={entries}
            working={false}
            cwd={undefined}
            environmentId={environmentId}
            bottomInset={72}
            threadId={threadId}
            threadKey={scopedThreadKey(ref)}
          />
        </MockRoomShell>
      </HiddenThreadContext>
    </Activity>
  );
  await using screen = await render(view(false), { locale: "ko" });
  const one = (selector: string) => document.querySelector<HTMLElement>(selector);
  const click = async (selector: string) => {
    await expect.poll(() => one(selector)).toBeTruthy();
    await page.elementLocator(one(selector)!).click();
  };
  const capture = async (name: string) => {
    if (!captureScreenshots) return;
    await document.fonts.ready;
    await page.screenshot({ path: `mini-apps-${name}.png` });
  };

  const card = "[data-rubato-app-card]";
  await expect.poll(() => screen.container.querySelector(card)?.textContent).toContain("점심 지도");
  await expect.poll(() => one("[data-rubato-segno-art][data-shown]")).toBeTruthy();

  const chat = '[data-room-view="chat"]',
    home = '[data-room-view="room"]',
    lunch = '[data-rubato-app-window="lunch"]',
    routine = '[data-rubato-app-window="routine"]';
  const pair = async (name: string) => {
    for (const mode of ["light", "dark"] as const) {
      root.classList.toggle("dark", mode === "dark");
      applyThemePalette(mode === "dark" ? "nocturne" : "ocean", mode);
      if (captureScreenshots) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await capture(`${name}-${mode}-ko`);
      }
    }
  };
  expect(document.querySelectorAll("[data-room-view]")).toHaveLength(2);
  expect(one(home)?.textContent).toBe("방");
  expect(one(".room-portal")!.getBoundingClientRect().bottom).toBeLessThan(
    one("[data-rubato-segno-art][data-shown]")!.getBoundingClientRect().top,
  );
  expect(one(".room-portal")!.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(one(".room-portal")?.textContent).toContain("세뇨의 방 열기");
  for (const [side, phrase] of [["me", "동네 맛집"], ["segno", "세 곳을"]] as const) {
    await selectBubbleText(one(`[data-rubato-segno-row][data-side="${side}"]`)!, phrase);
    await pair(`01-chat-${side}`);
    window.getSelection()?.removeAllRanges();
  }
  await click("[data-rubato-room-more]");
  await expect.poll(() => one("[data-rubato-room-menu-search]")).toBeTruthy();
  expect(one("[data-rubato-room-menu-illustration]")).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(one(card)?.querySelector("svg path")).toBeTruthy();
  await click(".room-portal");
  await expect.poll(() => document.querySelectorAll(".room-widget iframe").length).toBe(4);
  expect(one(".room-dock .room-divider + div [data-launch=music]")).toBeTruthy();
  expect(one(".room-canvas")?.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(document.querySelectorAll(".room-grid .room-tile svg path")).toHaveLength(samples.length);
  await pair("02-room");
  expect(tools.mock.calls.some(([input]) => input.method === "apps.url")).toBe(true);
  await click("[data-room-edit]");
  const move = async (selector: string, dx: number, dy: number) => {
    const el = one(selector)!;
    const rect = el.getBoundingClientRect();
    const sourcePosition = { x: Math.floor(rect.width / 2), y: Math.floor(rect.height / 2) };
    await userEvent.dragAndDrop(el, one("[data-rubato-apps-canvas]")!, {
      sourcePosition,
      targetPosition: {
        x: Math.round(
          rect.x +
            sourcePosition.x +
            dx -
            one("[data-rubato-apps-canvas]")!.getBoundingClientRect().x,
        ),
        y: Math.round(
          rect.y +
            sourcePosition.y +
            dy -
            one("[data-rubato-apps-canvas]")!.getBoundingClientRect().y,
        ),
      },
    });
  };
  const mapWidget = one('[data-item="w-lunch"] iframe') as HTMLIFrameElement;
  const mapDocument = mapWidget.contentWindow;
  await move('[data-item="lunch"]', 0, 124);
  await expect.poll(() => room.items.find((i) => i.id === "lunch")?.y).toBe(3);
  const step = parseFloat(getComputedStyle(one(".room-grid")!).gridTemplateColumns) + parseFloat(getComputedStyle(one(".room-grid")!).columnGap);
  await move('[data-item="w-lunch"] [aria-label="크기 조절하기"]', step, 0);
  await expect.poll(() => room.items.find((i) => i.id === "w-lunch")?.w).toBe(5);
  expect(mapWidget.contentWindow).toBe(mapDocument);
  await click("[data-room-tool=editDock]");
  await click('[data-choice="routine"] [aria-label="앞으로 이동"]');
  await expect.poll(()=>room.dock[0]).toBe("routine");
  await userEvent.keyboard("{Escape}");
  await click('[data-pin="routine"] [data-remove]');
  await expect.poll(()=>room.dock.includes("routine")).toBe(false);
  await click("[data-room-tool=gallery]");
  await click('[data-choice="diary"] [data-add-live]');
  await expect.poll(()=>room.items.filter(i=>i.kind==="widget").length).toBe(5);
  expect(mapWidget.contentWindow).toBe(mapDocument);
  await click("[data-room-edit]");
  await click("[data-rubato-room-more]");
  await click("[data-room-undo]");
  await expect.poll(() => room.canUndo).toBe(false);
  await click(chat);
  await click(card);
  await expect.poll(() => one(`${lunch} iframe`)).toBeTruthy();
  const frame = one(`${lunch} iframe`)!;
  expect(frame.getAttribute("sandbox")).toContain("allow-same-origin");
  expect(frame.getAttribute("sandbox")).toContain("allow-popups");
  expect(frame.getAttribute("allow")).toContain("clipboard-write");
  await click('.room-dock [data-launch="routine"]');
  await expect.poll(() => one(`${routine} iframe`)).toBeTruthy();
  expect(document.querySelectorAll(".room-window header .room-tile svg")).toHaveLength(2);
  expect(document.querySelectorAll(".room-dock [data-running]")).toHaveLength(2);
  await pair("03-windows");
  const before = one(lunch)!.getBoundingClientRect();
  await move(`${lunch} header`, 24, 26);
  await expect
    .poll(() => one(lunch)!.getBoundingClientRect().left)
    .toBeGreaterThan(before.left + 18);
  expect(one(lunch)!.hasAttribute("data-front")).toBe(true);
  await move(`${lunch} [data-edge="se"]`, -46, -34);
  await expect.poll(() => one(lunch)!.clientWidth).toBeLessThan(before.width - 35);
  await click(`${routine} [aria-label="최소화"]`);
  expect(one('.room-dock [data-launch="routine"] [data-running]')).toBeTruthy();
  await click('.room-dock [data-launch="routine"]');
  await click(`${routine} [aria-label="닫기"]`);
  await click(`${lunch} [aria-label="최소화"]`);
  await click('.room-dock [data-launch="lunch"]');
  expect(one(`${lunch} iframe`)).toBe(frame);
  await click(`${lunch} [aria-label="전체 화면으로 보기"]`);
  expect(one(lunch)!.clientWidth).toBeGreaterThan(1200);
  await click(`${lunch} [aria-label="전체 화면 종료"]`);
  await click(`${lunch} [aria-label="변경 요청하기"]`);
  expect(draft.getComposerDraft(ref)?.prompt).toContain("메모\n\n‘점심 지도’");
  await click(home);
  expect(one(`${lunch} iframe`)).toBe(frame);
  await click(`${lunch} [aria-label="닫기"]`);
  await page.elementLocator(one('[data-launch="desktop"]')!).click({ button: "right" });
  await click("[data-use-shell]");
  const shell = "[data-rubato-apps-canvas] > iframe";
  await expect.poll(() => one(shell)).toBeTruthy();
  await pair("04-shell");
  const kept = one(shell);
  await click(chat);
  await click(home);
  await screen.rerender(view(true));
  await screen.rerender(view(false));
  expect(one(shell)).toBe(kept);
  window.dispatchEvent(
    new MessageEvent("message", {
      source: (kept as HTMLIFrameElement).contentWindow,
      origin: "null",
      data: { type: "rubato-app", id: "go", method: "apps.open", params: { appId: "lunch" } },
    }),
  );
  await expect.poll(() => one(`${lunch} iframe`)).toBeTruthy();
  const launched = one(`${lunch} iframe`);
  await click(chat);
  await click(home);
  await screen.rerender(view(true));
  await screen.rerender(view(false));
  await expect.poll(() => launched?.checkVisibility()).toBe(true);
  expect(one(`${lunch} iframe`)).toBe(launched);
  expect(one(shell)).toBe(kept);
  await click(`${lunch} [aria-label="닫기"]`);
  await click("[data-rubato-room-more]");
  await click("[data-room-reset]");
  await expect.poll(() => one(".room-grid")).toBeTruthy();
  expect(room.shellAppId).toBeNull();
  applyThemePalette("dusk", "dark");
  await page.viewport(960, 540);
  await expect.poll(() => one(".room-dock")!.getBoundingClientRect().bottom).toBeLessThan(540);
}, 40000);

it("keeps the starter widgets inside Room and creates a draft with zero mini apps", async () => {
  const root = document.documentElement;
  const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("segno-thread"));
  const draft = useComposerDraftStore.getState();
  draft.setPrompt(ref, "메모");
  tools.mockImplementation(() => ({ apps: [] }));
  localStorage.setItem("rubato:segno-panel", "closed");
  await setUiLanguage("ko");
  onTestFinished(async () => {
    tools.mockReset();
    draft.setPrompt(ref, "");
    localStorage.clear();
    root.classList.remove("dark");
    applyThemePalette("ocean", "light");
    await setUiLanguage("en");
  });
  await page.viewport(1280, 800);
  await using screen = await render(<MockRoomShell>{null}</MockRoomShell>, { locale: "ko" });
  const one = (selector: string) => screen.container.querySelector<HTMLElement>(selector);
  const click = async (selector: string) => {
    await expect.poll(() => one(selector)).toBeTruthy();
    await page.elementLocator(one(selector)!).click();
  };
  const capture = async (name: string, theme: "ocean" | "nocturne" | "dusk", mode: "light" | "dark") => {
    if (!captureScreenshots) return;
    root.classList.toggle("dark", mode === "dark");
    applyThemePalette(theme, mode);
    await document.fonts.ready;
    await new Promise((resolve) => setTimeout(resolve, 420));
    await page.screenshot({ path: `starter-${name}-${mode}-ko.png` });
  };
  await expect.poll(() => one(".room-portal")).toBeTruthy();
  await capture("portal", "ocean", "light");
  await click(".room-portal");
  const canvas = one(".room-canvas")!;
  expect(canvas.hasAttribute("data-default-wallpaper")).toBe(true);
  expect(canvas.scrollWidth).toBe(canvas.clientWidth);
  expect(canvas.scrollHeight).toBe(canvas.clientHeight);
  expect(canvas.querySelector("[data-launch], iframe")).toBeNull();
  expect(canvas.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(one(".room-today img")).toBeNull();
  expect(one(".room-today")?.textContent).toBe(one(".room-today time")?.textContent);
  expect(one(".room-today time")?.textContent).toMatch(/^\d{2}:\d{2}/);
  expect(getComputedStyle(one(".room-today time")!).fontVariantNumeric).toContain("tabular-nums");
  expect(one('.room-calendar [aria-current="date"]')?.textContent).toBe(String(new Date().getDate()));
  await expect.poll(() => one(".room-work")?.textContent).toContain("컴패니언 방 반응형 레이아웃 정리");
  expect(one(".room-work strong")?.textContent).toBe("1");
  const clock = one(".room-today")!.getBoundingClientRect();
  const month = one(".room-calendar")!.getBoundingClientRect();
  const tasks = one(".room-work")!.getBoundingClientRect();
  expect(clock.height).toBeCloseTo(clock.width, 0);
  expect(month.bottom).toBeCloseTo(clock.bottom, 0);
  const records = one(".room-records")!.getBoundingClientRect();
  expect(tasks.top).toBeCloseTo(clock.top, 0);
  expect(tasks.left).toBeGreaterThan(month.right);
  expect(records.top).toBeGreaterThan(clock.bottom);
  expect(records.left).toBeCloseTo(clock.left, 0);
  expect(records.right).toBeCloseTo(month.right, 0);
  await expect.poll(() => one(".room-records")?.textContent).toContain("컴패니언 방 반응형 구조 개편");
  expect(canvas.querySelectorAll(".room-dock button")).toHaveLength(3);
  const tiles = canvas.querySelectorAll<HTMLElement>(".room-dock button .room-tile");
  expect(tiles).toHaveLength(3);
  for (const tile of tiles) {
    expect(tile.offsetWidth).toBeGreaterThanOrEqual(60);
    expect(tile.offsetHeight).toBe(tile.offsetWidth);
    expect(getComputedStyle(tile).backgroundImage).not.toBe("none");
  }
  expect(canvas.querySelector(".room-grid button, .room-grid a, .room-divider")).toBeNull();
  await capture("room", "ocean", "light");
  await capture("room", "nocturne", "dark");
  await click(".room-work");
  await click(".room-today");
  expect(one('[data-room-view="room"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(one("[data-rubato-segno-panel-popover], [data-rubato-segno-side-panel]")).toBeNull();
  expect(one("[data-rubato-room-more]")).toBeNull();
  await page.viewport(960, 540);
  await capture("short", "ocean", "light");
  expect(one(".room-grid")!.getBoundingClientRect().bottom).toBeLessThan(one(".room-dock")!.getBoundingClientRect().top);
  await page.viewport(520, 680);
  await capture("narrow", "dusk", "dark");
  expect(one(".room-work")!.getBoundingClientRect().bottom).toBeLessThan(one(".room-dock")!.getBoundingClientRect().top);
  await click("[data-room-drawer]");
  expect(one(".room-library")?.textContent).toContain("아직 설치한 미니앱이 없습니다.");
  await click("[data-room-create]");
  await expect.poll(() => one('[data-room-view="chat"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toMatch(/^메모\n\n.*미니앱/);
}, 20_000);

it("keeps the starter usable without a task history or character illustration", async () => {
  const panel = vi.spyOn(rubatoCompanion, "panel").mockResolvedValue({ leads: [], held: [], finished: [] });
  localStorage.setItem("rubato:companion-room-illustration", "hidden");
  localStorage.setItem("rubato:segno-panel", "open");
  await setUiLanguage("ko");
  onTestFinished(async () => {
    panel.mockRestore();
    localStorage.clear();
    await setUiLanguage("en");
  });
  await page.viewport(1280, 800);
  await using screen = await render(<MockRoomShell>{null}</MockRoomShell>, { locale: "ko" });
  const one = (selector: string) => screen.container.querySelector<HTMLElement>(selector);
  const recordsWidth = () => one("[data-rubato-segno-side-panel]")?.getBoundingClientRect().width ?? 0;
  await expect.poll(recordsWidth).toBeGreaterThan(0);
  await page.elementLocator(one('[data-room-view="room"]')!).click();
  await expect.poll(recordsWidth).toBe(0);
  await expect.poll(() => one(".room-work strong")?.textContent).toBe("0");
  expect(one(".room-today img")).toBeNull();
  if (captureScreenshots) {
    await document.fonts.ready;
    await new Promise((resolve) => setTimeout(resolve, 420));
    await page.screenshot({ path: "starter-idle-light-ko.png" });
  }
  await page.elementLocator(one("[data-room-chat]")!).click();
  await expect.poll(() => one('[data-room-view="chat"]')?.getAttribute("aria-pressed")).toBe("true");
  await expect.poll(recordsWidth).toBeGreaterThan(0);
});

it("edits a zero-app Room by touch or keyboard, persists the portal, and can undo a reset", async () => {
  const root = document.documentElement;
  const starter = {
    ...starterRoom([]),
    customCss: ":scope { --desktop-tint: teal; }",
    portal: { customCss: ":scope { --portal-tint: violet; }" },
  };
  let room: CompanionRoomState = starter;
  const history: CompanionRoomState[] = [];
  tools.mockImplementation(({ action, companionId: _id, ...args }) => {
    if (action === "set_room") {
      history.push(room);
      room = {
        ...room, ...args, canUndo: true,
        items: args.items ?? (args.items === null ? [] : room.items),
        itemsCustomized: args.items === undefined ? room.itemsCustomized === true : !!args.items,
        dock: args.dock ?? [],
      };
    }
    if (action === "undo_shell") room = history.pop() ?? starter;
    return { apps: [], room };
  });
  localStorage.setItem("rubato:segno-panel", "closed");
  await setUiLanguage("ko");
  onTestFinished(async () => {
    tools.mockReset();
    localStorage.clear();
    root.classList.remove("dark");
    applyThemePalette("ocean", "light");
    await setUiLanguage("en");
  });
  await page.viewport(1280, 800);
  await using screen = await render(<MockRoomShell>{null}</MockRoomShell>, { locale: "ko" });
  const one = (selector: string) => document.querySelector<HTMLElement>(selector);
  const click = async (selector: string) => {
    await expect.poll(() => one(selector)).toBeTruthy();
    await page.elementLocator(one(selector)!).click();
  };
  const pair = async (name: string) => {
    if (!captureScreenshots) return;
    for (const mode of ["light", "dark"] as const) {
      root.classList.toggle("dark", mode === "dark");
      applyThemePalette(mode === "dark" ? "nocturne" : "ocean", mode);
      await document.fonts.ready;
      await new Promise(resolve => setTimeout(resolve, 360));
      await page.screenshot({ path: `${name}-${mode}-ko.png` });
    }
  };
  await expect.poll(() => one(".room-portal")).toBeTruthy();
  expect(getComputedStyle(one(".room-portal")!).getPropertyValue("--portal-tint").trim()).toBe("violet");
  expect(getComputedStyle(root).getPropertyValue("--portal-tint")).toBe("");
  await click(".room-portal");
  await expect.poll(() => one("[data-room-edit]")).toBeTruthy();
  const desktopTint = () => getComputedStyle(one(".room-canvas")!).getPropertyValue("--desktop-tint").trim();
  expect(desktopTint()).toBe("teal");
  expect(getComputedStyle(root).getPropertyValue("--desktop-tint")).toBe("");
  await userEvent.hover(one(".room-today")!);
  await commands.pointerDown();
  try {
    await expect.poll(() => one(".room-grid[data-edit]")).toBeTruthy();
  } finally {
    await commands.pointerUp();
  }
  await pair("edit-mode");
  const task = DEFAULT_ROOM_BUILTIN_ITEMS.find(item=>item.builtin==="tasks")!;
  one(`[data-item="${task.id}"] .room-move`)!.focus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(()=>room.items.find(i=>i.id===task.id)?.y).toBe(task.y + 1);
  await click("[data-room-tool=undo]");
  await expect.poll(()=>room.itemsCustomized).toBeUndefined();
  await click("[data-room-tool=gallery]");
  await expect.poll(() => document.querySelectorAll("[data-add-builtin]").length).toBe(COMPANION_ROOM_BUILTIN_WIDGETS.length);
  await pair("widget-gallery");
  await click("[data-add-builtin=calendar]");
  await expect.poll(() => room.items.length).toBe(DEFAULT_ROOM_BUILTIN_ITEMS.length + 1);
  const id = room.items.at(-1)!.id;
  await click(`[data-item="${id}"] [data-remove]`);
  await expect.poll(() => room.items.length).toBe(DEFAULT_ROOM_BUILTIN_ITEMS.length);
  for(const item of DEFAULT_ROOM_BUILTIN_ITEMS) await click(`[data-item="${item.id}"] [data-remove]`);
  await expect.poll(()=>room.items.length).toBe(0);
  expect(one(".room-grid [data-item]")).toBeNull();
  await click("[data-room-tool=undo]");
  await expect.poll(()=>room.items.length).toBe(1);
  await click("[data-room-tool=reset]");
  await click("[data-room-defaults]");
  await expect.poll(()=>document.querySelectorAll(".room-grid [data-item]").length).toBe(DEFAULT_ROOM_BUILTIN_ITEMS.length);
  await expect.poll(desktopTint).toBe("");
  await click("[data-room-tool=wallpaper]");
  await click("[data-finish=tide]");
  await click("[data-apply-room]");
  await expect.poll(() => room.wallpaper).toContain("gradient");
  await click("[data-room-tool=editPortal]");
  await page.elementLocator(one("[data-portal-title]")!).fill("세뇨의 작업실");
  await page.elementLocator(one("[data-portal-subtitle]")!).fill("오늘의 작업과 기록");
  await click("[data-finish=eclipse]");
  await click("[data-portal-icon=book]");
  await click("[data-show-preview]");
  await pair("portal-editor");
  await click("[data-apply-room]");
  await expect.poll(() => room.portal?.showPreview).toBe(false);
  await click("[data-room-tool=reset]");
  await click("[data-room-defaults]");
  await expect.poll(() => room.portal).toBeNull();
  expect(room.itemsCustomized).toBe(false);
  await click("[data-room-tool=undo]");
  await expect.poll(() => room.portal?.title).toBe("세뇨의 작업실");
  await click("[data-room-edit]");
  expect(one(".room-grid[data-edit]")).toBeNull();
  await click("[data-room-chat]");
  await expect.poll(() => one("[data-rubato-room-portal]")?.textContent).toContain("오늘의 작업과 기록");
  expect(one(".room-portal-label .room-tile svg")).toBeTruthy();
  await pair("custom-portal");
}, 40_000);

it("adopts only non-fetching CSS and removes just that sheet when the owner leaves", () => {
  const before = [...document.adoptedStyleSheets];
  const remove = adoptRubatoCss(`
    @import "https://media.invalid/import.css";
    @font-face { font-family: probe; src: url(https://media.invalid/font); }
    @keyframes test { to { background: url(https://media.invalid/keyframe); } }
    :root {
      --safe-theme-css: teal;
      --image: u\\72l(https://media.invalid/escaped);
      background: var(--missing, image-set("https://media.invalid/photo" 1x));
      background-color: transparent;
      @media (min-width: 0px) { cursor: url(https://media.invalid/cursor), auto; }
    }
  `);
  try {
    const sheet = document.adoptedStyleSheets.at(-1)!;
    expect(Array.from(sheet.cssRules, rule => rule.cssText).join("")).not.toContain("media.invalid");
    expect(getComputedStyle(document.documentElement).getPropertyValue("--safe-theme-css").trim()).toBe("teal");
  } finally {
    remove?.();
  }
  expect([...document.adoptedStyleSheets]).toEqual(before);
});

function Host() {
  useRubatoAppThemeSync();
  return null;
}

it("lets Settings supersede one host revision and restores native chrome until the next save", async () => {
  const native = vi.fn(async () => {});
  vi.stubGlobal("desktopBridge", { setTheme: native, getLocalEnvironmentBootstraps: () => [] });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    readTheme.mockReset();
    localStorage.clear();
    refreshTheme();
  });
  setTheme("ocean");
  setAppearanceMode("dark");
  const root = document.documentElement;
  const host = { themeId: "dusk", appearance: "light", updatedAt: "first" };
  readTheme.mockReturnValue({ theme: host });
  await using screen = await render(<Host />);
  await expect.poll(() => root.dataset.themeId).toBe("dusk");
  expect(native).toHaveBeenLastCalledWith("light");
  refreshTheme();
  await Promise.resolve();
  expect(root.dataset.themeId).toBe("dusk");
  setTheme("moss");
  await Promise.resolve();
  expect(root.dataset.themeId).toBe("moss");
  expect(root.classList.contains("dark")).toBe(true);
  expect(native).toHaveBeenLastCalledWith("dark");
  await screen.rerender(null);
  await screen.rerender(<Host />);
  expect(root.dataset.themeId).toBe("moss");
  readTheme.mockReturnValue({ theme: { ...host, updatedAt: "second" } });
  await expect.poll(() => root.dataset.themeId, { timeout: 7_500 }).toBe("dusk");
  expect(native).toHaveBeenLastCalledWith("light");
  setAppearanceMode("light");
  await Promise.resolve();
  expect(root.dataset.themeId).toBe("moss");
  expect(root.classList.contains("dark")).toBe(false);
}, 15_000);

it("paints the host theme outside the Room, including undo and full reset", async () => {
  refreshTheme();
  const root = document.documentElement;
  const base = () => [
    root.dataset.themeId,
    root.classList.contains("dark"),
    ...RUBATO_THEME_OVERRIDE_TOKENS.map((key) =>
      root.style.getPropertyValue(getThemeColorVariable(key)),
    ),
  ];
  const before = base();
  const state = {
    themeId: "dusk",
    appearance: "light",
    overrides: Object.fromEntries(RUBATO_THEME_OVERRIDE_TOKENS.map((key) => [key, "steelblue"])),
    customCss: ":root { --test-tint: steelblue; }",
  };
  readTheme.mockReturnValue({ theme: state });
  onTestFinished(() => {
    readTheme.mockReset();
  });
  await using screen = await render(<Host />);
  await expect.poll(() => root.dataset.themeId).toBe(state.themeId);
  expect(readTheme).toHaveBeenCalledWith({ action: "get" });
  expect(root.classList.contains("dark")).toBe(false);
  expect(base().slice(2)).toEqual(RUBATO_THEME_OVERRIDE_TOKENS.map(() => "steelblue"));
  expect(getComputedStyle(root).getPropertyValue("--test-tint").trim()).toBe("steelblue");
  expect(document.querySelector("style[data-rubato-app-theme]")).toBeNull();
  // An undo can restore a different palette without the previous inline overrides or style.
  readTheme.mockReturnValue({ theme: { themeId: "moss", appearance: "dark" } });
  await expect.poll(() => root.dataset.themeId, { timeout: 7_500 }).toBe("moss");
  expect(root.classList.contains("dark")).toBe(true);
  expect(base()).not.toContain("steelblue");
  expect(getComputedStyle(root).getPropertyValue("--test-tint")).toBe("");
  expect(document.querySelector("style[data-rubato-app-theme]")).toBeNull();
  readTheme.mockReturnValue({ theme: { themeId: null, appearance: null } });
  await expect.poll(base, { timeout: 7_500 }).toEqual(before);
  expect(document.querySelector("style[data-rubato-app-theme]")).toBeNull();
}, 20_000);

it("scopes companion wallpaper, bubble colors and accents to the active chat", async () => {
  const env = EnvironmentId.make("local");
  const threadId = ThreadId.make("segno-thread");
  const root = document.documentElement;
  const theme = {
    wallpaper:
      "radial-gradient(ellipse at 82% 18%, rgb(94, 68, 151), rgb(19, 73, 93) 56%, rgb(20, 25, 46))",
    sentBubble: "rgb(110, 75, 201)",
    sentBubbleText: "rgb(253, 251, 255)",
    receivedBubble: "rgb(21, 77, 79)",
    receivedBubbleText: "rgb(216, 253, 242)",
    accent: "rgb(186, 160, 251)",
  };
  tools.mockReturnValue({ apps: [], room: { ...starterRoom([]), chatTheme: theme } });
  localStorage.setItem("rubato:segno-panel", "closed");
  await setUiLanguage("ko");
  root.classList.add("dark");
  applyThemePalette("nocturne", "dark");
  onTestFinished(async () => {
    tools.mockReset();
    localStorage.clear();
    root.classList.remove("dark");
    applyThemePalette("ocean", "light");
    await setUiLanguage("en");
  });
  await page.viewport(1280, 800);
  await using screen = await render(
    <MockRoomShell>
      <RubatoSegnoChat
        entries={sampleEntries}
        working={false}
        cwd={undefined}
        environmentId={env}
        bottomInset={72}
        threadId={threadId}
        threadKey={scopedThreadKey(scopeThreadRef(env, threadId))}
      />
    </MockRoomShell>,
    { locale: "ko" },
  );
  const one = (selector: string) => screen.container.querySelector<HTMLElement>(selector);
  await expect
    .poll(() => one("[data-rubato-chat-wallpaper]")?.style.background)
    .toContain("radial-gradient");
  for (const [side, color, ink] of [
    ["me", theme.sentBubble, theme.sentBubbleText],
    ["segno", theme.receivedBubble, theme.receivedBubbleText],
  ] as const) {
    const bubble = () => one(`[data-side="${side}"] [data-rubato-segno-bubble]`);
    await expect.poll(() => bubble() && getComputedStyle(bubble()!).backgroundColor).toBe(color);
    expect(getComputedStyle(bubble()!).color).toBe(ink);
    expect(getComputedStyle(bubble()!.querySelector("p")!).color).toBe(ink);
  }
  expect(getComputedStyle(one("[data-rubato-segno-chat]")!).getPropertyValue("--primary")).toBe(
    theme.accent,
  );
  expect(root.style.getPropertyValue("--rb-chat-sent")).toBe("");
  if (captureScreenshots) {
    await document.fonts.ready;
    await new Promise((resolve) => setTimeout(resolve, 800));
    await page.screenshot({ path: "custom-chat-theme-dark-ko.png" });
  }
  // A failed signed image should expose the original canvas, not a broken-image icon.
  const room = starterRoom([]);
  tools.mockReturnValue({
    apps: [],
    room: { ...room, chatTheme: { ...theme, wallpaper: "sky.png", wallpaperUrl: artDataUrl } },
  });
  const photo = () => one("[data-rubato-chat-wallpaper] img");
  await expect
    .poll(() => photo()?.getAttribute("src"), { timeout: 6_000 })
    .toBe(new URL(artDataUrl, window.location.origin).href);
  photo()!.dispatchEvent(new Event("error"));
  await expect.poll(() => one("[data-rubato-chat-wallpaper]")).toBeNull();
  tools.mockReturnValue({ apps: [], room: { ...room, chatTheme: null } });
  const chat = one("[data-rubato-segno-chat]")!;
  await expect
    .poll(() => chat.style.getPropertyValue("--rb-chat-sent"), { timeout: 6_000 })
    .toBe("");
  expect(chat.style.getPropertyValue("--primary")).toBe("");
  expect(one("[data-rubato-chat-wallpaper]")).toBeNull();
}, 20_000);
