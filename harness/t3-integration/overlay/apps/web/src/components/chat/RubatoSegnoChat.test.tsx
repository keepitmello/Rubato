// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
import type { PresentationCard, RoomDelivery } from "@t3tools/shared/rubatoRoomDelivery";

import type { TimelineEntry } from "../../session-logic";
import { HiddenThreadContext } from "./backgroundThread";
import { RoomPanelContext } from "./RubatoRoomProgress";

const api = vi.hoisted(() => ({
  presentations: vi.fn<() => Promise<RoomDelivery>>(),
  presentation: vi.fn(),
  roomProposals: vi.fn(),
  choose: vi.fn(),
  markRead: vi.fn(async () => ({})),
  thread: vi.fn(),
  navigate: vi.fn(),
  panel: vi.fn(),
  art: vi.fn(async () => ({ art: { url: "stage.webp" } })),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tanstack/react-router")>(),
  useNavigate: () => api.navigate,
}));
vi.mock("../../state/rubatoCompanion", () => ({
  useReadyEnvironmentId: () => "mac",
  useUiText: (text: string) => text,
  useRubatoCompanion: () => ({ companions: [{ id: "segno", threadId: "segno-thread" }] }),
  rubatoCompanion: { ...api, innerSummaries: async () => ({ spans: [] }) },
}));
vi.mock("../ui/sidebar", () => ({ useSidebar: () => ({ open: false }) }));
vi.mock("./RubatoSegnoPanel", () => ({ useSegnoPanelOpen: () => [false, vi.fn()] }));
vi.mock("../../state/rubatoSidebarCompanionWork", () => ({ useCompanionThreadPlacements: () => ({}) }));
const spanState = vi.hoisted(() => ({ summaries: [] as unknown[] }));
vi.mock("./RubatoSegnoInner", async (importOriginal) => ({
  ...await importOriginal<typeof import("./RubatoSegnoInner")>(),
  useSegnoSpanSummaries: () => spanState.summaries,
  useCompanionLiveWork: () => null,
}));
vi.mock("./RubatoWorkCard", () => ({
  RubatoWorkCard: ({ launch }: { launch: { title: string; sessionId: string } }) => (
    <div data-testid="work-card" data-session={launch.sessionId}>
      {launch.title}
    </div>
  ),
}));
vi.mock("../ChatMarkdown", () => ({ default: ({ text }: { text: string }) => <p>{text}</p> }));

const { RoomApps } = await import("./RubatoCompanionApps");
const { RubatoSegnoChat } = await import("./RubatoSegnoChat");
const { RubatoSegnoSpace } = await import("./RubatoSegnoSpace");

const entry = (id: string, role: "user" | "assistant", minute: number, text: string) =>
  ({
    kind: "message",
    id,
    createdAt: new Date(2026, 10, 2, 9, minute).toISOString(),
    message: { id, role, text, createdAt: new Date(2026, 10, 2, 9, minute).toISOString(), streaming: false },
  }) as unknown as TimelineEntry;
const entries = [
  entry("a", "user", 0, "폴라리스 빼고"),
  entry("b", "assistant", 1, "고쳤어"),
  entry("c", "user", 2, "고마워"),
  entry("d", "assistant", 3, "응"),
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  api.roomProposals.mockResolvedValue({ proposals: [] });
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  spanState.summaries = [];
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/** jsdom lays nothing out: the scroller is 2000px of content in a 500px window. */
function scrollTo(scroller: HTMLElement, top: number) {
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2000 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
  scroller.scrollTop = top;
  act(() => {
    scroller.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    vi.advanceTimersByTime(200);
  });
}

it("can scrub both sides' bubbles before the index arrives and shows Scroll to end only away from the end", () => {
  act(() => root.render(<RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />));
  expect(host.querySelector("[data-testid='timeline-minimap']")).toBeNull();
  expect([...host.querySelectorAll("[data-room-tick]")].map((row) => row.getAttribute("data-room-tick"))).toEqual(["a", "b", "c", "d"]);

  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(scroller, 200);
  const pill = host.querySelector<HTMLButtonElement>("button[aria-label='Scroll to end']");
  expect(pill).not.toBeNull();
  expect(pill!.parentElement!.style.bottom).toBe("84px");

  scroller.scrollTo = vi.fn();
  act(() => pill!.click());
  expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: "smooth" });
  expect(host.querySelector("button[aria-label='Scroll to end']")).toBeNull();

  scrollTo(scroller, 1500);
  expect(host.querySelector("button[aria-label='Scroll to end']")).toBeNull();
});

const render = (list: TimelineEntry[]) =>
  act(() => root.render(<RubatoSegnoChat entries={list} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />));
const pillText = () => host.querySelector("button[aria-label='Scroll to end']")?.textContent ?? null;

it("counts the companion's messages that arrive while the reader is up the conversation", () => {
  render(entries);
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(scroller, 200);
  expect(pillText()).toBe("Scroll to end");

  render([...entries, entry("e", "assistant", 4, "하나 더"), entry("f", "assistant", 5, "또 하나")]);
  expect(pillText()).toBe("2 new messages");

  scrollTo(scroller, 1500);
  expect(pillText()).toBeNull();
  scrollTo(scroller, 200);
  expect(pillText()).toBe("Scroll to end");
});

it("brings the room to the end when the person's own message arrives", () => {
  render(entries);
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(scroller, 200);
  scroller.scrollTo = vi.fn();
  render([...entries, entry("g", "user", 6, "보냈어")]);
  expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: "smooth" });
  expect(pillText()).toBeNull();
});

it("moves the room with page keys when no field has them, and leaves the composer's keys alone", () => {
  render(entries);
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(scroller, 1500);
  scroller.scrollBy = vi.fn();
  scroller.scrollTo = vi.fn();
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true, cancelable: true }));
  });
  expect(scroller.scrollBy).toHaveBeenCalledWith({ top: -340, behavior: "smooth" });
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
  });
  expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

  const field = document.createElement("textarea");
  document.body.append(field);
  act(() => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }));
  });
  expect(scroller.scrollBy).toHaveBeenCalledTimes(1);
  field.remove();
});

it("copies each side's complete bubble and briefly confirms the copy on that button", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  try {
    render(entries);
    const buttons = host.querySelectorAll<HTMLButtonElement>("[data-rubato-segno-actions] > button");
    expect(buttons).toHaveLength(entries.length);
    for (const [index, text] of ["폴라리스 빼고", "고쳤어"].entries()) {
      const button = buttons[index]!;
      await act(async () => button.click());
      expect(writeText).toHaveBeenLastCalledWith(text);
      expect(button.getAttribute("aria-label")).toBe("Copied");
      act(() => vi.runOnlyPendingTimers());
      expect(button.getAttribute("aria-label")).toBe("Copy message");
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("leaves a long press on the text to native selection and keeps the bubble menu on the rim", () => {
  render(entries);
  const bubble = host.querySelector("[data-rubato-segno-bubble]")!;
  const press = (target: Element) => act(() => {
    target.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
    vi.advanceTimersByTime(700);
  });
  const words = bubble.querySelector("p")!;
  press(words);
  expect(words.dispatchEvent(new PointerEvent("contextmenu", {
    pointerType: "touch", bubbles: true, cancelable: true,
  }))).toBe(true);
  expect(host.querySelector("[data-rubato-segno-menu]")).toBeNull();
  press(bubble);
  expect(host.querySelector("[data-rubato-segno-menu]")).not.toBeNull();
});

it("gives both sides' bubbles a menu with Copy, and rewind only to the person's; every bubble carries its time", () => {
  const onRewind = vi.fn();
  act(() =>
    root.render(
      <RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" onRewind={onRewind} />,
    ),
  );
  const bubble = (id: string) =>
    [...host.querySelectorAll("[data-rubato-segno-row]")].find((row) => row.textContent?.includes(id))!.querySelector("[data-rubato-segno-bubble]")!;
  act(() => {
    bubble("고쳤어").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  let menu = host.querySelector("[data-rubato-segno-menu]")!;
  expect([...menu.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Copy"]);
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  act(() => {
    bubble("폴라리스 빼고").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  menu = host.querySelector("[data-rubato-segno-menu]")!;
  expect(host.querySelectorAll("time[data-rubato-segno-at]")).toHaveLength(4);
  // The message names where the rewind lands: no checkpoint is asked for first.
  act(() => menu.querySelector<HTMLButtonElement>("[data-rubato-segno-rewind]")!.click());
  expect(onRewind).toHaveBeenCalledWith("a");
});

it("puts a pencil on the person's bubbles only, and the pencil or the menu turns that bubble into an editor", () => {
  act(() =>
    root.render(
      <RubatoSegnoChat
        entries={entries}
        working={false}
        cwd={undefined}
        bottomInset={80}
        threadId="segno-thread"
        threadKey="env:segno-thread"
        onRewind={() => {}}
      />,
    ),
  );
  const row = (text: string) => [...host.querySelectorAll("[data-rubato-segno-row]")].find((item) => item.textContent?.includes(text))!;
  expect(row("고쳤어").querySelector("[data-rubato-segno-edit]")).toBeNull();
  const pencil = row("폴라리스 빼고").querySelector<HTMLButtonElement>("[data-rubato-segno-edit] button[aria-label='Edit message']");
  expect(pencil).not.toBeNull();
  expect(pencil!.disabled).toBe(false);

  act(() => pencil!.click());
  const editor = host.querySelector<HTMLTextAreaElement>("[data-rubato-segno-editor] textarea");
  expect(editor?.value).toBe("폴라리스 빼고");
  act(() => {
    editor!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(host.querySelector("[data-rubato-segno-editor]")).toBeNull();

  act(() => {
    row("고마워").querySelector("[data-rubato-segno-bubble]")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  act(() => host.querySelector<HTMLButtonElement>("[data-rubato-segno-edit-item]")!.click());
  expect(host.querySelector<HTMLTextAreaElement>("[data-rubato-segno-editor] textarea")?.value).toBe("고마워");
});

it("leaves the pencil out when the room has no edit host to answer it", () => {
  act(() => root.render(<RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />));
  expect(host.querySelector("[data-rubato-segno-edit]")).toBeNull();
});

it("puts a conversation Segno launched below the reply it led to, and a committed record as one grey line", () => {
  const summary = (fields: Record<string, unknown>) => ({ thinking: 0, text: 0, tools: 1, wakes: 0, messages: 0, from: 1, to: 2, ...fields });
  spanState.summaries = [
    null,
    summary({
      launches: [
        { id: "k1", tool: "create", sessionId: "S2", title: "원화 출금 설계", model: null, startsWork: true, at: 1, done: 2, error: null },
        { id: "k-failed", tool: "create", sessionId: null, title: "실패한 호출", model: null, startsWork: true, at: 1, done: 2, error: "read dispatching first" },
        { id: "k-pending", tool: "create", sessionId: null, title: "아직 생성 전", model: null, startsWork: true, at: 1, done: null, error: null },
      ],
      commits: [{ id: "k2", message: "공방 셀러 컨택은 도윤 전화 먼저", files: ["memory/status.md"], sha: "5f8e228", at: new Date(2026, 10, 2, 9, 1).getTime() }],
    }),
    null,
    null,
    null,
  ];
  act(() => root.render(<RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />));
  const lane = host.querySelector(".chat-content-lane")!;
  const order = [...lane.querySelectorAll(":scope > [data-rubato-segno-day] > *")].map((child) =>
    child.querySelector("[data-testid='work-card']") ? "card"
      : child.hasAttribute("data-rubato-segno-memory-change") ? "memory"
      : child.textContent?.includes("고쳤어") ? "reply" : null,
  ).filter(Boolean);
  expect(order).toEqual(["reply", "card", "memory"]);
  expect(lane.querySelector("[data-rubato-segno-span-line]")).toBeNull();
  const line = host.querySelector("[data-rubato-segno-memory-change]")!;
  expect(line.textContent).toContain("Memory changed · “공방 셀러 컨택은 도윤 전화 먼저”");
  expect(host.querySelectorAll("[data-rubato-segno-memory-change]")).toHaveLength(1);
  expect(host.querySelector("[data-testid='work-card']")!.getAttribute("data-session")).toBe("S2");
});

it("opens a companion's tool card while leaving the same text in the person's message alone", () => {
  const app = { id: "lunch", name: "Lunch map", version: "1", description: "Saved places", icon: "map",
    mode: "static" as const, pinned: false, lastOpenedAt: null, status: "ready" as const, permissions: [] };
  const marker = `[[rubato-app:${app.id}]]`;
  const open = vi.fn();
  act(() => root.render(<RoomApps.Provider value={{ apps: [app], open, active: false }}>
    <RubatoSegnoChat entries={[entry("a", "user", 0, marker), entry("b", "assistant", 1, marker)]}
      working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />
  </RoomApps.Provider>));
  expect(host.querySelector('[data-side="me"]')?.textContent).toContain(marker);
  const cards = host.querySelectorAll<HTMLButtonElement>("[data-rubato-app-card]");
  expect(cards).toHaveLength(1);
  act(() => cards[0]!.click());
  expect(open).toHaveBeenCalledWith(app);
});

it("draws the latest three days under their names, one more near the top, and back to an undrawn turn", () => {
  vi.setSystemTime(new Date(2026, 10, 15)); // Same-year day labels omit the year.
  const at = (date: number, hour: number) => new Date(2026, 10, date, hour).toISOString();
  const said = (id: string, role: "user" | "assistant", when: string) =>
    ({ kind: "message", id, createdAt: when, message: { id, role, text: id, createdAt: when, streaming: false } }) as unknown as TimelineEntry;
  const week = [5, 6, 7, 8, 9].flatMap((date) => [said(`q${date}`, "user", at(date, 9)), said(`a${date}`, "assistant", at(date, 10))]);
  act(() => root.render(<RubatoSegnoChat entries={week} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />));
  const drawn = () => [...host.querySelectorAll('[data-side="me"][data-timeline-row-id]')].map((row) => row.getAttribute("data-timeline-row-id"));
  expect(drawn()).toEqual(["q7", "q8", "q9"]);
  expect([...host.querySelectorAll("[data-rubato-segno-day-name]")].map((name) => name.textContent)).toEqual([
    "Saturday, November 7",
    "Sunday, November 8",
    "Monday, November 9",
  ]);
  const marks = () => [...host.querySelectorAll("[data-room-tick]")].map((row) => row.getAttribute("data-room-tick"));
  expect(marks()).toEqual(["q9", "a9"]);

  scrollTo(host.querySelector("[data-rubato-segno-scroller]")!, 100);
  expect(drawn()).toEqual(["q6", "q7", "q8", "q9"]);

  for (let day = 8; day >= 5; day--) {
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')!.click());
    expect(marks()).toEqual([`q${day}`, `a${day}`]);
  }
  expect(drawn()).toEqual(["q5", "q6", "q7", "q8", "q9"]);
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')!.disabled).toBe(true);
});

it("stays at the end when the room's content grows after it opened, and lets go once the reader leaves", () => {
  // Only the lane's own watcher is fired: the room's other observers read entries.
  const watchers: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) {
        if (target.classList.contains("chat-content-lane")) watchers.push(this.callback);
      }
      disconnect() {}
      unobserve() {}
    },
  );
  try {
    render(entries);
    const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
    // The room opened at its end; then a work card and a picture made the lane taller.
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 3000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
    scroller.scrollTop = 1500;
    scroller.scrollTo = vi.fn();
    act(() => watchers.forEach((watch) => watch()));
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 3000, behavior: "instant" });

    // During layout settlement a resize also sends scroll events. A wheel gesture distinguishes the reader.
    act(() => { scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); });
    scrollTo(scroller, 200);
    scroller.scrollTo = vi.fn();
    act(() => watchers.forEach((watch) => watch()));
    expect(scroller.scrollTo).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opens each room fresh at its end, so a room left scrolled up does not hold the next one", () => {
  const luna = [entry("l1", "user", 0, "루나야"), entry("l2", "assistant", 1, "응")];
  render(entries);
  const first = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(first, 200);
  act(() =>
    root.render(<RubatoSegnoChat entries={luna} working={false} cwd={undefined} bottomInset={80} threadId="luna-thread" />),
  );
  const second = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  expect(second).not.toBe(first);
  expect(host.querySelector("button[aria-label='Scroll to end']")).toBeNull();
});

it("opens the single live line to steps and elapsed time, then replaces it with a reply", () => {
  act(() => root.render(<RubatoSegnoChat entries={entries} working cwd={undefined} bottomInset={80} />));
  const line = host.querySelector<HTMLButtonElement>("[data-rubato-segno-writing] > button")!;
  expect(line.textContent).toBe("Thinking…");
  expect(line.closest("[data-rubato-segno-bubble]")).toBeNull();
  expect(host.querySelectorAll("[data-rubato-live-status]")).toHaveLength(1);
  expect(host.querySelector("[data-rubato-segno-span-line]")).toBeNull();
  act(() => line.click());
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector("[data-rubato-segno-line]")).not.toBeNull();
  expect(host.querySelector("[data-rubato-segno-elapsed]")?.textContent).toBeTruthy();
  expect(host.querySelector("[data-rubato-segno-lines] [data-rubato-segno-span-line]")?.textContent).toBe("View activity");
  act(() => line.click());
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector("[data-rubato-segno-lines]")).toBeNull();
  render([...entries, entry("answer", "assistant", 6, "완료")]);
  expect(host.querySelector("[data-rubato-live-status]")).toBeNull();
  expect(host.textContent).toContain("완료");
});

it("keeps structured replies intact and only types out a short conversational pair", () => {
  vi.setSystemTime(new Date(2026, 10, 2, 9, 10));
  const code = "응, 봤어.\n\n이렇게 하면 돼.\n\n```\na\n\nb\n```";
  const history = entry("h", "assistant", 7, code);
  const texts = () =>
    [...host.querySelectorAll("[data-rubato-segno-row][data-side='segno'] [data-rubato-segno-bubble]:not([data-rubato-segno-writing])")].map(
      (bubble) => bubble.textContent,
    );
  const writing = () => host.querySelector("[data-rubato-segno-writing]") !== null;

  render([...entries, history]);
  expect(texts().slice(-1)).toEqual([code]);
  expect(writing()).toBe(false);

  // Just said: the first bubble, the dots, then the next ones.
  render([...entries, history, entry("u", "user", 9, "응"), entry("i", "assistant", 10, "응, 봤어.\n\n저녁은 먹었어?")]);
  expect(texts().slice(-1)).toEqual(["응, 봤어."]);
  expect(writing()).toBe(true);
  act(() => {
    vi.advanceTimersByTime(2500);
  });
  expect(texts().slice(-2)).toEqual(["응, 봤어.", "저녁은 먹었어?"]);
  const rows = [...host.querySelectorAll("[data-rubato-segno-row][data-side='segno']")].slice(-2);
  expect(rows.map((row) => row.hasAttribute("data-group-end"))).toEqual([false, true]);
  expect(rows.map((row) => row.hasAttribute("data-group-start"))).toEqual([true, false]);
  expect(writing()).toBe(false);
});

const env = EnvironmentId.make("mac");
const card: PresentationCard = {
  key: "fee", title: "Fees", takeaway: "One decision", sessionId: "room", resolved: null,
  createdAt: new Date(2026, 10, 2, 9, 4).getTime(), updatedAt: new Date(2026, 10, 2, 9, 4).getTime(),
};
const snapshot: RoomDelivery = {
  presentations: [card], lastReadAt: card.createdAt - 1, lastUserMessageAt: 0, asOf: card.createdAt + 5, unreadCount: 1,
};
const liveRoom = <RubatoSegnoChat entries={entries} working={false} cwd={undefined}
  bottomInset={80} threadId="segno-thread" environmentId={env} />;

it("keeps the loaded message rail available when a presentation is newer than the last chat day", async () => {
  const nextDay = card.createdAt + 24 * 60 * 60 * 1000;
  api.presentations.mockResolvedValue({
    ...snapshot, presentations: [{ ...card, createdAt: nextDay, updatedAt: nextDay }], asOf: nextDay,
  });
  await act(async () => root.render(liveRoom));
  expect(host.querySelector("[data-rubato-present-card]")?.textContent).toContain(card.title);
  expect([...host.querySelectorAll("[data-room-tick]")].map((tick) => tick.getAttribute("data-room-tick")))
    .toEqual(["a", "b", "c", "d"]);
});

it("marks only a foreground visit at the bottom without showing an unread divider in the room", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  api.presentations.mockResolvedValue(snapshot);
  await act(async () => root.render(<HiddenThreadContext.Provider value={true}>{liveRoom}</HiddenThreadContext.Provider>));
  expect(api.presentations).not.toHaveBeenCalled();
  await act(async () => root.render(<HiddenThreadContext.Provider value={false}>{liveRoom}</HiddenThreadContext.Provider>));
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(scroller, 400);
  expect(api.markRead).not.toHaveBeenCalled();
  expect(host.querySelector("[data-rubato-room-unread]")).toBeNull();
  scrollTo(scroller, 1500);
  expect(api.markRead).toHaveBeenCalledWith(env, "segno", snapshot.asOf);
  expect(host.querySelector("[data-rubato-room-unread]")).toBeNull();
  expect(api.choose).not.toHaveBeenCalled();
  expect(host.querySelector("[data-rubato-room-progress]")).toBeNull();
});

it("does not mark a new room reply read behind the proposal review dialog", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const reply = entry("r1", "assistant", 6, "New reply");
  const at = new Date(2026, 10, 2, 9, 6).getTime();
  api.presentations.mockResolvedValue({ ...snapshot, presentations: [], asOf: at - 1, unreadCount: 0 });
  api.roomProposals.mockResolvedValue({ proposals: [{ id: "p1", kind: "piece", status: "open",
    label: "Change", piece: "soul", before: "Old", after: "New", createdAt: 1 }] });
  await act(async () => root.render(liveRoom));
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(scroller, 1500);
  await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-proposal]")!.click());

  api.presentations.mockResolvedValue({ ...snapshot, presentations: [], lastReadAt: at - 1, asOf: at, unreadCount: 1 });
  await act(async () => root.render(<RubatoSegnoChat entries={[...entries, reply]} working={false}
    cwd={undefined} bottomInset={80} threadId="segno-thread" environmentId={env} />));
  await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
  const dialog = document.querySelector<HTMLElement>("[data-rubato-proposal-modal]")!;
  expect(dialog).not.toBeNull();
  expect(api.markRead).not.toHaveBeenCalledWith(env, "segno", at);

  await act(async () => dialog.querySelector<HTMLButtonElement>("header button")!.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
  expect(document.querySelector("[data-rubato-proposal-modal]")).toBeNull();
  expect(api.markRead).toHaveBeenCalledWith(env, "segno", at);
});

it("updates one compact card, opens an isolated document, and sends only a confirmed native choice", async () => {
  const updated = { ...card, title: "New fees", updatedAt: card.updatedAt + 1 };
  api.presentations.mockResolvedValueOnce(snapshot).mockResolvedValue({ ...snapshot, presentations: [updated] });
  api.presentation.mockResolvedValue({ presentation: { ...updated, html: "<p>Free-form</p>",
    actions: [{ id: "go", kind: "choose", label: "Go", replyText: "Confirm the change" }] } });
  const answered = { ...updated, resolved: { actionId: "go", replyText: "Confirm the change", at: snapshot.asOf } };
  api.choose.mockResolvedValue({ presentation: answered });
  await act(async () => root.render(liveRoom));
  const object = host.querySelector<HTMLButtonElement>("[data-rubato-present-card]")!;
  expect(object.textContent).toContain(card.title);
  expect(api.presentation).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  expect(host.querySelectorAll("[data-rubato-present-card]")).toHaveLength(1);
  expect(object.textContent).toContain(updated.title);
  await act(async () => object.click());
  const frame = document.querySelector<HTMLIFrameElement>("[data-rubato-present-modal] iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.srcdoc).toContain("<p>Free-form</p>");
  window.dispatchEvent(new MessageEvent("message", { data: { actionId: "go" } }));
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("[data-rubato-present-actions] button")];
  await act(async () => buttons()[0]!.click());
  expect(document.body.textContent).toContain("Confirm the change");
  expect(api.choose).not.toHaveBeenCalled();
  api.presentations.mockResolvedValue({ ...snapshot, presentations: [answered], unreadCount: 0 });
  await act(async () => buttons().at(-1)!.click());
  expect(api.choose).toHaveBeenCalledTimes(1);
  expect(api.choose).toHaveBeenCalledWith(env, "segno", expect.objectContaining(updated), "go");
  expect(object.textContent).toContain("Answered");
  expect(document.querySelector("[data-rubato-present-modal]")).toBeNull();
});

it("docks only live titles, prioritizes a question and navigates only from its explicit action", async () => {
  api.presentations.mockResolvedValue(snapshot);
  api.thread.mockResolvedValue({ threadId: "work" });
  const lead = { sessionId: "lead", title: "Release", state: "running" as const, since: new Date(2026, 0, 1, 8, 10).getTime(), summary: "Checking" };
  const question = { ...lead, sessionId: "ask", title: "Which version?", state: "asked" as const, since: lead.since + 1000 };
  const finished = [{ ...lead, sessionId: "old", title: "Yesterday", at: Date.now(), outcome: "completed" as const }];
  const render = (leads: (typeof lead | typeof question)[]) => act(async () =>
    root.render(<RoomPanelContext.Provider value={{ leads, finished }}>{liveRoom}</RoomPanelContext.Provider>));
  await render([question, lead]);
  const bar = host.querySelector<HTMLButtonElement>("[data-rubato-room-progress]")!;
  expect(bar.parentElement!.parentElement!.style.bottom).toBe("80px");
  expect(bar.textContent).toBe("Which version?Needs reply");
  await act(async () => bar.click());
  const rows = document.querySelectorAll<HTMLElement>("[data-rubato-progress-task]");
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain("ReleaseStarted at 08:10In progress");
  expect(rows[1]!.textContent).toContain("Which version?");
  expect(document.querySelector("[data-rubato-progress-list]")?.textContent).not.toContain("Checking");
  await act(async () => rows[0]!.click());
  expect(api.thread).not.toHaveBeenCalled();
  await act(async () => rows[0]!.querySelector("button")!.click());
  expect(api.thread).toHaveBeenCalledWith(env, "lead");
  expect(api.navigate).toHaveBeenCalledWith(expect.objectContaining({ params: { environmentId: env, threadId: "work" } }));
  await render([lead, { ...lead, sessionId: "other" }]);
  expect(bar.textContent).toBe("ReleaseIn progress (2)");
  await render([]);
  expect(host.querySelector("[data-rubato-room-progress]")).toBeNull();
});

it("keeps the stage intact behind a modal, without a second progress board over the illustration", async () => {
  api.panel.mockResolvedValue({ leads: [{ sessionId: "lead", title: "Release", state: "running", since: null,
    cwd: null, summary: "Checking" }], finished: [], dismissed: [], held: [] });
  api.presentations.mockResolvedValue(snapshot);
  api.presentation.mockResolvedValue({ presentation: { ...card, html: "<p>Free-form</p>", actions: [] } });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-rubato-segno-space")
      ? new DOMRect(0, 0, 1440, 900) : new DOMRect(104, 0, 780, 900);
  });
  try {
    await act(async () => root.render(<RubatoSegnoSpace>{liveRoom}</RubatoSegnoSpace>));
    const art = host.querySelector("[data-rubato-segno-stage] img");
    expect(art).not.toBeNull();
    expect(host.querySelector("[data-rubato-segno-panel]")).toBeNull();
    expect(host.querySelector("[data-rubato-room-progress]")?.textContent).toBe("ReleaseIn progress");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-present-card]")!.click());
    const popup = document.querySelector("[data-rubato-present-modal]")!;
    expect(host.contains(popup)).toBe(false);
    expect(host.querySelector("[data-rubato-segno-stage] img")).toBe(art);
    await act(async () => popup.querySelector<HTMLButtonElement>("button")!.click());
    expect(host.querySelector("[data-rubato-segno-stage] img")).toBe(art);
    expect(api.choose).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-room-more]")!.click());
    await act(async () => document.querySelector<HTMLElement>("[data-rubato-room-menu-tasks]")!.click());
    expect(document.querySelector("[data-rubato-segno-panel]")?.textContent).toContain("Release");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps live status CSS separate from turn-start user bubbles", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const localPath = resolve(process.cwd(), "src/components/chat/RubatoSegnoChat.css");
  const rootPath = resolve(process.cwd(), "apps/web/src/components/chat/RubatoSegnoChat.css");
  const css = readFileSync(existsSync(localPath) ? localPath : rootPath, "utf8");
  expect(css).not.toContain("[data-rubato-segno-mark]");
  expect(css).toContain("[data-rubato-segno-writing] > button");
  expect(css).not.toContain("[data-rubato-segno-work-mark]");
});

it("snaps instantly instead of gliding when bottomInset changes after open", () => {
  act(() => root.render(<RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={0} threadId="segno-thread" />));
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2400 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
  scroller.scrollTo = vi.fn();

  act(() => root.render(<RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={120} threadId="segno-thread" />));
  expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 2400, behavior: "instant" });
});

it("keeps sticking to the end when a scroll event fires after content grows before ResizeObserver", () => {
  render(entries);
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  // Room settles at the end (scrollTop = 1500 out of 2000 - 500).
  scrollTo(scroller, 1500);
  // Images or work cards expand scrollHeight before ResizeObserver runs, and a scroll event fires.
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 3200 });
  scroller.scrollTo = vi.fn();
  act(() => {
    scroller.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    vi.advanceTimersByTime(200);
  });
  expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 3200, behavior: "instant" });
  expect(pillText()).toBeNull();
});

it("snaps to the end when a room mounted hidden becomes visible", () => {
  act(() =>
    root.render(
      <HiddenThreadContext value={true}>
        <RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />
      </HiddenThreadContext>,
    ),
  );
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2600 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
  scroller.scrollTop = 0;
  scroller.scrollTo = vi.fn();

  act(() =>
    root.render(
      <HiddenThreadContext value={false}>
        <RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />
      </HiddenThreadContext>,
    ),
  );
  expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 2600, behavior: "instant" });
  expect(pillText()).toBeNull();
});

it("keeps the same row DOM on a same-day prepend and skips zero-gap writes", () => {
  render(entries);
  const row = () => host.querySelector('[data-timeline-row-id="b"]');
  const before = row();
  expect(before).not.toBeNull();
  const scroller = host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!;
  scrollTo(scroller, 1500);
  scroller.scrollTo = vi.fn();
  render([entry("previous", "assistant", -1, "earlier"), ...entries]);
  expect(row()).toBe(before);
  expect(scroller.scrollTo).not.toHaveBeenCalled();
});

it("leaves navigation keys to Room home and refreshes chat-only data on return", async () => {
  const page = { days: [], ticks: [], matches: [], dayKey: null };
  const http = await import("../../state/rubatoHttp");
  const post = vi.spyOn(http, "postRubato").mockResolvedValue(page);
  api.presentations.mockResolvedValue({ presentations: [], asOf: 1, unreadCount: 0, lastReadAt: 0, lastUserMessageAt: 0 });
  const count = () => [api.presentations.mock.calls.length, post.mock.calls.filter(([, , action]) => action === "timeline").length];
  const tab = (active: boolean) => act(async () => root.render(
    <RoomApps.Provider value={{ apps: [], open: vi.fn(), active }}>
      <RubatoSegnoChat entries={[]} environmentId={EnvironmentId.make("mac")} threadId="segno-thread"
        working={false} cwd={undefined} bottomInset={80} />
    </RoomApps.Provider>,
  ));
  const pageDownHandled = () => {
    const key = new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true });
    act(() => { document.body.dispatchEvent(key); });
    return key.defaultPrevented;
  };
  await tab(false);
  host.querySelector<HTMLElement>("[data-rubato-segno-scroller]")!.scrollBy = vi.fn();
  expect(pageDownHandled()).toBe(true);
  expect(count()).toEqual([1, 1]);
  await tab(true);
  expect(pageDownHandled()).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(count()).toEqual([1, 1]);
  expect(api.roomProposals).toHaveBeenCalledTimes(1);
  await tab(false);
  expect(pageDownHandled()).toBe(true);
  expect(count()).toEqual([2, 2]);
  expect(api.roomProposals).toHaveBeenCalledTimes(2);
});
