// The room and timeline share a single live line. Leave T3's disclosure, expanded entries,
// approval surface and completed group summaries in charge of the underlying work.
const chat = 'apps/web/src/components/chat/';
export const liveStatusOverlays = [
  `${chat}RubatoLiveStatusLine.tsx`,
  `${chat}RubatoLiveStatusLine.css`,
  `${chat}RubatoLiveStatusLine.test.tsx`,
  `${chat}RubatoLiveStatusLine.browser.test.tsx`,
];

export const liveStatusEdits = {
  [`${chat}MessagesTimeline.logic.ts`]: [
    // A streaming thought can follow a still-running tool. The tool takes precedence.
    [
      `  const latestRunningToolEntry = latestRunningWork(visibleActiveToolEntries, ({ entry }) =>
    workEntryIsActiveTurnActivity(entry) ? entry : null,
  );
`,
      `  const latestRunningToolEntry =
    latestRunningWork(visibleActiveToolEntries, ({ entry }) =>
      entry.itemType !== "reasoning" && workEntryIsActiveTurnActivity(entry) ? entry : null,
    ) ??
    latestRunningWork(visibleActiveToolEntries, ({ entry }) =>
      workEntryIsActiveTurnActivity(entry) ? entry : null,
    );
`,
      'replace',
    ],
  ],
  [`${chat}TimelineWorkGroupRows.tsx`]: [
    [
      'import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";\n',
      'import { RubatoLiveStatusLine, RubatoLiveWorkRow } from "./RubatoLiveStatusLine";\n',
    ],
    [
      '      ref={animated ? observeVisibleAnimation : undefined}',
      '      data-rubato-live-failed={failed || undefined}\n      ref={animated ? observeVisibleAnimation : undefined}',
      'replace',
    ],
    // The separate timer used to stack above the live row. Setup and compaction still own it.
    [
      '  const shimmer = isPreparingWorktree || compacting;',
      `  const shimmer = isPreparingWorktree || compacting;
  if (!shimmer && !row.agents) return backgroundWorktreeSetup
    ? <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
    : null;`,
      'replace',
    ],
    [
      '  if (isPreparingWorktree || isCompacting) return <WorkLogRow label="" />;\n',
      `  if (isPreparingWorktree || isCompacting) return null;
  // Rubato: single-line live status; only failed groups keep a thinking disclosure (live-status-edits.mjs).
  const rubatoActivity = row.groupId !== undefined ? (
    <LiveActivityRow label={gt\`Tool call failed\`} iconName="brain" failed />
  ) : (
    <RubatoLiveStatusLine label={providerStartingLabel === null ? row.label : m(providerStartingLabel)} />
  );
  if (row.groupId === undefined) return rubatoActivity;
  if (true as boolean) return (
    <button
      type="button"
      className="group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      aria-expanded={row.expanded === true}
      onClick={() => ctx.onToggleWorkGroup(row.groupId!, row.id)}
    >
      {rubatoActivity}
    </button>
  );
`,
      'replace',
    ],
    [
      '  const failed = workEntryDisplayIndicatesToolFailure(row.entry);\n',
      `  const failed = workEntryDisplayIndicatesToolFailure(row.entry);
  if (true as boolean) return (
    <RubatoLiveWorkRow
      row={row}
      text={threadLabel?.text ?? label}
      serverIcon={serverIcon}
      failed={failed}
      onToggle={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
      renderActivity={(activityProps) => <LiveActivityRow {...activityProps} />}
    />
  );
`,
      'replace',
    ],
  ],
};
