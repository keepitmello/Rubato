import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "../../composerDraftStore";
import type { ReactNode } from "react";
import "~/index.css";
import "~/rubatoPolish.css";
import { applyThemePalette } from "../../themePalette";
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
        { id: "segno", title: "세뇨", threadId: "segno-thread", settings: { enabled: true }, pictureSet: false },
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

it("renders the Dynamic Companion OS Tab Shell with uncluttered header, visual icon grid, side-by-side split view, dedicated app tabs, Activity persistence, and apps.open bridge", async () => {
  const environmentId = EnvironmentId.make("local");
  const threadId = ThreadId.make("segno-thread");
  const ref = scopeThreadRef(environmentId, threadId);
  const draft = useComposerDraftStore.getState();
  draft.setPrompt(ref, "메모");
  const appsList = [
    { id: "lunch", name: "점심 지도", version: "1", description: "가 보고 싶은 동네 맛집 3곳", icon: "🗺️", mode: "server", permissions: [], status: "running", pinned: true, lastOpenedAt: null },
    { id: "desktop", name: "바탕화면", version: "1", description: "오늘 일정과 미니앱 바로가기", icon: "🏠", mode: "static", permissions: [], status: "ready", pinned: false, lastOpenedAt: null },
    { id: "diary", name: "오늘의 일기", version: "1", description: "컴패니언과 기록하는 하루 일기", icon: "📖", mode: "static", permissions: [], status: "ready", pinned: false, lastOpenedAt: null },
    { id: "budget", name: "가계부", version: "1", description: "이번 달 식비와 고정 지출 정리", icon: "💰", mode: "static", permissions: [], status: "stopped", pinned: false, lastOpenedAt: null },
  ];
  let tabsState = [
    { id: "chat", kind: "chat", label: "Chat" },
    { id: "apps", kind: "apps", label: "Mini apps" },
    { id: "desktop", kind: "app", label: "바탕화면", appId: "desktop", icon: "🏠" },
  ];
  let defaultTabState = "chat";
  const themeBridgeScript = `
    parent.postMessage({type:'rubato-app',id:'1',method:'theme',params:{}}, '*');
    onmessage = ({data}) => {
      const theme = data.theme || data.result;
      if (theme?.mode) {
        document.documentElement.style.setProperty('--bg', theme.colors?.background || (theme.mode === 'dark' ? '#121318' : '#f8fafc'));
        document.documentElement.style.setProperty('--fg', theme.colors?.foreground || (theme.mode === 'dark' ? '#eef1f6' : '#0f172a'));
        document.documentElement.style.setProperty('--card', theme.colors?.card || (theme.mode === 'dark' ? '#1a1c24' : '#ffffff'));
        document.documentElement.style.setProperty('--bd', theme.colors?.border || (theme.mode === 'dark' ? '#2c3040' : '#e2e8f0'));
        document.documentElement.style.setProperty('--primary', theme.colors?.primary || '#3b82f6');
        parent.postMessage({type:'rubato-app',id:'2',method:'message',params:{text:theme.mode+':'+theme.locale}}, '*');
      }
    };
  `;
  const lunchHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;padding:20px;font:14px/1.5 system-ui,sans-serif;background:var(--bg,#f8fafc);color:var(--fg,#0f172a)}
    .head{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}
    .badge{font-size:12px;padding:2px 8px;border-radius:6px;border:1px solid var(--bd,#e2e8f0);opacity:.8}
    .card{padding:14px 16px;border-radius:12px;border:1px solid var(--bd,#e2e8f0);background:var(--card,#fff);margin-bottom:10px}
    h3{margin:0 0 4px;font-size:15px}p{margin:0;opacity:.75;font-size:13px}
  </style></head><body>
    <div class="head"><strong>성수 · 을지로 점심 목록</strong><span class="badge">3곳 저장됨</span></div>
    <div class="card"><h3>성수 칼국수</h3><p>점심 추천 · 도보 6분 · 바지락 칼국수</p></div>
    <div class="card"><h3>을지로 커피</h3><p>핸드드립 · 조용한 자리 · 콘센트 있음</p></div>
    <div class="card"><h3>광화문 우동</h3><p>비 오는 날 추천 · 점심 웨이팅 10분</p></div>
    <script>${themeBridgeScript}</script></body></html>`;
  const desktopHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;padding:28px 32px;font:14px/1.5 system-ui,sans-serif;background:var(--bg,#f8fafc);color:var(--fg,#0f172a)}
    .wrap{max-width:860px;margin:0 auto}
    h1{margin:0 0 6px;font-size:20px;font-weight:600}
    .sub{margin:0 0 22px;opacity:.7;font-size:13px}
    .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
    .tile{padding:16px;border-radius:12px;border:1px solid var(--bd,#e2e8f0);background:var(--card,#fff);cursor:pointer;text-align:left;color:inherit}
    .tile strong{display:block;margin-top:10px;font-size:14px}
    .tile span{display:block;margin-top:3px;font-size:12px;opacity:.72}
    .ico{font-size:24px}
  </style></head><body><div class="wrap">
    <h1>좋은 아침이에요, 세뇨의 바탕화면</h1>
    <p class="sub">자주 쓰는 미니앱과 오늘 일정 요약을 한곳에 모아 두었어요.</p>
    <div class="grid">
      <button id="open-lunch" class="tile" onclick="parent.postMessage({type:'rubato-app',id:'open-1',method:'apps.open',params:{appId:'lunch',mode:'split'}}, '*')">
        <div class="ico">🗺️</div><strong>점심 지도</strong><span>저장한 맛집 3곳 · 옆에서 열기</span>
      </button>
      <div class="tile"><div class="ico">📖</div><strong>오늘의 일기</strong><span>어제 기록 1건 완료</span></div>
      <div class="tile"><div class="ico">💰</div><strong>가계부</strong><span>이번 주 식비 64,000원</span></div>
    </div>
    <script>${themeBridgeScript}</script></div></body></html>`;
  tools.mockImplementation(({ action, appId, pinned, tabs, defaultTab }) => {
    if (action === "open") {
      const target = appsList.find((item) => item.id === appId) ?? appsList[0]!;
      const doc = target.id === "desktop" ? desktopHtml : lunchHtml;
      return { app: { ...target }, url: `data:text/html,${encodeURIComponent(doc)}` };
    }
    if (action === "pin") {
      const target = appsList.find((item) => item.id === appId);
      if (target) target.pinned = pinned;
    }
    if (action === "set_tabs") {
      if (Array.isArray(tabs)) tabsState = tabs;
      if (typeof defaultTab === "string") defaultTabState = defaultTab;
      return { tabs: tabsState, defaultTab: defaultTabState };
    }
    if (action === "list") return { apps: appsList.map((item) => ({ ...item })), tabs: [...tabsState], defaultTab: defaultTabState };
    return { result: true };
  });
  const entries = sampleEntries.slice(0, 3).map((entry, i) => entry.kind === "message" ? {
    ...entry, message: { ...entry.message, role: i ? "assistant" as const : "user" as const,
      text: ["우리 자주 가는 동네 맛집을 지도에 모아 보고 싶어.", "지난번에 이야기한 세 곳을 넣었어요. 갈 때마다 한 곳씩 더해 봐요.", "[[rubato-app:lunch]]"][i]! },
  } : entry);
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
    <HiddenThreadContext value={hidden}>
      <MockRoomShell>
        <RubatoSegnoChat entries={entries} working={false} cwd={undefined}
          environmentId={environmentId} bottomInset={72} threadId={threadId} threadKey={scopedThreadKey(ref)} />
      </MockRoomShell>
    </HiddenThreadContext>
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

  const runner = "[data-rubato-app-window]";
  const card = "[data-rubato-app-card]";
  await expect.poll(() => screen.container.querySelector(card)?.textContent).toContain("점심 지도");
  await expect.poll(() => one("[data-rubato-segno-art][data-shown]")).toBeTruthy();

  // 1) Uncluttered header: dynamic tab bar + '+' + single '···' menu (search button moved into '···').
  expect(one('header button[aria-label="대화 검색"]')).toBeNull();
  expect(one('[data-rubato-room-tab="chat"]')?.textContent).toContain("대화");
  expect(one('[data-rubato-room-tab="apps"]')?.textContent).toContain("미니앱");
  expect(one('[data-rubato-room-tab="desktop"]')?.textContent).toContain("바탕화면");
  await click("[data-rubato-room-more]");
  await expect.poll(() => one("[data-rubato-room-menu-search]")).toBeTruthy();
  expect(one("[data-rubato-room-menu-timeline]")).toBeTruthy();
  expect(one("[data-rubato-room-menu-illustration]")).toBeTruthy();
  await capture("01-chat-header-menu-light-ko");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => one("[data-rubato-room-menu-search]")).toBeNull();

  // 2) Visual icon grid ('미니앱' tab): spacious tiles, no forced '최근 사용' section, tile menu adds to top tabs.
  await click('[data-rubato-room-tab="apps"]');
  await expect.poll(() => one("[data-rubato-app-grid]")).toBeTruthy();
  expect(one("[data-rubato-apps-canvas]")?.textContent).toContain("점심 지도");
  expect(one("[data-rubato-apps-canvas]")?.textContent).toContain("오늘의 일기");
  expect(one("[data-rubato-apps-canvas]")?.textContent).not.toContain("최근 사용");
  expect(one("[data-rubato-apps-canvas]")?.textContent).not.toContain("최근에 쓴 미니앱");
  await capture("02-apps-grid-light-ko");

  // Add '점심 지도' to top tabs via tile context menu -> set_tabs updates tab bar.
  await click('[data-rubato-app-tile-menu="lunch"]');
  await expect.poll(() => [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes("상단 탭에 추가"))).toBeTruthy();
  await page.elementLocator([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("상단 탭에 추가"))!).click();
  await expect.poll(() => one('[data-rubato-room-tab="lunch"]')).toBeTruthy();

  // 3) Side-by-side split view from Chat tab Launch Card: live chat + composer on left, mini-app on right.
  await click('[data-rubato-room-tab="chat"]');
  await click(card);
  const delivered = (text: string) => tools.mock.calls.some(([input]) => input.action === "host" && input.params.text === text);
  await expect.poll(() => one(`${runner}[data-mode="split"] iframe`)).toBeTruthy();
  await expect.poll(() => delivered("light:ko")).toBe(true);
  const splitRunner = one(`${runner}[data-mode="split"]`)!;
  expect(splitRunner.hasAttribute("data-side-by-side")).toBe(true);
  const composerRect = one('[data-chat-composer-surface]')!.getBoundingClientRect();
  const splitRect = splitRunner.getBoundingClientRect();
  expect(composerRect.right).toBeLessThanOrEqual(splitRect.left + 1);
  const iframeEl = one(`${runner}[data-mode="split"] iframe`) as HTMLIFrameElement;
  expect(iframeEl.getAttribute("sandbox")).toContain("allow-same-origin");
  expect(iframeEl.getAttribute("sandbox")).toContain("allow-popups");
  expect(iframeEl.getAttribute("sandbox")).toContain("allow-popups-to-escape-sandbox");
  expect(iframeEl.getAttribute("allow")).toContain("clipboard-write");
  expect(iframeEl.getAttribute("allow")).toContain("geolocation");
  await capture("03-chat-split-light-ko");

  // Preserve iframe state via Activity across BOTH tab switches AND thread switches!
  const lunchFrame = iframeEl;
  await click('[data-rubato-room-tab="apps"]');
  await click('[data-rubato-room-tab="chat"]');
  expect(one(`${runner}[data-mode="split"] iframe`)).toBe(lunchFrame);
  await screen.rerender(view(true));
  expect(one(`${runner}[data-mode="split"] iframe`)).toBe(lunchFrame);
  await screen.rerender(view(false));
  expect(one(`${runner}[data-mode="split"] iframe`)).toBe(lunchFrame);
  expect(tools.mock.calls.filter(([input]) => input.action === "open").length).toBe(1);

  // Fullscreen expand/exit, reload, restart, tweak draft on left without closing split view.
  await click(`${runner}[data-mode="split"] [aria-label="전체 화면으로 보기"]`);
  expect(one(`${runner}[data-full]`)!.getBoundingClientRect().width).toBeGreaterThanOrEqual(1278);
  await click(`${runner}[data-full] [aria-label="전체 화면 종료"]`);
  expect(one(`${runner}[data-mode="split"] iframe`)).toBe(lunchFrame);
  await click(`${runner}[data-mode="split"] [aria-label="새로고침"]`);
  await expect.poll(() => tools.mock.calls.filter(([input]) => input.action === "open").length).toBe(2);
  await click(`${runner}[data-mode="split"] [aria-label="다시 시작"]`);
  await expect.poll(() => tools.mock.calls.some(([input]) => input.action === "restart")).toBe(true);
  await click(`${runner}[data-mode="split"] [aria-label="변경 요청하기"]`);
  expect(draft.getComposerDraft(ref)?.prompt).toContain("메모\n\n‘점심 지도’ 미니앱에서 바꾸고 싶은 게 있어요.");
  expect(one(`${runner}[data-mode="split"]`)).not.toBeNull();

  // 4) Dedicated kind:"app" tab ('🏠 바탕화면') fills main room canvas with slim top strip!
  await click('[data-rubato-room-tab="desktop"]');
  await expect.poll(() => one(`${runner}[data-mode="canvas"] iframe`)).toBeTruthy();
  const canvasRect = one(`${runner}[data-mode="canvas"]`)!.getBoundingClientRect();
  expect(canvasRect.width).toBeGreaterThanOrEqual(1200);
  await capture("04-app-tab-canvas-light-ko");

  // Switch to Dark Nocturne and capture all 4 views in dark mode!
  root.classList.add("dark");
  applyThemePalette("nocturne", "dark");
  await expect.poll(() => delivered("dark:ko")).toBe(true);
  await capture("04-app-tab-canvas-dark-ko");

  await click('[data-rubato-room-tab="apps"]');
  await expect.poll(() => one("[data-rubato-app-grid]")).toBeTruthy();
  await capture("02-apps-grid-dark-ko");

  await click('[data-rubato-room-tab="chat"]');
  await expect.poll(() => one(`${runner}[data-mode="split"]`)?.checkVisibility()).toBe(true);
  await capture("03-chat-split-dark-ko");

  // Close split view -> back to calm uncluttered Chat tab with Segno + '···' menu.
  await click(`${runner}[data-mode="split"] [aria-label="닫기"]`);
  await expect.poll(() => one(`${runner}[data-mode="split"]`)?.checkVisibility() ?? false).toBe(false);
  await click("[data-rubato-room-more]");
  await expect.poll(() => one("[data-rubato-room-menu-search]")).toBeTruthy();
  await capture("01-chat-header-menu-dark-ko");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => one("[data-rubato-room-menu-search]")).toBeNull();

  // Test '+' tab customization popover: remove a custom tab.
  await click("[data-rubato-tab-customize]");
  await expect.poll(() => one("[data-rubato-tab-editor]")).toBeTruthy();
  await click('[data-rubato-tab-editor-row="lunch"] button[aria-label="탭에서 빼기"]');
  await expect.poll(() => one('[data-rubato-room-tab="lunch"]')).toBeNull();
});
