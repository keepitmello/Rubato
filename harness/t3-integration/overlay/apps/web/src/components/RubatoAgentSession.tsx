/**
 * One child agent's conversation, opened from a row of the Agents panel, drawn by the same
 * timeline as the thread itself (rubatoAgentTimeline.ts), with the thread composer's look at
 * the bottom (RubatoPanelComposer.tsx) to stop it or tell it something. The conversation is
 * read from the agent's own session file (src/agents/transcript.mjs), so a finished agent of a
 * thread that is not running can still be read; stopping and messaging need the thread's
 * session to be running.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { ArrowLeft } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { Button } from "~/components/ui/button";
import { useTheme } from "~/hooks/useTheme";
import { useClientSettings } from "~/hooks/useSettings";
import { subscribeUiLanguage, uiLanguage, uiText } from "../rubatoI18n";
import {
  messageAgent,
  readAgentTranscript,
  stopAgent,
  withWriting,
  type AgentTarget,
  type AgentTranscriptItem,
} from "../state/rubatoAgents";
import { MessagesTimeline } from "./chat/MessagesTimeline";
import { NestedAgentCardContext, RubatoSpawnRow } from "./chat/RubatoSpawnRow";
import { AgentSessionHeader } from "./RubatoAgentsPanel";
import { memberLaunchAgent, type RubatoSubagent } from "./rubatoAgentPanelModel";
import { isLive } from "./rubatoAgentStatus";
import { RubatoPanelComposer } from "./RubatoPanelComposer";
import { agentTimeline } from "./rubatoAgentTimeline";

/** How often a working agent's conversation, and the message it is writing, is read again. */
export const LIVE_REFRESH_MS = 1_000;
/**
 * After an agent settles, when its conversation is read again: its last message can land in the
 * file a moment after the settle is reported, and a single read then missed the final answer.
 */
export const SETTLE_REREADS_MS = [1_500, 4_000] as const;

interface TranscriptState {
  /** The target this state was read for; another target starts from EMPTY. */
  readonly key: string;
  /** What the session file holds. */
  readonly fileItems: ReadonlyArray<AgentTranscriptItem>;
  /** The file's items and the message being written. */
  readonly items: ReadonlyArray<AgentTranscriptItem>;
  readonly version: string;
  readonly found: boolean;
  readonly controllable: boolean;
  readonly loaded: boolean;
  readonly error: string | null;
}

const EMPTY: TranscriptState = {
  key: "",
  fileItems: [],
  items: [],
  version: "",
  found: false,
  controllable: false,
  loaded: false,
  error: null,
};

/**
 * Reads the transcript once, then every LIVE_REFRESH_MS while the agent works, with the message
 * it is writing; once it settles, again at SETTLE_REREADS_MS.
 */
export function useAgentTranscript(target: AgentTarget | null, live: boolean, revision: string) {
  const [state, setState] = useState<TranscriptState>(EMPTY);
  const key = target
    ? `${target.environmentId}|${target.threadId}|${target.cwd}|${target.taskId}`
    : "";
  const targetRef = useRef({ key, target, live });
  targetRef.current = { key, target, live };
  // The version last read, for the target it was read for.
  const heldRef = useRef({ key: "", version: "" });

  const refresh = useCallback(async () => {
    const { key: asked, target: current, live: working } = targetRef.current;
    if (!current) return;
    try {
      const held = heldRef.current.key === asked ? heldRef.current.version : undefined;
      const answer = await readAgentTranscript(current, held, working);
      if (targetRef.current.key !== asked) return;
      heldRef.current = { key: asked, version: answer.version };
      setState((previous) => {
        const fileItems =
          answer.unchanged && previous.key === asked ? previous.fileItems : (answer.items ?? []);
        return {
          key: asked,
          fileItems,
          items: withWriting(fileItems, answer.writing),
          version: answer.version,
          found: answer.found,
          controllable: answer.controllable,
          loaded: true,
          error: null,
        };
      });
    } catch (error) {
      if (targetRef.current.key !== asked) return;
      setState((previous) => ({
        ...(previous.key === asked ? previous : EMPTY),
        key: asked,
        loaded: true,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }, []);

  useEffect(() => {
    if (!key) return;
    void refresh();
    if (live) {
      const id = setInterval(() => void refresh(), LIVE_REFRESH_MS);
      return () => clearInterval(id);
    }
    const timers = SETTLE_REREADS_MS.map((delay) => setTimeout(() => void refresh(), delay));
    return () => timers.forEach(clearTimeout);
  }, [key, live, revision, refresh]);

  return { ...(state.key === key ? state : EMPTY), refresh };
}

const NO_TURN_DIFFS: never[] = [];
const NO_RUNS: never[] = [];
const ignore = () => undefined;
const ignoreAsync = async () => undefined;

/** Where there is no conversation to draw, why. */
function AgentSessionNotice({ children, error = false }: { children: string; error?: boolean }) {
  return (
    <p
      className={
        error
          ? "m-auto max-w-72 p-6 text-center text-sm text-destructive-foreground"
          : "m-auto max-w-72 p-6 text-center text-sm text-muted-foreground"
      }
    >
      {children}
    </p>
  );
}

export function RubatoAgentSession({
  target,
  live,
  revision,
  header,
  onBack,
  readOnly = false,
  childrenById,
  backLabel = "Back to agents",
}: {
  /** Null when the thread has no directory to read from. */
  target: AgentTarget | null;
  /** The agent is working: the conversation follows it and Stop is offered. */
  live: boolean;
  /** Changes whenever the agent reports anything, so a settled agent is read once more. */
  revision: string;
  header: ReactNode;
  onBack: () => void;
  readOnly?: boolean;
  childrenById?: ReadonlyMap<string, RubatoSubagent> | undefined;
  backLabel?: string;
}) {
  const transcript = useAgentTranscript(target, live, revision);
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"stop" | "send" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const listRef = useRef<LegendListRef | null>(null);
  const { resolvedTheme } = useTheme();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const taskId = target?.taskId ?? "";
  const timeline = useMemo(
    () => agentTimeline(transcript.items, { taskId, live }),
    [transcript.items, taskId, live],
  );
  // Links resolve against the thread the agent works for; its scroll position is its own.
  const threadKey = target
    ? scopedThreadKey({
        environmentId: target.environmentId,
        threadId: ThreadId.make(target.threadId),
      })
    : "";

  const run = async (kind: "stop" | "send") => {
    if (!target || busy) return;
    const message = draft.trim();
    if (kind === "send" && !message) return;
    setBusy(kind);
    setActionError(null);
    try {
      if (kind === "stop") await stopAgent(target);
      else {
        await messageAgent(target, message);
        setDraft("");
      }
      await transcript.refresh();
      if (kind === "send") void listRef.current?.scrollToEnd({ animated: true });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const canControl = !readOnly && target !== null && transcript.controllable;
  const [opened, setOpened] = useState<RubatoSubagent | null>(null);
  const childFor = useCallback((id: string) => {
    const launch = timeline.launches.get(id);
    if (!launch) return null;
    const current = childrenById?.get(id);
    return current && (isLive(current.status) || launch.status === "running") ? current : memberLaunchAgent(launch);
  }, [childrenById, timeline.launches]);
  const renderCard = useCallback((id: string) => {
    const agent = childFor(id);
    return agent ? (
      <div className="my-1" data-rubato-grouped-card="">
        <RubatoSpawnRow spawn={{ kind: "agent", agent }} onOpen={() => setOpened(agent)} />
      </div>
    ) : null;
  }, [childFor]);
  const child = opened && (childFor(opened.id) ?? opened);

  return (
    <>
      {child && target ? (
        <RubatoAgentSession
          key={child.id}
          target={{ ...target, taskId: child.id }}
          live={isLive(child.status)}
          revision={`${child.status}|${child.updatedAt}`}
          header={<AgentSessionHeader agent={child} inTeam={false} />}
          readOnly
          backLabel="Back to member conversation"
          onBack={() => setOpened(null)}
        />
      ) : null}
      <div className={child ? "hidden" : "flex h-full min-h-0 flex-col"}>
        <div className="flex shrink-0 items-start gap-1 border-b border-border/60 px-1.5 py-1">
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={backLabel}
            onClick={onBack}
            className="shrink-0"
          >
            <ArrowLeft aria-hidden />
          </Button>
          <div className="min-w-0 flex-1">{header}</div>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {!target ? (
            <AgentSessionNotice>This thread has no folder to read the agent from.</AgentSessionNotice>
          ) : !transcript.loaded ? (
            <AgentSessionNotice>Loading the conversation…</AgentSessionNotice>
          ) : transcript.error && transcript.items.length === 0 ? (
            <AgentSessionNotice error>{transcript.error}</AgentSessionNotice>
          ) : !transcript.found || transcript.items.length === 0 ? (
            <AgentSessionNotice>
              {live ? "Starting. Nothing recorded yet." : "This agent left no conversation to show."}
            </AgentSessionNotice>
          ) : (
            <NestedAgentCardContext.Provider value={renderCard}>
              <MessagesTimeline
                listRef={listRef}
                timelineEntries={timeline.entries}
                latestRun={timeline.latestRun}
                runningRunId={timeline.runningRunId}
                isWorking={live}
                activeTurnStartedAt={timeline.activeTurnStartedAt}
                turnDiffSummaries={NO_TURN_DIFFS}
                routeThreadKey={threadKey}
                displayThreadKey={`${threadKey}:agent:${target.taskId}`}
                activeThreadEnvironmentId={target.environmentId}
                markdownCwd={target.cwd}
                workspaceRoot={target.cwd}
                resolvedTheme={resolvedTheme}
                timestampFormat={timestampFormat}
                runs={NO_RUNS}
                supportsConversationRollback={false}
                isRevertingCheckpoint={false}
                onOpenThread={ignore}
                onForkFromRun={ignoreAsync}
                onRevertToTurnCount={ignore}
                onImageExpand={ignore}
                anchorMessageId={null}
                onAnchorReady={ignore}
                onAnchorSizeChanged={ignore}
                contentInsetEndAdjustment={0}
                emptyPlaceholderInset={0}
                liveFollowEnabled
                onIsAtEndChange={ignore}
              />
            </NestedAgentCardContext.Provider>
          )}
        </div>
        {readOnly ? null : canControl ? (
          <RubatoPanelComposer
            value={draft}
            onChange={setDraft}
            onSend={() => void run("send")}
            onStop={() => void run("stop")}
            placeholder={uiText(live ? "Tell this agent something…" : "Continue this agent…")}
            ariaLabel={uiText("Message to this agent")}
            hint="The lead sees a note of what you send."
            error={actionError}
            running={live}
            sending={busy === "send"}
            canSend={busy === null}
          />
        ) : (
          <footer className="shrink-0 border-t border-border/60 px-3 py-2">
            {actionError ? (
              <p className="pb-1 text-xs text-destructive-foreground">{actionError}</p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {target
                ? "Stopping and messaging work while this thread's session is running."
                : "Stopping and messaging need the thread's folder."}
            </p>
          </footer>
        )}
      </div>
    </>
  );
}
