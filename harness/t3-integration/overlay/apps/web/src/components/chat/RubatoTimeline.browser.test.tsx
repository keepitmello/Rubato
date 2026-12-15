import {
  EnvironmentId,
  MessageId,
  MIN_CHAT_WIDTH_PERCENT,
  MAX_CHAT_WIDTH_PERCENT,
} from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { type ComponentProps, useRef } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import "~/rubatoSectionScale.css";
import { act, render } from "../../../test/render";
import {
  SECTION_SCALE_MIN,
  SECTION_SCALE_MAX,
  SECTION_SCALE_STEP,
} from "../sidebar/rubatoSectionScale.logic";
import { MessagesTimeline } from "./MessagesTimeline";
import { RubatoTimelineRail } from "./RubatoTimelineRail";
import { RAIL_MARK_SPACING_PX } from "./rubatoTimelineRail.logic";
import { RubatoWorkCard } from "./RubatoWorkCard";
import { ScrollToEndButton } from "./TimelineOverlays";
import { useTimelineFollow } from "./useTimelineFollow";

function random(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
}

const environmentId = EnvironmentId.make("local");
const lookup = vi.hoisted(() =>
  vi.fn(async (env: string, session: string) => ({ threadId: `${env}-${session}` })),
);
vi.mock("../../state/rubatoCompanion", async (original) => ({
  ...(await original<typeof import("../../state/rubatoCompanion")>()),
  rubatoCompanion: { thread: lookup },
}));

it("switches work cards without opening another session's thread", async () => {
  const pick = random(715);
  const card = (sessionId: string, error: string | null) => (
    <RubatoWorkCard
      environmentId={environmentId}
      launch={{
        sessionId,
        title: sessionId,
        tool: pick(2) ? "fork" : "create",
        error,
        model: null,
        startsWork: true,
        pending: false,
        launchedAt: null,
      }}
    />
  );
  await using screen = await render(card("initial", "failed"));
  for (let i = 0; i < 10; i++) {
    const session = `child-${pick(12)}`;
    const error = pick(3) === 0 ? "Launch failed" : null;
    await screen.rerender(card(session, error));
    const open = screen.getByRole("button", { name: "Open thread" });
    expect(screen.container.textContent).toContain(session);
    if (error) {
      expect(screen.container.textContent).toContain(error);
      await expect.element(open).not.toBeInTheDocument();
    } else {
      await open.click();
      expect(screen.router?.state.location.pathname).toBe(`/local/local-${session}`);
    }
  }
});

it("previews and selects the same spaced mark through keyboard jumps and follows after hover", async () => {
  const pick = random(324);
  const items = Array.from({ length: 180 }, (_, i) => ({
    id: `turn-${i}`,
    rowIndex: i,
    userText: `question ${i}`,
    assistantText: `answer ${i}`,
  }));
  const times = items.map((_, i) => new Date(2026, 2, 1 + Math.floor(i / 30)).getTime());
  const select = vi.fn();
  const rail = (currentIndex: number) => (
    <div style={{ position: "relative", height: "90vh" }}>
      <span data-outside="" style={{ position: "fixed", right: 0, top: 0 }}>
        Outside
      </span>
      <RubatoTimelineRail
        items={items}
        times={times}
        hasPersistentGutter
        hitStripWidth={40}
        currentIndex={currentIndex}
        stripMap={new Map()}
        onWheel={() => {}}
        onSelect={select}
      />
    </div>
  );
  await using screen = await render(rail(0));
  const list = screen.container.querySelector<HTMLElement>("[data-rubato-timeline-rail-list]")!;
  const button = list.querySelector("button")!;
  const marks = list.querySelectorAll<HTMLElement>("[data-rail-index]");
  expect(marks.length).toBe(items.length);
  expect(list.querySelectorAll("[data-rubato-rail-day]")).toHaveLength(6);
  expect(marks[0]!.getBoundingClientRect().height).toBe(RAIL_MARK_SPACING_PX);
  await act(() => button.focus());
  let index = 0;
  for (let i = 0; i < 16; i++) {
    const key = ["Home", "End", "ArrowUp", "ArrowDown"][pick(4)]!;
    index =
      key === "Home"
        ? 0
        : key === "End"
          ? items.length - 1
          : Math.min(items.length - 1, Math.max(0, index + (key === "ArrowUp" ? -1 : 1)));
    await userEvent.keyboard(`{${key}}{Enter}`);
    expect(select.mock.lastCall?.[0].id).toBe(items[index]!.id);
    expect(screen.container.querySelector("[data-minimap-preview]")?.textContent).toContain(
      `answer ${index}`,
    );
  }
  await userEvent.keyboard("{Home}");
  await act(() => button.blur());
  await userEvent.hover(marks[0]!);
  await screen.rerender(rail(items.length - 1));
  expect(list.scrollTop).toBeLessThan(list.clientHeight);
  await userEvent.hover(screen.container.querySelector<HTMLElement>("[data-outside]")!);
  await vi.waitFor(() =>
    expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(list.scrollHeight - 1),
  );
});

type Entry = ComponentProps<typeof MessagesTimeline>["timelineEntries"][number];
function entries(count: number): Entry[] {
  return Array.from({ length: count }, (_, i) => {
    const createdAt = new Date(2026, 1, 1, 0, i).toISOString();
    return {
      id: `row-${i}`,
      kind: "message",
      createdAt,
      message: {
        id: MessageId.make(`question-${i}`),
        role: "user",
        text: `Question ${i}`,
        runId: null,
        createdAt,
        updatedAt: createdAt,
        streaming: false,
      },
    };
  });
}
function Thread({ rows }: { rows: Entry[] }) {
  const listRef = useRef<LegendListRef | null>(null);
  const routeThreadKey = "local:timeline-smoke";
  const follow = useTimelineFollow({
    legendListRef: listRef,
    composerTimelineInset: 0,
    routeThreadKey,
    activeThreadKey: routeThreadKey,
    isServerThread: false,
    serverProjection: null,
    threadStatus: "live",
    activeActivityRun: null,
    activeRunningTurnId: null,
    timelineEntries: rows,
    timelineAnchorMessageId: null,
    setTimelineAnchor: () => {},
  });
  return (
    <div className="relative flex h-80 flex-col">
      <MessagesTimeline
        listRef={listRef}
        routeThreadKey={routeThreadKey}
        displayThreadKey={routeThreadKey}
        timelineEntries={rows}
        isWorking={false}
        latestRun={null}
        turnDiffSummaries={[]}
        runs={[]}
        onOpenThread={() => {}}
        onForkFromRun={async () => {}}
        supportsConversationRollback={false}
        onRevertToTurnCount={() => {}}
        isRevertingCheckpoint={false}
        onImageExpand={() => {}}
        activeThreadEnvironmentId={environmentId}
        markdownCwd={undefined}
        resolvedTheme="light"
        timestampFormat="locale"
        workspaceRoot={undefined}
        anchorMessageId={null}
        onAnchorReady={() => {}}
        onAnchorSizeChanged={() => {}}
        contentInsetEndAdjustment={0}
        emptyPlaceholderInset={0}
        liveFollowEnabled={follow.timelineLiveFollowEnabled}
        onIsAtEndChange={follow.onIsAtEndChangeStable}
        onViewportAttach={follow.attachTimelineViewport}
      />
      {follow.showScrollToBottom ? (
        <ScrollToEndButton
          summary={null}
          bottom={4}
          onScrollToEnd={() => follow.scrollToEnd(true)}
        />
      ) : null}
    </div>
  );
}

it("keeps the message lane aligned while resizing, leaves follow on mark jumps and resumes at end", async () => {
  const pick = random(914);
  const root = document.documentElement.style;
  for (const name of ["--chat-width-percent", "--rubato-scale-messages"]) {
    const previous = root.getPropertyValue(name);
    onTestFinished(() => {
      root.setProperty(name, previous);
    });
  }
  await using screen = await render(<Thread rows={entries(30)} />);
  const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const end = screen.getByRole("button", { name: "Scroll to end" });
  const atEnd = () =>
    expect(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight).toBeLessThan(3);
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
  for (let i = 0; i < 3; i++) {
    const index = pick(10);
    screen.container.querySelector<HTMLElement>(`[data-rail-index="${index}"]`)!.click();
    await expect.element(end).toBeVisible();
    await vi.waitFor(() => {
      const target = screen.container.querySelector(`[data-timeline-row-id="row-${index}"]`)!;
      const offset = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      expect(offset).toBeGreaterThanOrEqual(-1);
      expect(offset).toBeLessThan(50);
    });
    for (let j = 0; j < 6; j++) {
      const percent =
        MIN_CHAT_WIDTH_PERCENT + pick(MAX_CHAT_WIDTH_PERCENT - MIN_CHAT_WIDTH_PERCENT + 1);
      const scale =
        (SECTION_SCALE_MIN +
          SECTION_SCALE_STEP *
            pick(1 + (SECTION_SCALE_MAX - SECTION_SCALE_MIN) / SECTION_SCALE_STEP)) /
        100;
      root.setProperty("--chat-width-percent", String(percent));
      root.setProperty("--rubato-scale-messages", String(scale));
      screen.container.style.width = `${500 + pick(1400)}px`;
      await new Promise(requestAnimationFrame);
      const lane = screen.container.querySelector<HTMLElement>(
        '[data-rubato-section="messages"] .messages-timeline-row-frame > .chat-content-lane',
      )!;
      const width = Math.min(
        lane.parentElement!.clientWidth,
        percent * (window.innerWidth * 0.006 + 10.24),
      );
      expect(Number(getComputedStyle(lane).zoom)).toBeCloseTo(scale);
      expect(Math.abs(lane.getBoundingClientRect().width - width)).toBeLessThan(2);
    }
    // Let the list observe the last zoom change before measuring the destination.
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    await end.click();
    await expect.element(end).not.toBeInTheDocument();
    await vi.waitFor(atEnd, { timeout: 2400 });
    const beforeAppend = viewport.scrollHeight;
    await screen.rerender(<Thread rows={entries(32 + i * 2)} />);
    await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(beforeAppend));
    await vi.waitFor(atEnd, { timeout: 2400 });
  }
});
