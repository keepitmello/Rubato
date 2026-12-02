// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { HiddenThreadContext } from "./backgroundThread";

vi.mock("../../state/rubatoCompanion", () => ({
  useRubatoCompanion: () => ({ companions: [{ id: "segno", threadId: "segno-thread" }] }),
  rubatoCompanion: { innerSummaries: async () => ({ spans: [] }) },
}));
const spanState = vi.hoisted(() => ({ summaries: [] as unknown[] }));
vi.mock("./RubatoSegnoInner", () => ({
  RubatoSegnoSpanLine: () => null,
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
vi.mock("../ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ render }: { render: React.ReactNode }) => render,
  TooltipPopup: () => null,
}));

const { RubatoSegnoChat } = await import("./RubatoSegnoChat");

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

it("draws the timeline with one mark per turn, and shows Scroll to end only away from the end", () => {
  act(() => root.render(<RubatoSegnoChat entries={entries} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />));
  expect(host.querySelector("[data-testid='timeline-minimap']")).not.toBeNull();
  expect([...host.querySelectorAll("[data-rubato-segno-mark]")].map((row) => row.getAttribute("data-rubato-segno-mark"))).toEqual(["a", "c"]);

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
      launches: [{ id: "k1", tool: "create", sessionId: "S2", title: "원화 출금 설계", model: null, startsWork: true, at: 1, done: 2, error: null }],
      commits: [{ id: "k2", message: "카줌 셀러 컨택은 수찬 전화 먼저", files: ["memory/status.md"], sha: "5f8e228", at: new Date(2026, 10, 2, 9, 1).getTime() }],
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
  const line = host.querySelector("[data-rubato-segno-memory-change]")!;
  expect(line.textContent).toContain("Memory changed · “카줌 셀러 컨택은 수찬 전화 먼저”");
  expect(host.querySelectorAll("[data-rubato-segno-memory-change]")).toHaveLength(1);
  expect(host.querySelector("[data-testid='work-card']")!.getAttribute("data-session")).toBe("S2");
});

it("draws the latest three days under their names, one more near the top, and back to an undrawn turn", () => {
  const at = (date: number, hour: number) => new Date(2026, 10, date, hour).toISOString();
  const said = (id: string, role: "user" | "assistant", when: string) =>
    ({ kind: "message", id, createdAt: when, message: { id, role, text: id, createdAt: when, streaming: false } }) as unknown as TimelineEntry;
  const week = [5, 6, 7, 8, 9].flatMap((date) => [said(`q${date}`, "user", at(date, 9)), said(`a${date}`, "assistant", at(date, 10))]);
  act(() => root.render(<RubatoSegnoChat entries={week} working={false} cwd={undefined} bottomInset={80} threadId="segno-thread" />));
  const drawn = () => [...host.querySelectorAll("[data-rubato-segno-mark]")].map((row) => row.getAttribute("data-rubato-segno-mark"));
  expect(drawn()).toEqual(["q7", "q8", "q9"]);
  expect([...host.querySelectorAll("[data-rubato-segno-day-name]")].map((name) => name.textContent)).toEqual([
    "Saturday, November 7",
    "Sunday, November 8",
    "Monday, November 9",
  ]);
  // The timeline keeps every turn; the two undrawn days are dimmer.
  const strip = (index: number) => host.querySelector(`[data-rail-index="${index}"] [data-minimap-strip]`)!;
  expect(host.querySelectorAll("[data-rail-index]")).toHaveLength(5);
  expect(strip(0).getAttribute("data-pending")).toBe("true");
  expect(strip(2).hasAttribute("data-pending")).toBe(false);

  scrollTo(host.querySelector("[data-rubato-segno-scroller]")!, 100);
  expect(drawn()).toEqual(["q6", "q7", "q8", "q9"]);

  act(() => host.querySelector(`[data-rail-index="0"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(drawn()).toEqual(["q5", "q6", "q7", "q8", "q9"]);
  expect(strip(0).hasAttribute("data-pending")).toBe(false);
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

it("shows Segno's reply of several paragraphs as that many bubbles, typed one after another when it arrives", () => {
  vi.setSystemTime(new Date(2026, 10, 2, 9, 10));
  const said = (id: string, minute: number) => entry(id, "assistant", minute, "응, 봤어.\n\n저녁은 먹었어?\n\n```\na\n\nb\n```");
  const texts = () =>
    [...host.querySelectorAll("[data-rubato-segno-row][data-side='segno'] [data-rubato-segno-bubble]:not([data-rubato-segno-writing])")].map(
      (bubble) => bubble.textContent,
    );
  const writing = () => host.querySelector("[data-rubato-segno-writing]") !== null;

  // From history: all of it at once, one mark, the tail on the last bubble only.
  render([...entries, said("h", 7)]);
  expect(texts().slice(-3)).toEqual(["응, 봤어.", "저녁은 먹었어?", "```\na\n\nb\n```"]);
  const rows = [...host.querySelectorAll("[data-rubato-segno-row][data-side='segno']")].slice(-3);
  expect(rows.map((row) => row.hasAttribute("data-group-end"))).toEqual([false, false, true]);
  expect(rows.map((row) => row.hasAttribute("data-group-start"))).toEqual([true, false, false]);
  expect(writing()).toBe(false);

  // Just said: the first bubble, the dots, then the next ones.
  render([...entries, said("h", 7), entry("u", "user", 9, "응"), said("i", 10)]);
  expect(texts().slice(-1)).toEqual(["응, 봤어."]);
  expect(writing()).toBe(true);
  act(() => {
    vi.advanceTimersByTime(2500);
  });
  expect(texts().slice(-2)).toEqual(["응, 봤어.", "저녁은 먹었어?"]);
  act(() => {
    vi.advanceTimersByTime(2500);
  });
  expect(texts().slice(-3)).toEqual(["응, 봤어.", "저녁은 먹었어?", "```\na\n\nb\n```"]);
  expect(writing()).toBe(false);
});

it("never hides turn-start user bubbles behind the orbit work-mark CSS selector", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const css = readFileSync(resolve(process.cwd(), "src/components/chat/RubatoSegnoChat.css"), "utf8");
  expect(css).not.toContain("[data-rubato-segno-mark]");
  expect(css).toContain("[data-rubato-segno-work-mark]");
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
