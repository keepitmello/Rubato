import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { BookmarkIcon, CheckIcon, Undo2Icon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { cn } from "~/lib/utils";
import { uiText } from "../../rubatoI18n";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  AgentMarks,
  RubatoThreadAgentLines,
  RubatoThreadAgentsSummary,
  useThreadAgentsOpen,
  useThreadWorkingAgents,
} from "./RubatoThreadAgents";

export function RubatoQuickActions(props: {
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
  readonly canOperateThread: boolean;
  readonly settled: boolean;
  readonly onWatchLater?: ((threadRef: ScopedThreadRef, watchLater: boolean) => void) | undefined;
  readonly onSettleClick: (event: ReactMouseEvent) => void;
  readonly onUnsettleClick: (event: ReactMouseEvent) => void;
  readonly onActionPointerDown: (event: ReactPointerEvent) => void;
}) {
  const { thread, threadRef, canOperateThread, settled } = props;
  const watchLabel = thread.watchLater ? uiText("Remove from Watch Later") : uiText("Watch Later");
  const settleLabel = settled ? uiText("Un-settle") : uiText("Settle");
  return (
    <span
      data-rubato-thread-actions=""
      className="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100"
    >
      <SharedTooltipTrigger
        side="right"
        label={watchLabel}
        render={
          <button
            type="button"
            aria-label={watchLabel}
            aria-pressed={!!thread.watchLater}
            disabled={!canOperateThread}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              props.onWatchLater?.(threadRef, !thread.watchLater);
            }}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-primary hover:bg-primary/10"
          />
        }
      >
        <BookmarkIcon className={cn("size-3.5", thread.watchLater && "fill-current")} />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        side="right"
        label={settleLabel}
        render={
          <button
            type="button"
            aria-label={settleLabel}
            onClick={settled ? props.onUnsettleClick : props.onSettleClick}
            onPointerDown={props.onActionPointerDown}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
          />
        }
      >
        {settled ? <Undo2Icon className="size-3.5" /> : <CheckIcon className="size-3.5" />}
      </SharedTooltipTrigger>
    </span>
  );
}

export function useRubatoThreadRow(thread: EnvironmentThreadShell, working: boolean) {
  const { environmentId, id: threadId } = thread;
  const agents = useThreadWorkingAgents(environmentId, threadId);
  const [expanded] = useThreadAgentsOpen(environmentId, threadId);
  const unfolded = working && agents.length > 0 && expanded;
  const props = { environmentId, threadId, agents };
  return {
    unfolded,
    agentCount: agents.length || (thread.runningSubagentCount ?? 0),
    marks: agents.length ? <AgentMarks agents={agents} /> : null,
    summary: working && agents.length ? <RubatoThreadAgentsSummary {...props} /> : null,
    slimStatus: (icon: ReactNode) =>
      working ? (
        <span className="ml-auto flex min-w-0 items-center gap-2">
          {agents.length ? <RubatoThreadAgentsSummary {...props} slim /> : null}
          {icon}
        </span>
      ) : null,
    lines: (compact = false) =>
      unfolded ? (
        <RubatoThreadAgentLines
          {...props}
          {...(compact
            ? { firstHeading: true, className: "mx-(--sidebar-row-content-inset) mb-1 ml-9" }
            : {})}
        />
      ) : null,
  };
}
