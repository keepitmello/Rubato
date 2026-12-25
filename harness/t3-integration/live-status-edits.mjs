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
    [
      'function workEntryIsActiveTurnActivity(entry: WorkLogEntry): boolean {',
      'export function workEntryIsActiveTurnActivity(entry: WorkLogEntry): boolean {',
      'replace',
    ],
    // A streaming thought can follow a still-running tool. The tool takes precedence.
    [
      `  const latestRunningToolEntry = visibleActiveToolEntries.findLast((entry) =>
    workEntryIsActiveTurnActivity(entry.entry),
  );
`,
      `  const latestRunningToolEntry = visibleActiveToolEntries.findLast(
    ({ entry }) => entry.itemType !== "reasoning" && workEntryIsActiveTurnActivity(entry),
  ) ?? visibleActiveToolEntries.findLast(({ entry }) => workEntryIsActiveTurnActivity(entry));
`,
      'replace',
    ],
  ],
  [`${chat}TimelineWorkGroupRows.tsx`]: [
    [
      'import ChatMarkdown from "../ChatMarkdown";\nimport { escapeAsterisksOutsideMath } from "~/markdown/wordsHast";',
      'import { RubatoLiveStatusLine } from "./RubatoLiveStatusLine";',
      'replace',
    ],
    [
      `  liveThoughtLine,
  resolveViewedImageAsset,`,
      '  resolveViewedImageAsset,',
      'replace',
    ],
    [
      '  liveWorkEntryLabel,',
      `  liveWorkEntryLabel,
  workEntryIsActiveTurnActivity,`,
      'replace',
    ],
    [
      `  ThreadReadLabel,
  ReasoningTraceContent,`,
      '  ReasoningTraceContent,',
      'replace',
    ],
    [
      `  sliceThoughtPreviewSource,
  thoughtPreviewMarkdown,
  toolGroupSummaryIconName,`,
      '  toolGroupSummaryIconName,',
      'replace',
    ],
    [
      `import { ProviderStartingIcon } from "./ProviderStartingIcon";
import { TimelineRowTimestamp, ActivityShimmerOverlay } from "./TimelineRowParts";`,
      'import { TimelineRowTimestamp, ActivityShimmerOverlay } from "./TimelineRowParts";',
      'replace',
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
      `  const {
    isCompacting,
    isPreparingWorktree,
    liveAnswerPreview,
    providerStartingLabel,
    providerStarting,
  } = use(TimelineRowActivityCtx);
  if (isPreparingWorktree || isCompacting) return <WorkLogRow label="" />;
  // A failed group keeps this disclosure while an approval waits, but nothing is thinking then.
  const live = ctx.pendingApprovals.size === 0;
  const activity = (
    <LiveActivityRow
      label={
        (providerStartingLabel === null ? null : m(providerStartingLabel)) ??
        row.label ??
        liveAnswerPreview ??
        gt\`Thinking\`
      }
      iconName="brain"
      iconNode={
        providerStarting === null ? undefined : (
          <ProviderStartingIcon
            environmentId={ctx.activeThreadEnvironmentId ?? null}
            instanceId={providerStarting.instanceId}
            driver={providerStarting.driver}
          />
        )
      }
      active={live}
      shimmer={live}
    />
  );
`,
      `  const { isCompacting, isPreparingWorktree, providerStartingLabel } = use(TimelineRowActivityCtx);
  if (isPreparingWorktree || isCompacting) return null;
  // Only failed groups have a thinking disclosure. Keep the failure visible during approval.
  const activity = row.groupId !== undefined ? (
    <LiveActivityRow label={gt\`Tool call failed\`} iconName="brain" failed />
  ) : (
    <RubatoLiveStatusLine label={providerStartingLabel === null ? row.label : m(providerStartingLabel)} />
  );
`,
      'replace',
    ],
    [
      `  const thoughtLine =
    row.thought && !row.expanded
      ? liveThoughtLine(sliceThoughtPreviewSource(row.thought.detail ?? ""))
      : "";
  const thoughtIsStatus = thoughtLine !== "" && row.entry === row.thought;

  return (
    <button
      type="button"
      className={cn(
        "group/live-work flex w-full max-w-full cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        thoughtLine ? "flex-col items-start" : "min-h-6 items-center",
      )}
      aria-label={
        failed
          ? gt\`\${{ label: \`\${thoughtLine ? \`\${thoughtLine} \` : ""}\${threadLabel?.text ?? label}\` }}, tool call failed\`
          : undefined
      }
      aria-expanded={row.expanded}
      onClick={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
    >
      {thoughtLine ? (
        <WorkLogRow
          icon={
            <span className="flex size-4 items-center justify-center text-icon-muted">
              <ToolActivityIconView
                icon={undefined}
                fallbackName="brain"
                className="block size-4 shrink-0 stroke-2"
                muted
              />
            </span>
          }
          label={
            <span className="line-clamp-4">
              <ChatMarkdown
                inline
                text={escapeAsterisksOutsideMath(thoughtLine)}
                cwd={ctx.markdownCwd}
                parseRawHtml={false}
                extensions={thoughtPreviewMarkdown(gt\`Thought\`, "text")}
              />
            </span>
          }
          wrapLabel
        />
      ) : null}
      <LiveActivityRow
        label={
          thoughtIsStatus ? (
            row.active ? (
              gt\`Thinking\`
            ) : (
              gt\`Thought\`
            )
          ) : row.entry.itemType === "reasoning" ? (
            <ChatMarkdown
              inline
              text={sliceThoughtPreviewSource(row.entry.detail ?? label)}
              cwd={ctx.markdownCwd}
              parseRawHtml={false}
              extensions={
                row.active
                  ? thoughtPreviewMarkdown(gt\`Thinking\`)
                  : thoughtPreviewMarkdown(gt\`Thought\`)
              }
            />
          ) : threadLabel ? (
            <ThreadReadLabel label={threadLabel} linked={false} />
          ) : (
            label
          )
        }
        iconName={workEntryIconName(row.entry)}
        toolIcon={row.entry.toolIcon ?? row.entry.toolSource?.icon ?? serverIcon}
        failed={failed}
        active={row.active}
      />
    </button>
  );
}

`,
      `  const text = threadLabel?.text ?? label;
  const runningTool = row.entry.itemType !== "reasoning" && workEntryIsActiveTurnActivity(row.entry);
  return (
    <button
      type="button"
      className="group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      aria-label={failed ? gt\`\${{ label: text }}, tool call failed\` : undefined}
      aria-expanded={row.expanded}
      onClick={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
    >
      {row.active && !failed ? (
        <RubatoLiveStatusLine label={runningTool ? text : undefined} />
      ) : (
        <LiveActivityRow
          label={row.entry.itemType === "reasoning" ? gt\`Thought\` : text}
          iconName={workEntryIconName(row.entry)}
          toolIcon={row.entry.toolIcon ?? row.entry.toolSource?.icon ?? serverIcon}
          failed={failed}
        />
      )}
    </button>
  );
}

`,
      'replace',
    ],
  ],
};
