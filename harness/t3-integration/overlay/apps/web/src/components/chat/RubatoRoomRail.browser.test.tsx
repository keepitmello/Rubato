import { Profiler } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_RESOLVED_KEYBINDINGS, isMacPlatform } from "@t3tools/shared/keybindings";
import { INDEX_FADE_MS, INDEX_LINGER_MS, companionDayKey } from "@t3tools/shared/rubatoCompanionTimelineUi";
import "~/index.css";
import "~/rubatoPolish.css";
import { applyThemePalette } from "../../themePalette";
import { setUiLanguage } from "../../rubatoI18n";
import type { TimelineEntry } from "../../session-logic";
import { render } from "../../../test/render";
import { RubatoSegnoChat } from "./RubatoSegnoChat";
import { RubatoRoomSearchButton } from "./RubatoRoomFind";
import { closeThreadFind, openThreadFind } from "./threadFindStore";
import { RubatoRoomProgress } from "./RubatoRoomProgress";
import { RubatoRoomRail } from "./RubatoRoomRail";
import { useChatShortcuts } from "./useChatShortcuts";
import type { CompanionTimeline } from "@t3tools/shared/rubatoCompanionTimeline";

const dayKey = "2026-12-23";
const at = new Date(2026, 11, 23, 12, 10).toISOString();
const server = vi.hoisted(() => vi.fn());

function RoomHeader({ threadKey }: { threadKey: string }) {
  const open = () => openThreadFind(threadKey);
  useChatShortcuts({
    enabled: true,
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    scriptKeybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false, terminalOpen: false, previewFocus: false, previewOpen: false,
      isWeb: false, isDesktop: true, modelPickerOpen: false,
    }),
    threadFindActive: true,
    composerRef: { current: null },
    branchToolbarRef: { current: null },
    closeThreadFind,
    commands: { "chat.find": open },
    fallback: () => undefined,
  });
  return (
    <header className="flex h-12 shrink-0 items-center justify-end px-4">
      <RubatoRoomSearchButton onClick={open} />
    </header>
  );
}

vi.mock("../../state/rubatoHttp", async (original) => ({
  ...(await original<typeof import("../../state/rubatoHttp")>()), postRubato: server,
}));
vi.mock("../../state/rubatoCompanion", async (original) => ({
  ...(await original<typeof import("../../state/rubatoCompanion")>()),
  useRubatoCompanion: () => ({ companions: [] }),
}));
const timeline: CompanionTimeline = {
  dayKey,
  days: ["2026-12-21", "2026-12-22", dayKey].map((key, i) => ({
    dayKey: key, turnCount: 24, eventCount: 3, firstAt: at, lastAt: at, matchCount: i === 0 ? 2 : 0,
  })),
  ticks: Array.from({ length: 24 }, (_, i) => ({
    entryId: String(i), messageId: String(i), createdAt: at, role: "user", preview: `Message ${i}`,
    ...([2, 11, 19].includes(i) ? { event: {
      id: String(i), source: "model", kind: i === 19 ? "companion" : "user", title: "점심 회의",
      summary: "금요일 시연 순서와 역할 분담", startedAt: at, updatedAt: at,
    } } : {}),
  })),
  matches: [],
};

it("keeps 21 marks quiet, previews only on hover and sends a badge past empty days", async () => {
  const onMatch = vi.fn();
  const onFlip = vi.fn();
  const renders = vi.fn();
  const hit = { dayKey, ...timeline.ticks[11]! };
  const older = { ...hit, dayKey: "2026-12-21", entryId: "older" };
  const view = (searching: boolean) => (
    <div data-rubato-segno-room="" style={{ position: "relative", height: 640, width: 900 }}>
      <Profiler id="rail" onRender={renders}><RubatoRoomRail page={timeline} language="ko" now={Date.parse(at)}
        searching={searching} matches={searching ? [older, hit] : []} activeId={searching ? "11" : null}
        onMatch={onMatch} onJump={() => {}} onWheel={() => {}} onFlip={onFlip} /></Profiler>
    </div>
  );
  await using screen = await render(view(false));
  const rail = screen.container.querySelector<HTMLElement>("[data-rubato-room-rail]")!;
  expect(rail.getBoundingClientRect().height).toBe(354);
  expect(rail.querySelectorAll("[data-room-tick]:not([data-event])")).toHaveLength(21);
  expect(rail.querySelector(".rb-room-peek")).toBeNull();
  await userEvent.hover(rail.querySelector<HTMLElement>('[data-room-tick="11"]')!);
  expect(rail.querySelector(".rb-room-peek")?.textContent).toBe("12:10점심 회의");
  expect(rail.querySelector(".rb-room-peek")?.getBoundingClientRect().height).toBe(35);
  const strip = rail.querySelector<HTMLElement>("[role=slider]")!;
  const box = strip.getBoundingClientRect();
  renders.mockClear();
  strip.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientY: box.top + box.height * 11.5 / 24 }));
  await new Promise(requestAnimationFrame);
  expect(renders).not.toHaveBeenCalled();
  await userEvent.hover(rail.querySelector<HTMLElement>('[data-room-tick="12"]')!);
  expect(rail.querySelector(".rb-room-peek")?.textContent).toBe("12:10오후 대화");
  expect(rail.querySelector("[role=slider]")?.getAttribute("aria-valuetext")).toBe("12:10 오후 대화");
  await screen.rerender(view(true));
  const ink = (id: number) => getComputedStyle(rail.querySelector(`[data-room-tick="${id}"] i`)!).backgroundColor;
  await expect.poll(() => ink(2)).toBe(ink(1));
  await expect.poll(() => ink(19)).toBe(ink(1));
  expect(ink(11)).not.toBe(ink(1));
  await screen.getByRole("button", { name: "이전 날" }).click();
  expect(onFlip).toHaveBeenCalledWith("2026-12-22");
  await screen.getByRole("button", { name: "12/21 · 2" }).click();
  expect(onMatch).toHaveBeenCalledWith(older);
});

it("pins the drag across a poll, then clears the index on blur and cancel without jumping again", async () => {
  const onJump = vi.fn();
  const view = (page: CompanionTimeline) => (
    <div data-rubato-segno-room="" style={{ position: "relative", height: 640, width: 900 }}>
      <RubatoRoomRail page={page} language="ko" now={Date.parse(at)} searching={false} matches={[]} activeId={null}
        onMatch={() => {}} onJump={onJump} onWheel={() => {}} onFlip={() => {}} />
    </div>
  );
  await using screen = await render(view(timeline));
  const one = (selector: string) => screen.container.querySelector<HTMLElement>(selector);
  await userEvent.hover(one('[data-room-tick="11"]')!);
  await commands.pointerDown();
  await screen.rerender(view({ ...timeline, ticks: timeline.ticks.slice(3) }));
  await commands.pointerUp();
  expect(onJump).toHaveBeenCalledExactlyOnceWith("11");
  expect(one(".rb-room-peek")?.textContent).toBe("12:10점심 회의");
  window.dispatchEvent(new Event("blur"));
  await expect.poll(() => one(".rb-room-peek")).toBeNull();
  for (const cancel of [() => window.dispatchEvent(new Event("blur")),
    () => one("[role=slider]")!.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }))]) {
    await userEvent.hover(one('[data-room-tick="19"]')!);
    await commands.pointerDown();
    cancel();
    await commands.pointerUp();
    await expect.poll(() => one(".rb-room-peek")).toBeNull();
    expect(onJump).toHaveBeenCalledOnce();
  }
});

it("fits the Korean dock to the composer lane and wraps long titles in the glass sheet", async () => {
  await setUiLanguage("ko");
  onTestFinished(() => setUiLanguage("en"));
  const long = "한글로 적어 둔 긴 작업 제목을 끝까지 확인하기 ".repeat(8).trim();
  const tasks = [{ sessionId: "a", title: long, status: "running" as const, at: Date.parse(at) },
    { sessionId: "b", title: "자료 확인", status: "queued" as const, at: null }];
  await using screen = await render(
    <div data-rubato-segno-room="" style={{ position: "relative", height: 480, width: 840 }}>
      <div className="chat-content-lane" data-composer="" />
      <RubatoRoomProgress tasks={tasks} bottom={32} environmentId={EnvironmentId.make("local")} locale="ko" />
    </div>, { locale: "ko" });
  const bar = screen.container.querySelector<HTMLElement>("[data-rubato-room-progress]")!;
  expect(bar.getBoundingClientRect().width).toBe(screen.container.querySelector("[data-composer]")!.getBoundingClientRect().width);
  expect(bar.textContent).toContain("진행 중 2건");
  await userEvent.click(bar);
  await expect.element(page.getByRole("heading", { name: "진행 현황" })).toBeVisible();
  const row = document.querySelector<HTMLElement>("[data-rubato-progress-task]")!;
  expect(row.textContent).toBe(`${long}12:10 시작진행 중이동`);
  expect(row.querySelector("[translate=no]")!.getBoundingClientRect().height).toBeGreaterThan(30);
  expect(row.tagName).not.toBe("BUTTON");
  if (import.meta.env.VITE_RUBATO_SCREENSHOTS) await page.screenshot({ path: "room-progress.png" });
});

it("opens the companion search, loads a detached match, then highlights the selected day's bubble and rail", async () => {
  const env = EnvironmentId.make("local");
  const id = ThreadId.make("companion-test");
  const key = scopedThreadKey(scopeThreadRef(env, id));
  const date = new Date();
  date.setHours(12, 10, 0, 0);
  const today = companionDayKey(date.getTime());
  const old = new Date(date);
  old.setDate(old.getDate() - 1);
  const yesterday = companionDayKey(old.getTime());
  const messages = [
    "어제 본 사진 다시 찾았어.", "정동진에서 해 뜰 때 찍은 거지?", "응, 이 사진 맞아.", "이번에도 일찍 출발하자.",
    "아침은 역에서 먹자.", "역 안 빵집은 일곱 시에 열어.", "좋아. 점심은 근처에서 먹을게.", "다녀와!",
    "점심 회의 끝났어. 금요일 시연은 내가 맡기로 했어.", "아침에 얘기한 첫 화면은 어땠어?",
    "다들 어제 대화가 바로 떠서 좋대!", "회의 때 정한 대로 대본도 고칠까?",
    "응. 내 부분은 첫 문장만 써 줘.", "“어제 어디까지 얘기했는지 기억나세요?”", "그러고 바로 대화 화면을 여는 거야.",
    "딱 좋아. 그걸로 가자.", "회의 때 쓸 자료도 정리할게.", "고마워!", "저녁엔 뭐 해?", "산책 좀 하려고.",
    "바람이 차니까 목도리 챙겨.", "응, 다녀올게.", "조심히 다녀와.", "이따 보자!",
  ];
  const ticks = timeline.ticks.map((tick, i) => ({
    ...tick, preview: messages[i]!, createdAt: new Date(date.getTime() + i * 60_000).toISOString(),
    role: (i % 2 ? "assistant" : "user") as "assistant" | "user",
  }));
  const prior = [{ ...ticks[0]!, entryId: "old", messageId: "old", preview: "어제 회의", createdAt: old.toISOString() }];
  const entries = (list: typeof ticks): TimelineEntry[] => list.map((tick) => ({
    id: tick.entryId, kind: "message", createdAt: tick.createdAt,
    message: { id: tick.messageId, role: tick.role, text: tick.preview, createdAt: tick.createdAt, streaming: false },
  } as unknown as TimelineEntry));
  server.mockImplementation(async (_env, route, action, input) => {
    if (route !== "/rubato/companion" || action !== "timeline") return {};
    const requested = input.dayKey ?? today;
    const hits = (input.query ? [...prior, ...ticks].filter((tick) => tick.preview.includes(input.query)) : [])
      .map((tick) => ({ ...tick, dayKey: tick.entryId === "old" ? yesterday : today }));
    return {
      days: [yesterday, today].map((key) => ({
        ...timeline.days[0], dayKey: key, matchCount: hits.filter((hit) => hit.dayKey === key).length,
        firstEntryId: key === yesterday ? "old" : "0", firstAt: key === yesterday ? old.toISOString() : date.toISOString(),
      })),
      dayKey: requested, matches: hits, ticks: requested === today ? ticks : prior,
    };
  });
  const root = document.documentElement;
  onTestFinished(async () => {
    closeThreadFind();
    await setUiLanguage("en");
    root.classList.remove("dark");
    applyThemePalette("ocean", "light");
  });
  const onLoadEarlier = vi.fn();
  const onLoadRecent = vi.fn();
  const room = (loaded: boolean) => (
    <div className="flex h-screen flex-col bg-background text-foreground" data-rubato-segno-chat="">
      <RoomHeader threadKey={key} />
      <RubatoSegnoChat entries={entries(loaded ? [...prior, ...ticks] : ticks)}
        threadKey={key} threadId={id} environmentId={env} working={false} cwd={undefined} bottomInset={72}
        historyControls={{ loading: false, hasMoreHistory: !loaded, onLoadEarlier, onLoadRecent }} />
    </div>
  );
  await page.viewport(1276, 786);
  applyThemePalette("ocean", "light");
  await setUiLanguage("ko");
  await using screen = await render(room(false), { locale: "ko" });
  const one = (selector: string) => screen.container.querySelector<HTMLElement>(selector);
  await expect.poll(() => one("[data-event=companion]")).toBeTruthy();
  expect(onLoadRecent.mock.calls).toEqual([["old"]]);
  const capture = async (name: string) => {
    if (!import.meta.env.VITE_RUBATO_SCREENSHOTS) return;
    await document.fonts.ready;
    await page.screenshot({ path: `room-${name}.png` });
  };
  await capture("ocean-light");
  await screen.getByRole("button", { name: "대화 검색" }).click();
  const field = screen.getByRole("searchbox");
  await field.fill("없는 단어");
  await expect.poll(() => one("[data-thread-find-bar]")?.textContent).toContain("0/0");
  await userEvent.keyboard("{Enter}{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${mod}>}f{/${mod}}`);
  await expect.element(field).toBeVisible();
  await field.fill("회의");
  await expect.poll(() => onLoadEarlier.mock.calls).toEqual([["old"]]);
  await screen.rerender(room(true));
  await expect.poll(() => CSS.highlights.get("t3-thread-find-active")?.size).toBe(1);
  expect(one('[data-timeline-row-id="old"]')!.getBoundingClientRect().top).toBeLessThan(300);
  await userEvent.keyboard(`{${mod}>}g{/${mod}}`);
  await expect.poll(() => one('[data-room-tick="8"][data-hit="active"]')).toBeTruthy();
  expect(one("[data-thread-find-bar]")?.textContent).toContain("2/4");
  expect(one(".rb-room-badge")?.textContent).toContain("어제 · 1");
  expect(screen.container.querySelectorAll("[data-hit]")).toHaveLength(3);
  const activeRange = () => [...CSS.highlights.get("t3-thread-find-active")!][0] as Range;
  await expect.poll(() => activeRange()?.toString()).toBe("회의");
  expect(activeRange().getBoundingClientRect().top).toBeLessThan(620);
  root.classList.add("dark");
  for (const theme of ["ocean", "nocturne", "dusk"]) {
    applyThemePalette(theme, "dark");
    await userEvent.hover(one('[data-room-tick="11"]')!);
    const card = one(".rb-room-peek")!;
    expect(card.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(one("[data-rubato-room-rail]")!.getBoundingClientRect().right).toBeLessThan(
      one(".chat-content-lane")!.getBoundingClientRect().left,
    );
    await capture(`${theme}-dark-search`);
  }
  await commands.pointerDown();
  await userEvent.hover(one('[data-room-tick="19"]')!);
  await expect.poll(() => one(".rb-room-peek")?.textContent).toBe("12:29점심 회의");
  await commands.pointerUp();
  await expect.poll(() => one(".rb-room-peek"), { timeout: INDEX_LINGER_MS + INDEX_FADE_MS + 800 }).toBeNull();
  await page.viewport(560, 720);
  await userEvent.hover(one('[data-room-tick="11"]')!);
  expect(one(".rb-room-peek")?.getBoundingClientRect().width).toBe(0);
  expect(one("[data-rubato-room-rail]")!.getBoundingClientRect().right).toBeLessThan(one(".chat-content-lane")!.getBoundingClientRect().left);
  await capture("narrow");
  await screen.getByRole("button", { name: "찾기 닫기" }).click();
  await expect.poll(() => CSS.highlights.has("t3-thread-find-active")).toBe(false);
});
