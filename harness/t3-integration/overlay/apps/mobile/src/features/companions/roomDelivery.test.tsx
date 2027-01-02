// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { roomTaskHeadline, roomTaskStatus, type PresentationCard } from "@t3tools/shared/rubatoRoomDelivery";
import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { RoomReadReceipt, unreadRow, useDeliveryCopy, useRoomDelivery, useRoomSources } from "./roomDelivery";
import { roomItems } from "./roomModel";
import { PresentationRow, RoomPresentation } from "./RoomPresentation";
import { BubbleCopy, BubbleMarkdown, BubblePlainText, BubbleTap } from "./BubbleMarkdown";
import { copyFor } from "./copy";

const clipboard = vi.hoisted(() => vi.fn());
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: clipboard }));
vi.mock("../../native/SelectableMarkdownText", () => ({ SelectableMarkdownText: ({ markdown, textStyle }: {
  markdown: string; textStyle: { color: string; strongColor: string; linkColor: string };
}) => <span data-markdown="" data-ink={textStyle.color} data-bold={textStyle.strongColor} data-link={textStyle.linkColor}>{markdown}</span> }));
vi.mock("../threads/ThreadMarkdownImage", async () => ({ MarkdownImageAvailableWidthContext: (await import("react")).createContext(0) }));
vi.mock("@tabler/icons-react-native/IconCopy", () => ({ default: () => null }));
vi.mock("@tabler/icons-react-native/IconCheck", () => ({ default: () => null }));
const state = vi.hoisted(() => ({ post: vi.fn(), web: vi.fn(), alert: vi.fn(), link: vi.fn(), locale: "en", os: "ios" as "ios" | "android" }));
vi.mock("./rubatoHttp", () => ({ postRubato: state.post }));
vi.mock("gt-react-native", () => ({ useLocale: () => state.locale }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({}) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({ useAppearancePreferences: () => ({ themeAppearance: "dark", themeVariables: {}, fontFamilies: {} }) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children, selectable }: { children: ReactNode; selectable?: boolean }) =>
  <span data-selectable={selectable}>{children}</span> }));
vi.mock("react-native-webview", () => ({ WebView: (props: unknown) => { state.web(props); return <div />; } }));
vi.mock("react-native", () => {
  const container = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return {
    Platform: { get OS() { return state.os; } },
    StyleSheet: { hairlineWidth: 0.5 }, Alert: { alert: state.alert }, Linking: { openURL: state.link },
    Modal: container, View: container, ScrollView: container, ActivityIndicator: () => null,
    TextInput: ({ editable, multiline, value }: { editable: boolean; multiline: boolean; value: string }) =>
      multiline ? <textarea readOnly={!editable} value={value} /> : null,
    Pressable: ({ children, onPress, accessibilityLabel }: { children: ReactNode; onPress: () => void; accessibilityLabel?: string }) =>
      <button type="button" aria-label={accessibilityLabel} onClick={onPress}>{children}</button>,
  };
});

const env = "mac" as EnvironmentId;
const card: PresentationCard = { key: "report", title: "Report", takeaway: "Ready", sessionId: "room", createdAt: 50, updatedAt: 200, resolved: null };
const snapshot = { presentations: [card], asOf: 201, lastReadAt: 10, lastUserMessageAt: 100, unreadCount: 1 };
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  state.locale = "en";
  state.os = "ios";
  vi.resetAllMocks();
});

it.each([true, false])("updates selectable markdown and link ink with the chat theme (sent: %s)", async mine => {
  for (const ink of ["#70393b", "#f1dcfc"]) {
    await act(async () => root.render(<BubbleMarkdown markdown="**Hello** [link](https://example.com)"
      mine={mine} ink={ink} body={{ fontSize: 16, lineHeight: 19 }} contentWidth={240} />));
    const text = host.querySelector<HTMLElement>("[data-markdown]")!;
    expect([text.dataset.ink, text.dataset.bold, text.dataset.link]).toEqual([ink, ink, ink]);
  }
});

it.each(["ios", "android"] as const)("keeps native selection inline and reveals only the tapped bubble's copy action (%s)", async os => {
  state.os = os;
  state.locale = "ko-KR";
  const copy = copyFor(state.locale);
  vi.useFakeTimers();
  clipboard.mockResolvedValue(true);
  const messages = roomItems([
    { id: "me", role: "user", text: "앞쪽 중간 뒤쪽\n![image](t3-context://image)", createdAt: new Date(1).toISOString(), streaming: false },
    { id: "reply", role: "assistant", text: "first\nmiddle\nlast\n\n[report](</private/report.pdf>)", createdAt: new Date(2).toISOString(), streaming: false },
  ], []);
  function Room() {
    const [selected, select] = useState<string | null>(null);
    return messages.map(item => {
      if (item.kind !== "bubble") return null;
      const active = item.id === selected;
      const mine = item.side === "me";
      return <section key={item.id}>
        <BubbleTap id={item.id} active={active} select={select}>
          {mine ? <BubblePlainText text={item.text} active={active} style={{}}>{item.text}</BubblePlainText> :
            <BubbleMarkdown markdown={item.text} body={{ fontSize: 16, lineHeight: 19 }} contentWidth={240} />}
        </BubbleTap>
        {active && <BubbleCopy mine={mine} text={item.text} />}
      </section>;
    });
  }
  await act(async () => root.render(<Room />));
  const buttons = (label: string) => host.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"]`);
  const tap = (index: number) => act(async () => host.querySelectorAll<HTMLButtonElement>("section > button:first-child")[index]!.click());
  const clickCopy = () => act(async () => buttons(copy.copyBubble)[0]!.click());
  expect(host.querySelectorAll("button")).toHaveLength(2);
  expect(buttons(copy.copyBubble)).toHaveLength(0);
  for (const [index, text] of ["앞쪽 중간 뒤쪽", "first\nmiddle\nlast"].entries()) {
    await tap(index);
    expect(clipboard).toHaveBeenCalledTimes(index);
    expect(host.querySelectorAll("button")).toHaveLength(3);
    expect(buttons(copy.copyBubble)).toHaveLength(1);
    if (index === 1) {
      expect(host.querySelector("[data-markdown]")?.textContent).toBe(text);
      expect(host.querySelector("textarea,[data-selectable=true]")).toBeNull();
    } else if (os === "ios") {
      const field = host.querySelector("textarea")!;
      expect(field.readOnly).toBe(true);
      expect(field.value).toBe(text);
    } else expect(host.querySelector("[data-selectable=true]")?.textContent).toBe(text);
    await clickCopy();
    expect(clipboard).toHaveBeenLastCalledWith(text);
    expect(buttons(copy.copied)).toHaveLength(1);
    await act(async () => vi.runAllTimersAsync());
  }
  await tap(1);
  expect(buttons(copy.copyBubble)).toHaveLength(0);
  await tap(0);
  clipboard.mockResolvedValue(false);
  await clickCopy();
  expect(state.alert).toHaveBeenCalledWith(copy.copyFailed);
  expect(buttons(copy.copied)).toHaveLength(0);
});

it("updates a single card in chronological position and marks it by delivery time, not creation", () => {
  const stream = (updatedAt: number) => roomItems([{
    role: "assistant", id: "later", text: "Hello", createdAt: new Date(99).toISOString(), streaming: false,
  }], [], 250, [], [], [{ ...card, updatedAt }]);
  const ids = (at: number) => stream(at).filter((item) => item.kind !== "separator").map((item) => item.id);
  expect(ids(50)).toEqual(["present:report", "later"]);
  expect(ids(200)).toEqual(ids(50));
  const firstVisit = { ...snapshot, lastReadAt: 0, lastUserMessageAt: 0 };
  expect(unreadRow(stream(200), { ...firstVisit, unreadCount: 0 })).toBeUndefined();
  expect(unreadRow(stream(200), firstVisit)).toBe("present:report");
  expect(unreadRow(stream(50), snapshot)).toBeUndefined();
  expect(unreadRow(stream(200), snapshot)).toBe("present:report");
  expect(unreadRow(stream(202), snapshot)).toBeUndefined();
});

it("polls only while active, waits for the bottom and cancels a pending receipt on blur", async () => {
  vi.useFakeTimers();
  state.post.mockImplementation(async (_env, _route, action) => action === "panel" ? { leads: [], finished: [] } : snapshot);
  function Room({ visible, bottom }: { visible: boolean; bottom: boolean }) {
    const { reading, cards } = useRoomDelivery(env, "segno", visible);
    return <RoomReadReceipt environmentId={env} companionId="segno" state={reading}
      active={visible && bottom} items={roomItems([], [], 250, [], [], cards)} />;
  }
  const render = async (visible: boolean, bottom: boolean) => act(async () => root.render(<Room visible={visible} bottom={bottom} />));
  const tick = async (ms = 800) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await render(false, true);
  expect(state.post).not.toHaveBeenCalled();
  await render(true, false);
  await tick();
  expect(state.post).toHaveBeenCalledTimes(2);
  await render(true, true);
  await render(false, true);
  await tick();
  expect(state.post).toHaveBeenCalledTimes(2);
  await render(true, true);
  await tick();
  expect(state.post).toHaveBeenLastCalledWith(env, "/rubato/companion", "markRead", { companionId: "segno", at: snapshot.asOf }, expect.anything());
  state.post.mockResolvedValue({ ...snapshot, unreadCount: 0, lastReadAt: snapshot.asOf, asOf: snapshot.asOf + 1 });
  await tick(3_000);
  await tick();
  expect(state.post.mock.calls.filter(([, , action]) => action === "markRead")).toHaveLength(1);
  state.post.mockResolvedValue({ ...snapshot, presentations: [{ ...card, updatedAt: 303 }], lastReadAt: snapshot.asOf, asOf: 304 });
  await tick(3_000);
  await tick();
  expect(state.post.mock.calls.filter(([, , action]) => action === "markRead")).toHaveLength(2);
});

it("pauses hidden room deliveries behind media or activity until the overlay closes", async () => {
  vi.useFakeTimers();
  let cursor = 201;
  const latest: { current: ReturnType<typeof useRoomDelivery>["reading"] | null } = { current: null };
  state.post.mockImplementation(async (_env, _route, action) => action === "panel"
    ? { leads: [], finished: [] } : { ...snapshot, asOf: cursor });
  function Room({ covered }: { covered: boolean }) {
    const { reading } = useRoomDelivery(env, "segno", true, covered);
    latest.current = reading;
    return null;
  }
  const render = (covered: boolean) => act(async () => root.render(<Room covered={covered} />));
  const count = (action: string) => state.post.mock.calls.filter(([, , kind]) => kind === action).length;
  const counts = () => [count("presentations"), count("panel")];
  await render(false);
  expect(counts()).toEqual([1, 1]);
  expect(latest.current?.getSnapshot()?.asOf).toBe(201);
  await render(true);
  cursor = 300;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(counts()).toEqual([1, 1]);
  expect(latest.current?.getSnapshot()?.asOf).toBe(201);
  await render(false);
  expect(counts()).toEqual([2, 2]);
  expect(latest.current?.getSnapshot()?.asOf).toBe(300);
});

it("does not acknowledge a reply first rendered behind the room records or artwork sheet", async () => {
  vi.useFakeTimers();
  state.post.mockImplementation(async (_env, _route, action) => action === "panel" ? { leads: [], finished: [] } :
    action === "presentations" ? { ...snapshot, presentations: [] } : { proposals: [] });
  const items = roomItems([{
    role: "assistant", id: "reply", text: "Ready", createdAt: new Date(200).toISOString(), streaming: false,
  }], [], 250);
  function Room({ covered, arrived }: { covered: boolean; arrived: boolean }) {
    const { reading } = useRoomSources(env, "friend", true, covered);
    return <RoomReadReceipt environmentId={env} companionId="friend" state={reading}
      active covered={covered} items={arrived ? items : []} />;
  }
  const render = (covered: boolean, arrived: boolean) =>
    act(async () => root.render(<Room covered={covered} arrived={arrived} />));
  const receipts = () => state.post.mock.calls.filter(([, , action]) => action === "markRead");
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  await render(false, false); // The delivery cursor arrives before the thread's message.
  await render(true, false);
  await render(true, true); // The feed catches up underneath the open sheet.
  await tick();
  expect(receipts()).toHaveLength(0);
  await render(false, true);
  await tick();
  expect(receipts()).toHaveLength(1);
  expect(receipts()[0]?.[3]).toEqual({ companionId: "friend", at: snapshot.asOf });
  await render(true, true);
  await render(false, true);
  await tick();
  expect(receipts()).toHaveLength(1); // Reopening the same sheet and cursor adds no receipt.
});

it("keeps arrivals unread until the full-screen proposal review closes", async () => {
  vi.useFakeTimers();
  let asOf = 201;
  state.post.mockImplementation(async (_env, _route, action) => action === "panel" ? { leads: [], finished: [] } : { ...snapshot, presentations: [], asOf });
  function Room({ reviewing }: { reviewing: boolean }) {
    const { reading } = useRoomDelivery(env, "segno", true);
    const items = roomItems([{
      role: "assistant", id: String(asOf), text: "Ready", createdAt: new Date(asOf - 1).toISOString(), streaming: false,
    }], [], 500);
    return <RoomReadReceipt environmentId={env} companionId="segno" state={reading}
      active covered={reviewing} items={items} />;
  }
  const render = (reviewing: boolean) => act(async () => root.render(<Room reviewing={reviewing} />));
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const receipts = () => state.post.mock.calls.filter(([, , action]) => action === "markRead");
  await render(false);
  await tick(300);
  await render(true);
  asOf = 401;
  await render(true);
  await tick(3_000);
  await tick(800);
  expect(receipts()).toHaveLength(0);
  await render(false);
  await tick(800);
  expect(receipts()).toHaveLength(1);
  expect(receipts()[0]?.[3]).toEqual({ companionId: "segno", at: 401 });
});

it("keeps the room content steady through idle read-cursor refreshes", async () => {
  vi.useFakeTimers();
  let asOf = snapshot.asOf;
  state.post.mockImplementation(async (_env, _route, action) => {
    if (action === "panel") return { leads: [], finished: [] };
    if (action === "markRead") return {};
    asOf += 3_000;
    return { ...snapshot, unreadCount: 0, asOf };
  });
  let roomRenders = 0;
  function Room() {
    roomRenders += 1;
    const { reading, cards } = useRoomDelivery(env, "segno", true);
    return <RoomReadReceipt environmentId={env} companionId="segno" state={reading}
      active items={roomItems([], [], 250, [], [], cards)} />;
  }
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const reads = (action: string) => state.post.mock.calls.filter(([, , kind]) => kind === action).length;
  await act(async () => root.render(<Room />));
  await tick(6_000);
  const renders = roomRenders;
  const polls = reads("presentations");
  expect(reads("markRead")).toBe(1);
  for (let i = 0; i < 20; i += 1) await tick(3_000);
  expect(reads("presentations") - polls).toBe(20);
  expect(roomRenders).toBe(renders);
  expect(reads("markRead")).toBe(1);
});

it("polls active titles without reply text, then drops the dock when the last lead finishes", async () => {
  vi.useFakeTimers();
  state.locale = "ko";
  const lead = { sessionId: "a", title: "자료 확인", since: 100, state: "running", summary: "본문" };
  const queued = { ...lead, sessionId: "b", title: "다음 작업", since: null, state: "queued" };
  let leads = [queued, lead];
  const finished = [{ ...lead, outcome: "completed", at: Date.now() }];
  state.post.mockImplementation(async (_env, _route, action) => action === "panel" ? { leads, finished } : snapshot);
  function Room() {
    const { tasks } = useRoomDelivery(env, "segno", true);
    const label = useDeliveryCopy();
    const current = roomTaskHeadline(tasks);
    return current ? <span>{current.title} · {roomTaskStatus(current, label, tasks.length)}</span> : null;
  }
  await act(async () => root.render(<Room />));
  expect(host.textContent).toContain("자료 확인");
  expect(host.textContent).toContain("2");
  leads = [lead, { ...queued, state: "asked" }];
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  expect(host.textContent).toContain("다음 작업");
  expect(host.textContent).not.toContain("자료 확인");
  leads = [];
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  expect(host.childElementCount).toBe(0);
});

it("preserves the takeaway and localizes the answered badge without a T3 catalog hash", async () => {
  state.locale = "ko";
  const answered = { ...card, resolved: { actionId: "yes", replyText: "Approved", at: 230 } };
  await act(async () => root.render(<PresentationRow card={answered} onOpen={vi.fn()} />));
  expect(host.textContent).toContain(card.takeaway);
  expect(host.textContent).toContain(dictionary.exact.Answered);
  expect(host.textContent).not.toContain(answered.resolved.replyText);
});

it("isolates HTML and requires a native confirmation before one versioned choice", async () => {
  const page = { ...card, html: '<script>window.postMessage("approve")</script>', actions: [
    { kind: "choose", id: "yes", label: "Approve", replyText: "Send this version" },
    { kind: "open", id: "info", label: "Details", target: "https://example.org/info" },
    { kind: "open", id: "unsafe", label: "Hidden", target: "file:///tmp/report" },
  ] };
  state.post.mockResolvedValue({ presentation: page });
  state.link.mockResolvedValue(undefined);
  const chosen = vi.fn();
  const close = vi.fn();
  await act(async () => root.render(<RoomPresentation card={card} environmentId={env} companionId="segno" onChosen={chosen} onClose={close} />));
  const web = state.web.mock.calls[0]![0];
  expect(web.source.html).toContain('sandbox="allow-scripts"');
  expect(web.source.html).toContain("color-scheme:dark");
  expect(web.source.html).not.toContain("<script>");
  expect(web.onMessage).toBeUndefined();
  expect(web.onShouldStartLoadWithRequest({ url: "https://example.org" })).toBe(false);
  expect(host.textContent).not.toContain("Hidden");
  const click = (label: string) => act(async () => [...host.querySelectorAll("button")].find((node) => node.textContent?.startsWith(label))!.click());
  await click("Details");
  expect(state.link).toHaveBeenCalledWith("https://example.org/info");
  await click("Approve");
  expect(state.post).toHaveBeenCalledTimes(1);
  const [, reply, buttons] = state.alert.mock.calls[0]!;
  expect(reply).toBe("Send this version");
  await act(async () => { buttons[1].onPress(); buttons[1].onPress(); });
  expect(state.post).toHaveBeenCalledTimes(2);
  expect(state.post).toHaveBeenLastCalledWith(env, "/rubato/companion", "choose", {
    companionId: "segno", key: card.key, actionId: "yes", updatedAt: card.updatedAt,
  });
  expect(chosen).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it.each(["report", "next"])("keeps the newly opened %s card on screen when an earlier choice returns", async (nextKey) => {
  const cards = [card, { ...card, key: "next", title: "Next report" }];
  const nextCard = cards.find((entry) => entry.key === nextKey)!;
  const chosen = vi.fn();
  let settle!: () => void;
  state.post.mockImplementation((_env, _route, action, input) => {
    const selected = cards.find((item) => item.key === input.key)!;
    if (action === "choose") return new Promise((resolve) => {
      settle = () => resolve({ presentation: selected });
    });
    return Promise.resolve({ presentation: { ...selected, html: "<p>Hi</p>", actions: [
      { kind: "choose", id: "yes", label: "Approve", replyText: "Yes" },
    ] } });
  });
  function Room() {
    const [selected, setSelected] = useState<PresentationCard | null>(card);
    return selected
      ? <RoomPresentation key={selected.key} card={selected} environmentId={env} companionId="segno"
          onChosen={chosen} onClose={() => setSelected(null)} />
      : <button onClick={() => setSelected(nextCard)}>Open next</button>;
  }
  const click = (label: string) => act(async () => [...host.querySelectorAll("button")].find((node) => node.textContent === label)!.click());
  await act(async () => root.render(<Room />));
  await click("Approve");
  await act(async () => { state.alert.mock.calls[0]![2][1].onPress(); });
  await click("Close");
  await click("Open next");
  expect(host.textContent).toContain(nextCard.title);
  await act(async () => { settle(); });
  expect(host.textContent).toContain(nextCard.title);
  expect(chosen).toHaveBeenCalledExactlyOnceWith(card);
});

it("omits iOS-only dataDetectorTypes on Android and disables multi-window WebViews", async () => {
  const page = { ...card, html: "<p>Hi</p>", actions: [] };
  state.post.mockResolvedValue({ presentation: page });
  state.os = "android";
  await act(async () => root.render(<RoomPresentation card={card} environmentId={env} companionId="segno" onChosen={vi.fn()} onClose={vi.fn()} />));
  expect(state.web.mock.calls[0]![0]).toMatchObject({ dataDetectorTypes: undefined, setSupportMultipleWindows: false });
  await act(async () => root.unmount());
  root = createRoot(host);
  state.web.mockClear();
  state.os = "ios";
  await act(async () => root.render(<RoomPresentation card={card} environmentId={env} companionId="segno" onChosen={vi.fn()} onClose={vi.fn()} />));
  expect(state.web.mock.calls[0]![0]).toMatchObject({ dataDetectorTypes: "none", setSupportMultipleWindows: false });
});

it.each(["close", "removed"])("resumes hidden task polling when the full-screen presentation ends (%s)", async (end) => {
  vi.useFakeTimers();
  let cards = [card];
  const lead = { sessionId: "a", title: "Check", since: 100, state: "running" };
  state.post.mockImplementation(async (_env, _route, action) => {
    if (action === "presentations") return { ...snapshot, presentations: cards };
    if (action === "presentation") return { presentation: { ...cards[0], html: "<p>Report</p>", actions: [] } };
    if (action === "panel") return { leads: [lead], finished: [] };
    return { proposals: [] };
  });
  function Room() {
    const room = useRoomSources(env, "friend", true, false);
    return room.selected ? <RoomPresentation environmentId={env} companionId="friend" card={room.selected}
      onChosen={room.chosen} onClose={() => room.setPresentKey(null)} />
      : room.cards.map(item => <PresentationRow key={item.key} card={item} onOpen={room.setPresentKey} />);
  }
  const count = (kind: string) => state.post.mock.calls.filter(([, , action]) => action === kind).length;
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await act(async () => root.render(<Room />));
  const click = () => act(async () => host.querySelector("button")!.click());
  await click(); // Open the report using its real timeline row.
  state.post.mockClear();
  cards = [{ ...card, title: "Revised", updatedAt: card.updatedAt + 1 }];
  await tick(60_000);
  expect(host.textContent).toContain("Revised"); // The displayed document still follows remote revisions.
  expect(count("presentations")).toBeGreaterThan(0);
  expect(count("panel")).toBe(0);
  if (end === "close") await click();
  else { cards = []; await tick(3_000); }
  expect(count("panel")).toBe(1); // No wait for the next interval on return to the room.
});
