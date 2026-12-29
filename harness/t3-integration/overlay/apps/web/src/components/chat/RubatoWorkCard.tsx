import { workTarget, type WorkTarget } from "@t3tools/shared/rubatoCompanionWorkThreads";
// The chat's card for a conversation another one started or forked (rubatoWorkCardModel.ts): its state
// word with an icon, its title, model, when it last moved, and "Open thread". The same card stands
// in an ordinary thread's timeline (MessagesTimeline, work-card-edits.mjs) and in a companion's
// room (RubatoSegnoChat.tsx), and follows the launched thread live.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { turnItemDetailRevision, turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import { ThreadId, type EnvironmentId, type OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { cn } from "~/lib/utils";
import { useThreadShell } from "../../state/entities";
import { useTurnItemDetail } from "../../state/queries";
import { rubatoCompanion } from "../../state/rubatoCompanion";
import { AgentModelMark } from "../rubatoAgentModelMark";
import {
  type RubatoLaunch,
  rubatoLaunchOfItem,
  WORK_CARD_WORDS,
  START_GRACE_MS,
  type WorkCardState,
  workCardModelLabel,
  workCardState,
  workCardUpdatedAt,
} from "./rubatoWorkCardModel";

/** How often an unfound conversation is looked for; the inventory imports one within seconds. */
const FIND_MS = 3_000;
/** After this long unfound, the card keeps looking, slower. */
const FIND_PATIENCE_MS = 120_000;

const looking = new Map<string, ReturnType<typeof rubatoCompanion.thread>>();
type Target = WorkTarget<EnvironmentId>;
const foundThreads = new Map<string, Target>();

/** The thread that shows `sessionId`, from the server's session-to-thread lookup; null until found. */
export function useLaunchedThread(environmentId: EnvironmentId | null | undefined, sessionId: string | null): Target | null {
  const key = environmentId && sessionId ? JSON.stringify([environmentId, sessionId]) : null;
  // The answer belongs to the key it was found for: a card that comes to show another conversation
  // (or environment) drops the old thread in the same render, so Open never goes to the previous one.
  const [found, setFound] = useState<{ key: string | null; target: Target | null }>(() => ({
    key,
    target: key ? (foundThreads.get(key) ?? null) : null,
  }));
  useEffect(() => {
    if (!key || !environmentId || !sessionId) return;
    const known = foundThreads.get(key);
    if (known) {
      setFound({ key, target: known });
      return;
    }
    let stopped = false;
    let timer: number | undefined;
    const started = Date.now();
    const look = async () => {
      try {
        let request = looking.get(key);
        if (!request) {
          request = rubatoCompanion.thread(environmentId, sessionId).finally(() => looking.delete(key));
          looking.set(key, request);
        }
        const answer = await request;
        if (stopped) return;
        const target = workTarget(environmentId, answer);
        if (target) {
          foundThreads.set(key, target);
          setFound({ key, target });
          return;
        }
      } catch {
        // A server without the route, or a restart: look again.
      }
      if (!stopped) timer = window.setTimeout(look, Date.now() - started < FIND_PATIENCE_MS ? FIND_MS : FIND_MS * 5);
    };
    void look();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [key, environmentId, sessionId]);
  if (found.key === key) return found.target;
  return key ? (foundThreads.get(key) ?? null) : null;
}

/** The dot on the model mark; waiting means a person is asked for something, so it warns. */
const STATE_DOT_CLASS: Record<WorkCardState, string> = {
  starting: "bg-transparent ring-1 ring-inset ring-muted-foreground",
  working: "bg-info",
  waiting: "bg-warning",
  done: "bg-success",
  failed: "bg-destructive",
  stopped: "bg-muted-foreground/60",
  idle: "bg-transparent ring-1 ring-inset ring-muted-foreground",
};

function updatedLabel(at: string, now: number): string {
  const when = new Date(at);
  const sameDay = new Date(now).toDateString() === when.toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(when);
}

export function RubatoWorkCard({
  launch,
  environmentId,
  className,
}: {
  launch: RubatoLaunch;
  environmentId: EnvironmentId | null | undefined;
  className?: string;
}) {
  const navigate = useNavigate();
  const target = useLaunchedThread(environmentId, launch.error === null ? launch.sessionId : null);
  const ref = useMemo(
    () => (target ? scopeThreadRef(target.environmentId, ThreadId.make(target.threadId)) : null),
    [target],
  );
  const shell = useThreadShell(ref);
  const title = shell?.title || launch.title || (launch.tool === "fork" ? "Fork" : "New conversation");
  const modelId = shell?.modelSelection.model ?? launch.model;
  const model = workCardModelLabel(modelId);
  const updatedAt = workCardUpdatedAt(shell);
  const [now, setNow] = useState(() => Date.now());
  const state = workCardState(launch, shell, now);
  const deadline = state === "starting" && shell && !launch.pending && launch.launchedAt !== null
    ? launch.launchedAt + START_GRACE_MS : null;
  useEffect(() => {
    if (deadline === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline]);
  const open =
    target
      ? () => void navigate({ to: "/$environmentId/$threadId", params: target })
      : null;
  return (
    <div
      data-rubato-work-card={state}
      data-rubato-work-card-tool={launch.tool}
      data-rubato-grouped-card=""
      className={cn("my-1 w-full max-w-sm overflow-hidden text-card-foreground", className)}
    >
      <div className="flex items-start gap-2.5 px-4 py-2.5">
        <AgentModelMark model={modelId} dotClassName={STATE_DOT_CLASS[state]} size="lg" className="mt-px" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium" translate="no" title={title}>
            {title}
          </p>
          {launch.error !== null ? (
            <p className="mt-0.5 line-clamp-2 text-destructive/80 text-xs" translate="no">
              {launch.error}
            </p>
          ) : (
            <p className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <span className={cn("shrink-0", state === "failed" && "text-destructive")}>{WORK_CARD_WORDS[state]}</span>
              {launch.tool === "fork" ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="shrink-0">Fork</span>
                </>
              ) : null}
              {model ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="truncate" translate="no">{model}</span>
                </>
              ) : null}
            </p>
          )}
        </div>
      </div>
      {launch.error === null ? (
        <div className="flex items-center justify-between gap-2 px-4 py-1.5 text-muted-foreground text-xs">
          <span className="truncate tabular-nums">
            {updatedAt ? `Updated ${updatedLabel(updatedAt, now)}` : launch.pending ? "Starting" : "Looking for the conversation"}
          </span>
          {open ? (
            <button
              type="button"
              onClick={open}
              className="-mr-1 flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Open thread
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The card for a launch call in an ordinary thread's timeline. The timeline item carries no output
 * (T3 fetches it when a row opens), so the card asks for the item's detail, as the row inspector
 * does (V2ItemInspector), to learn which conversation the call started.
 */
export function RubatoTimelineWorkCard({
  projectedItem,
  environmentId,
}: {
  projectedItem: OrchestrationV2ProjectedTurnItem;
  environmentId: EnvironmentId | null | undefined;
}) {
  const wire = projectedItem.item;
  const fetches = turnItemNeedsDetailFetch(wire);
  const detail = useTurnItemDetail(
    fetches && environmentId
      ? {
          environmentId,
          threadId: projectedItem.sourceThreadId,
          itemId: projectedItem.sourceItemId,
          revision: turnItemDetailRevision(wire),
        }
      : null,
  );
  const fetched = detail.data?.item;
  const item = fetched?.type === wire.type ? fetched : wire;
  const launch = rubatoLaunchOfItem(item, { outputPending: fetches && item === wire });
  return launch && launch.error === null ? <RubatoWorkCard launch={launch} environmentId={environmentId} /> : null;
}
