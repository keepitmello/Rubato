// The timeline rail at an ordinary thread's left edge (user 1d2f3875: "타임라인이 무수하게 쌓여있는데
// 날짜 단위로 간격? 구분되는 단위를 좀 두고").
//
// T3's TimelineMinimap fits every turn into one column the height of the screen, so once a thread runs
// to a few hundred turns its marks touch and the pointer can no longer pick one. The thread draws
// Rubato's rail in its place (overlay RubatoTimelineRail.tsx): marks keep their spacing, the rail
// scrolls past its height and follows the reader, and a new day starts with the day's name. The
// thread hands the rail each turn's time from its user message. Companion rooms have their own
// day-at-a-time rail and search only the messages actually shown as bubbles.
export const timelineRailOverlays = [
  'apps/web/src/components/chat/rubatoWheelZoom.ts',
  'apps/web/src/components/chat/RubatoRoomFind.tsx',
  'apps/web/src/components/chat/RubatoRoomRail.tsx',
  'apps/web/src/components/chat/RubatoRoomRail.css',
  'apps/web/src/components/chat/RubatoRoomRail.browser.test.tsx',
  'apps/web/src/components/chat/RubatoTimelineRows.tsx',
  'apps/web/src/components/chat/RubatoTimeline.browser.test.tsx',
  'apps/web/src/components/chat/rubatoTimelineTestHarness.tsx',
  'apps/web/src/components/chat/RubatoStreamingConcurrency.browser.test.tsx',
  'apps/web/src/components/chat/RubatoTimelineRail.tsx',
  'apps/web/src/components/chat/RubatoTimelineRail.test.tsx',
  'apps/web/src/components/chat/rubatoTimelineRail.logic.ts',
  'apps/web/src/components/chat/rubatoTimelineRail.logic.test.ts',
];

export const timelineRailEdits = {
  'apps/web/src/components/chat/threadFindHighlights.ts': [
    ['  const rowBox = row.getBoundingClientRect();\n  if (matches.length === 0 || rowBox.bottom < zone.top || rowBox.top > zone.bottom) return;',
      '  if (!matches.length) return;\n  const rowBox = row.getBoundingClientRect();\n  if (rowBox.bottom < zone.top || rowBox.top > zone.bottom) return;','replace'],
  ],
  'apps/web/src/components/chat/ZoomableImage.tsx': [
    ['import { flushSync } from "react-dom";', 'import { flushSync } from "react-dom";\nimport { wheelZoom } from "./rubatoWheelZoom";','replace'],
    ['    const wheel = (event: WheelEvent) => {', '    const pinch = wheelZoom(zoom, MAX_ZOOM, changeZoom);\n    const wheel = (event: WheelEvent) => {','replace'],
    ['      changeZoom(zoom * Math.exp(-delta * 0.01), {', '      pinch.push(delta, {','replace'],
    ['      viewport.removeEventListener("wheel", wheel);', '      pinch.cancel();\n      viewport.removeEventListener("wheel", wheel);','replace'],
  ],
  'apps/web/src/components/ChatView.tsx': [
    ['      gaps: historyGaps,\n      onLoadEarlier: (throughEntryId, runId) => {\n',
      '      gaps: historyGaps,\n'
      + '      onLoadRecent: (throughEntryId: string) => {\n'
      + '        void loadEarlierThreadHistory({\n'
      + '          environmentId: routeThreadDetailRef.environmentId,\n'
      + '          input: { threadId: routeThreadDetailRef.threadId, throughEntryId },\n'
      + '        });\n'
      + '      },\n'
      + '      onLoadEarlier: (throughEntryId, runId) => {\n', 'replace'],
    // Keep the shared find store and keyboard shortcuts. The companion room supplies its own
    // full-history results instead of also searching work, tools and hidden reasoning.
    ['  const threadFindEnabled = isServerThread && serverConfig?.threadFind === true;\n',
      '  const threadFindEnabled = isServerThread && (rubatoCompanionOverlay || serverConfig?.threadFind === true);\n', 'replace'],
    ['        if (!isServerThread || serverConfig?.threadFind !== true || activeThreadKey === null)\n',
      '        if (!threadFindEnabled || activeThreadKey === null)\n', 'replace'],
    ['              enabled: threadFindEnabled,\n',
      '              enabled: threadFindEnabled && !rubatoCompanionOverlay,\n', 'replace'],
  ],
  'apps/web/src/components/chat/ChatHeader.tsx': [
    ['        rightPanelOpen ? "pr-10" : "pr-24",\n',
      '        isCompanionThread(activeThreadId) ? "pr-0" : rightPanelOpen ? "pr-10" : "pr-24",\n', 'replace'],
    ['import { cn } from "~/lib/utils";\n',
      'import { RubatoRoomSearchButton } from "./RubatoRoomFind";\n'],
    ['      {isServerThread ? <GuestShareIndicator threadRef={activeThreadRef} /> : null}\n',
      '      {isCompanionThread(activeThreadId) && onFindInThread ? (\n'
      + '        <RubatoRoomSearchButton onClick={() => onFindInThread(activeThreadRef)} />\n'
      + '      ) : null}\n'],
  ],
  'apps/web/src/components/chat/MessagesTimeline.tsx': [
    ['import { TimelineMinimap } from "./TimelineMinimap";\n',
      'import { RubatoTimelineRail } from "./RubatoTimelineRail";\n'
      + 'import { rubatoTimelineItemTimes } from "./rubatoTimelineRail.logic";\n', 'replace'],
    ['ComponentRef<typeof TimelineMinimap>', 'ComponentRef<typeof RubatoTimelineRail>', 'replace'],
    ['            <TimelineMinimap\n', '            <RubatoTimelineRail\n', 'replace'],
    ['              hitStrip={minimapHitStrip}\n',
      '              times={rubatoTimelineItemTimes(rows, minimapItems)}\n'],
    ['            data-assistant-citation-viewport="true"\n',
      '            data-rubato-section="messages"\n'],

    // Keep row policy out of the virtualizer. Wake rows need a marker on the outer frame.
    ['import { UserMessageRow } from "./TimelineUserMessageRow";\n',
      'import { RubatoTurnRewind, RubatoUserRow, useRubatoRowState } from "./RubatoTimelineRows";\n', 'replace'],
    ['  const isExpandedToolGroup = row.kind === "work" && row.isExpandedToolGroup;\n',
      '  const rubatoRow = useRubatoRowState(row);\n'],
    ['      )}\n      data-timeline-row-id={row.id}\n',
      '        rubatoRow.droppedClass,\n      )}\n      data-rubato-wake-row={rubatoRow.wake}\n      data-timeline-row-id={row.id}\n', 'replace'],
    ['<UserMessageRow row={row} />', '<RubatoUserRow row={row} />', 'replace'],
    ['          className="ms-auto"\n        />\n      </div>\n      {loading ? <WorkHistorySkeleton /> : null}',
      '          className="ms-auto"\n        />\n        <RubatoTurnRewind row={row} />\n      </div>\n      {loading ? <WorkHistorySkeleton /> : null}', 'replace'],
  ],
};

// Registered by goat-perf alongside the server paging budget. Keep follow disabled until
// the newly prepended rows have really laid out, not just until the request finishes.
export const timelineHistoryEdits = [
  [
    `  const [fullscreenAppRowId, setFullscreenAppRowId] = useState<string | null>(null);`,
    `  const [fullscreenAppRowId, setFullscreenAppRowId] = useState<string | null>(null);
  const [historyLoadSettling, setHistoryLoadSettling] = useState(false);
  if (historyControls?.loading && !historyLoadSettling) setHistoryLoadSettling(true);`,
    'replace',
  ],
  [
    `    setPositionedThreadKey(null);
    setSettlingListIdentity(listIdentityKey);`,
    `    setPositionedThreadKey(null);
    setSettlingListIdentity(listIdentityKey);
    setHistoryLoadSettling(false);`,
    'replace',
  ],
  [
    `    if (laidOutData === rows) {
      setSettlingListIdentity((current) => (current === listIdentityKey ? null : current));
      if (historyAutoLoadRef.current.phase === "settling") {
        cancelAutoLoadSettleFrame();
        dispatchHistoryAutoLoad("layout-settled");
      }
    }`,
    `    if (laidOutData === rows) {
      setSettlingListIdentity((current) => (current === listIdentityKey ? null : current));
      if (!historyControls?.loading) setHistoryLoadSettling(false);
      if (historyAutoLoadRef.current.phase === "settling") {
        cancelAutoLoadSettleFrame();
        dispatchHistoryAutoLoad("layout-settled");
      }
    }`,
    'replace',
  ],
  [
    `      {historyControls ? <TimelineHistoryControl {...historyControls} /> : null}`,
    `      {historyControls ? (
        <TimelineHistoryControl
          {...historyControls}
          onLoadEarlier={(...args) => {
            navigateTimeline();
            setHistoryLoadSettling(true);
            historyControls.onLoadEarlier(...args);
          }}
        />
      ) : null}`,
    'replace',
  ],
  [
    `    !liveFollowEnabled ||
    fullscreenAppRowId !== null
      ? false`,
    `    !liveFollowEnabled ||
    fullscreenAppRowId !== null ||
    historyControls?.loading ||
    historyLoadSettling
      ? false`,
    'replace',
  ],
];
