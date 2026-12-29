/**
 * Rubato's Agents panel. Replaces T3's AgentsPanel in ChatView (apply.mjs).
 *
 * Every agent row keeps three fixed lines, each with one job:
 *   1. what the agent is working on (the spawn's own words, uncut), after its team name if any
 *   2. its state (rubatoAgentStatus agentDisplayState) and what goes with it: what it does now,
 *      the job it waits on, its latest report, or how it ended
 *   3. role · model as the picker names it · Speed · turn N · when it last moved
 * Whether it is alive is the status board's rule over the same answer (rubatoLiveness.ts):
 * one whose process is gone reads "Lost", whatever its record still says. Silence is not
 * judged: a long tool call writes nothing until it ends.
 * A team member that got a team message since the engine started watching it adds one line
 * between 2 and 3: who sent its latest assignment and the summary they gave it.
 * Taskforces (team_create) sit above plain agents as cards: members first, then the shared
 * board. A board row says its state and owner; the lead's brief to the agent unfolds on click.
 * An agent row opens that agent's whole conversation in place of the list (RubatoAgentSession),
 * where it can also be stopped or told something.
 */
import {
  agentModelText,
  formatSpeedLabel,
  memberLaunchAgent,
  type AgentPanelModel,
  type AgentPanelWorkflowGroup,
  type RubatoSubagent as RuntimeSubagent,
  type SubagentBoard,
  type SubagentBoardTask,
} from "./rubatoAgentPanelModel";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  isAgentControlWorking,
  type AgentControlState,
  type AgentHierarchyNode,
} from "@t3tools/shared/rubatoAgentTranscript";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  Lock,
} from "lucide-react";
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import { ScrollArea } from "~/components/ui/scroll-area";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { setOpenedInPanel, useOpenedInPanel } from "../rubatoPanelViews";
import { RubatoAgentSession } from "./RubatoAgentSession";
import {
  BOARD_STATE_STEP_MS,
  type BoardNode,
  useBoardNodes,
  useBoardNow,
  useStatusBoard,
  type StatusBoard,
} from "../state/rubatoStatusBoard";
import { BoardAgo } from "./RubatoBoardClock";
import { LIVENESS_VISUALS, formatAgo, livenessOf, type Liveness } from "./rubatoLiveness";
import { useBoardFolders } from "./rubatoBoardFolders";
import { AgentModelMark } from "./rubatoAgentModelMark";
import { RubatoInactiveSection } from "./settings/RubatoSettingsPatterns";
import {
  AGENT_STATE_VISUALS,
  AgentElapsed,
  StatusDot,
  agentDisplayState,
  agentTaskLabel,
  awaitedWorkLabel,
  isLive,
  isSettled,
  isUnderWay,
  stateCountParts,
  teamMembers,
  type AgentDisplayState,
} from "./rubatoAgentStatus";

export { agentTaskLabel, formatElapsedSeconds } from "./rubatoAgentStatus";

/** A row opens its agent's conversation in place of the list. */
const OpenAgentContext = createContext<(agentId: string) => void>(() => undefined);

type MemberWork = ReadonlyMap<string, readonly RuntimeSubagent[]>;

// A member's launches name its task; deeper groups name their parent's session. Index both
// before walking from this thread's roots, since the board isn't ordered by ancestry.
export function memberWork(board: StatusBoard | null, model: AgentPanelModel, cwd?: string | null) {
  const groups = (board?.groups ?? []).filter((group) =>
    group.cwd === cwd && (!group.environmentId || group.environmentId === board?.environmentId),
  );
  const taskBySession = new Map<string, string>();
  for (const group of groups) {
    for (const node of group.members) {
      if (node.sessionId) taskBySession.set(node.sessionId, node.id);
    }
  }
  const launches = new Map<string, BoardNode[]>();
  for (const group of groups) {
    if (group.kind !== "agents") continue;
    const parent = group.lead.open?.agentId ?? taskBySession.get(group.lead.sessionId ?? group.lead.id);
    if (parent) launches.set(parent, [...(launches.get(parent) ?? []), ...group.members]);
  }
  const reachable = new Set([
    ...model.directAgents.map((agent) => agent.id),
    ...model.workflows.flatMap((group) => teamMembers(group).map((member) => member.id)),
  ]);
  const working = new Map<string, RuntimeSubagent[]>();
  const all = new Map<string, RuntimeSubagent>();
  // Set iteration visits newly added descendants once, even with duplicate or cyclic groups.
  for (const parent of reachable) {
    for (const node of launches.get(parent) ?? []) {
      if (reachable.has(node.id)) continue;
      reachable.add(node.id);
      const live = livenessOf(node);
      const agent = memberLaunchAgent({
        id: node.id, task: node.task, model: node.model, effort: node.effort,
        status: live === "working" ? "running" : live === "failed" ? "failed"
          : live === "done" || live === "resting" ? "completed" : "stopped",
        ...(node.startedAt != null ? { startedAt: node.startedAt } : {}),
        endedAt: live === "resting" ? node.lastActivityAt : node.endedAt,
        detail: node.narration ?? node.pendingTool,
      });
      all.set(node.id, agent);
      if (live === "working") working.set(parent, [...(working.get(parent) ?? []), agent]);
    }
  }
  return { working, all };
}

const BoardContext = createContext<{ board: StatusBoard | null; nodes: ReadonlyMap<string, BoardNode>; working: MemberWork }>({
  board: null,
  nodes: new Map(),
  working: new Map(),
});

/**
 * The board's word on a row, when it has one: the liveness rule's state and "12s ago". An
 * ended agent keeps the row's own ending; the board only adds when it last moved.
 */
export function rowLiveness(
  node: BoardNode | undefined,
  now: number,
): { readonly liveness: Liveness; readonly ago: string | null } | null {
  if (!node) return null;
  return { liveness: livenessOf(node), ago: formatAgo(node.lastActivityAt, now) };
}

/** The row's liveness, worked out every few seconds; its "12s ago" ticks on its own (BoardAgo). */
function useRowLiveness(agent: RuntimeSubagent) {
  const { board, nodes } = useContext(BoardContext);
  const now = useBoardNow(board, BOARD_STATE_STEP_MS);
  const node = nodes.get(agent.id);
  return useMemo(() => {
    const alive = rowLiveness(node, now);
    return alive ? { ...alive, at: node?.lastActivityAt ?? null, board } : null;
  }, [node, now, board]);
}

/**
 * A row's state with the board's word: a running agent whose process is gone reads so. Working, resting and ended stay the engine's: it hears a turn start or end, a background job
 * and a member's wait before the transcript grows, so its word there is newer than the file's tail.
 * Only what the engine cannot say of a dead child comes from the board.
 */
export function liveDisplayState(
  agent: RuntimeSubagent,
  inTeam: boolean,
  alive: ReturnType<typeof rowLiveness>,
): AgentDisplayState {
  const state = agentDisplayState(agent, inTeam);
  if (!alive || isSettled(agent.status)) return state;
  return alive.liveness === "lost" ? "lost" : state;
}

/** Each agent's state as its row shows it, for the counts beside them. */
function useLiveStates(agents: ReadonlyArray<RuntimeSubagent>, inTeam: boolean): AgentDisplayState[] {
  const { board, nodes } = useContext(BoardContext);
  const now = useBoardNow(board, BOARD_STATE_STEP_MS);
  return agents.map((agent) => liveDisplayState(agent, inTeam, rowLiveness(nodes.get(agent.id), now)));
}

/** "· 12s ago" from the board, coloured as a lost row reads. */
function BoardAgoPart({ alive, override }: { alive: NonNullable<ReturnType<typeof useRowLiveness>>; override: Liveness | null }) {
  return (
    <span className={cn(override ? LIVENESS_VISUALS[override].textClass : undefined)} data-rubato-ago="">
      <BoardAgo at={alive.at} board={alive.board} />
    </span>
  );
}

/**
 * What goes with the state. A resting agent's `progress` is the first line of its latest final
 * message (the server folds it from the engine's member_turn), newer than any earlier `result`.
 */
function agentActivityText(agent: RuntimeSubagent): string | null {
  if (isLive(agent.status)) {
    return (
      agent.progress ??
      (agent.lastToolName ? `▸ ${agent.lastToolName}` : null) ??
      agent.result ??
      agent.error
    );
  }
  if (agent.status === "idle") {
    return agent.progress ?? agent.result ?? (agent.lastToolName ? `▸ ${agent.lastToolName}` : null);
  }
  return (
    agent.error ??
    agent.result ??
    agent.progress ??
    (agent.lastToolName ? `▸ ${agent.lastToolName}` : null)
  );
}

function capitalize(value: string): string {
  return value.length === 0 ? value : value[0]!.toLocaleUpperCase() + value.slice(1);
}

function roleLabel(role: string): string {
  const normalized = role.trim().toLocaleLowerCase();
  if (normalized === "owner") return "Lead";
  if (normalized === "verifier") return "Reviewer";
  return capitalize(role);
}

/** Third line: role · model · Speed · turn N · run N. */
export function agentMetaParts(agent: RuntimeSubagent): string[] {
  const task = agentTaskLabel(agent).trim().toLocaleLowerCase();
  const role =
    agent.role && agent.role.trim().toLocaleLowerCase() !== task ? roleLabel(agent.role) : null;
  const model = agentModelText(agent);
  const turns = agent.usage?.turns;
  return [
    role,
    model,
    formatSpeedLabel(agent.usage?.speedIndex),
    turns !== undefined && turns > 0 ? `Turn ${turns}` : null,
    agent.activationCount > 1 ? `Run ${agent.activationCount}` : null,
  ].filter((value): value is string => value !== null);
}

function agentStatusLabel(agent: RuntimeSubagent, state: AgentDisplayState): string {
  if (agent.kind === "subagent_batch" && state === "idle") return "Idle";
  return AGENT_STATE_VISUALS[state].label;
}

/**
 * The second line: the state word, then what goes with it. A resting agent leads with what
 * wakes it, so "Waiting for instructions" and "Background job · npm test" never look alike.
 * The word is interface text; the detail is the agent's or its command's own words.
 */
export function agentStateParts(
  agent: RuntimeSubagent,
  inTeam: boolean,
): { readonly label: string | null; readonly detail: string | null } {
  const state = agentDisplayState(agent, inTeam);
  const label = agentStatusLabel(agent, state);
  const said = agentActivityText(agent);
  if (state === "background") return { label, detail: awaitedWorkLabel(agent) };
  if (state === "waiting") return { label, detail: said };
  return said ? { label: null, detail: said } : { label, detail: null };
}

export function agentStateLine(agent: RuntimeSubagent, inTeam: boolean): string {
  const { label, detail } = agentStateParts(agent, inTeam);
  return [label, detail].filter((part): part is string => part !== null).join(" · ");
}

/**
 * Who sent the member's latest team message and the summary they gave it, or why there is no
 * label to show: the sender gave none (team_send's summary is optional).
 */
export function assignmentParts(
  agent: RuntimeSubagent,
): { readonly from: string; readonly summary: string | null } | null {
  const assignment = agent.assignment;
  if (!assignment) return null;
  return { from: boardOwnerLabel(assignment.from) ?? assignment.from, summary: assignment.summary };
}

export function assignmentLabel(agent: RuntimeSubagent): string | null {
  const parts = assignmentParts(agent);
  if (!parts) return null;
  return parts.summary ? `Assigned by ${parts.from}: ${parts.summary}` : `Assigned by ${parts.from} · No summary`;
}

/** A state word and the words that go with it, each its own text: the word is translated, the rest never. */
function StateLine({ label, detail }: { label: string | null; detail: string | null }) {
  return (
    <>
      {label ? <span>{label}</span> : null}
      {label && detail ? <span aria-hidden> · </span> : null}
      {detail ? <span translate="no">{detail}</span> : null}
    </>
  );
}

function AssignmentLine({ agent }: { agent: RuntimeSubagent }) {
  const parts = assignmentParts(agent);
  if (!parts) return null;
  return (
    <>
      <span>Assigned by {parts.from}</span>
      {parts.summary ? (
        <>
          <span aria-hidden>: </span>
          <span translate="no">{parts.summary}</span>
        </>
      ) : (
        <>
          <span aria-hidden> · </span>
          <span>No summary</span>
        </>
      )}
    </>
  );
}

/**
 * The third line with each part its own text, so the Korean interface finds every word; the
 * model is a name and stays as written. Compact keeps the role and model only.
 */
export function AgentMetaLine({
  agent,
  after = null,
  compact = false,
  className,
}: {
  agent: RuntimeSubagent;
  /** Shown last, after a separator: the status board's "12s ago". */
  after?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const model = agentModelText(agent);
  const parts = agentMetaParts(agent);
  const shown = compact ? parts.filter((part, index) => index === 0 || part === model).slice(0, 2) : parts;
  if (shown.length === 0 && !after) return null;
  return (
    <span className={cn("tabular-nums", className)}>
      {shown.map((part, index) => (
        <Fragment key={`${index}:${part}`}>
          {index > 0 ? <span aria-hidden> · </span> : null}
          <span translate={part === model ? "no" : undefined}>{part}</span>
        </Fragment>
      ))}
      {after ? (
        <>
          {shown.length > 0 ? <span aria-hidden> · </span> : null}
          {after}
        </>
      ) : null}
    </span>
  );
}

/** A team-scoped id ("team:<run>…") is the roster's key, not words anyone wrote for the member. */
const TEAM_KEY_RE = /^team:/;

/**
 * A team member leads with its name in the team, then the task it was given when that is words
 * of its own; a plain agent is its task.
 */
export function agentRowTitleParts(
  agent: RuntimeSubagent,
  inTeam: boolean,
): { readonly name: string | null; readonly task: string | null } {
  const task = agentTaskLabel(agent);
  const name = inTeam && agent.memberName ? agent.memberName : null;
  if (!name) return { name: null, task };
  return { name, task: TEAM_KEY_RE.test(task) || task === name ? null : task };
}

function AgentRow({ agent, inTeam = false }: { agent: RuntimeSubagent; inTeam?: boolean }) {
  const openAgent = useContext(OpenAgentContext);
  const { working } = useContext(BoardContext);
  const children = working.get(agent.id);
  const [expanded, setExpanded] = useState(true);
  const state = agentDisplayState(agent, inTeam);
  const statusLabel = agentStatusLabel(agent, state);
  const line = agentStateParts(agent, inTeam);
  const assignment = inTeam ? assignmentLabel(agent) : null;
  const alive = useRowLiveness(agent);
  // A lost agent reads as that, even while its record says it runs.
  const live = liveDisplayState(agent, inTeam, alive);
  const override = live === "lost" ? live : null;
  const shownLabel = override ? "Disconnected" : statusLabel;
  const task = agentTaskLabel(agent);
  const titleParts = agentRowTitleParts(agent, inTeam);
  const title = titleParts.name ?? task;
  const row = (
    <button
      type="button"
      aria-label={`${title}: open conversation. ${shownLabel}`}
      data-state={live}
      data-liveness={alive?.liveness}
      data-rubato-list-row=""
      data-rubato-agent-row=""
      onClick={() => openAgent(agent.id)}
      className="flex w-full min-w-0 cursor-pointer items-start gap-2.5 px-4 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <AgentModelMark model={agent.model} state={live} className="mt-px" />
      <span className="min-w-0 flex-1">
        <span className="flex min-h-[1.125rem] items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={task} translate="no">
            {titleParts.name ? <span>{titleParts.name}</span> : null}
            {titleParts.name && titleParts.task ? (
              <span className="ml-1.5 font-normal text-muted-foreground">{titleParts.task}</span>
            ) : null}
            {titleParts.name ? null : task}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            <AgentElapsed agent={agent} />
          </span>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
        </span>
        <span
          className={cn(
            "mt-0.5 block truncate text-xs",
            agent.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {override ? (
            <StateLine label="Disconnected" detail={line.detail} />
          ) : (
            <StateLine {...line} />
          )}
        </span>
        {assignment ? (
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground/80" title={assignment}>
            <AssignmentLine agent={agent} />
          </span>
        ) : null}
        <AgentMetaLine
          agent={agent}
          compact={!!children}
          after={!children && alive?.ago ? <BoardAgoPart alive={alive} override={override} /> : null}
          className={cn("mt-0.5 block truncate text-[11px] text-muted-foreground/80", children && "pr-28")}
        />
      </span>
      <span className="sr-only">{shownLabel}</span>
    </button>
  );
  if (!children) return row;
  return (
    <div data-rubato-agent-row="">
      <div className="relative">
        {row}
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="absolute right-3 bottom-1 flex h-7 items-center gap-1 rounded px-1 text-[11px] text-muted-foreground hover:bg-muted focus-visible:outline-ring"
        >
          <span>{children.length === 1 ? "1 subagent" : `${children.length} subagents`}</span>
          <ChevronDown aria-hidden className={cn("size-3.5", !expanded && "-rotate-90")} />
        </button>
      </div>
      {expanded ? (
        <div className="ml-[42px] pb-2">
          {children.map((child) => (
            <button
              key={child.id}
              type="button"
              data-rubato-list-row=""
              onClick={() => openAgent(child.id)}
              className="group relative flex min-h-7 w-full items-center gap-2 rounded-sm pr-4 pl-4 text-left text-xs focus-visible:outline-ring"
            >
              <span aria-hidden className="absolute top-0 bottom-0 left-0 w-3 border-l-[0.5px] border-border group-last:bottom-1/2" />
              <span aria-hidden className="absolute top-0 left-0 h-1/2 w-3 rounded-bl-md border-b-[0.5px] border-l-[0.5px] border-border" />
              <AgentModelMark model={child.model} state="working" size="sm" />
              <span className="min-w-0 flex-1 truncate" title={agentTaskLabel(child)} translate="no">{agentTaskLabel(child)}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums"><AgentElapsed agent={child} /></span>
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="px-1 text-[13px] font-semibold leading-5">{children}</h3>;
}

function formatCountPart(part: string): string {
  return part.replace(/ on a job$/, " running").replace(/ lost$/, " disconnected");
}

/** ["2 working", "1 running", "1 waiting"], nonzero parts only, by the same states the rows show. */
export function teamCountsParts(members: ReadonlyArray<RuntimeSubagent>, inTeam = false): string[] {
  return stateCountParts(members.map((member) => agentDisplayState(member, inTeam))).map(formatCountPart);
}

/** "2 working · 1 running · 1 done", nonzero parts only. */
export function teamCountsLabel(members: ReadonlyArray<RuntimeSubagent>, inTeam = false): string {
  const parts = teamCountsParts(members, inTeam);
  return parts.length > 0 ? parts.join(" · ") : "Starting";
}

/** The same counts with each part its own text, so the Korean interface finds every one. */
function CountParts({ members, inTeam = false, nested = false }: {
  members: ReadonlyArray<RuntimeSubagent>; inTeam?: boolean; nested?: boolean;
}) {
  const states = useLiveStates(members, inTeam);
  const parts = stateCountParts(states).map(formatCountPart);
  if (nested && states.every((state) => state === "working")) {
    return <span>{states.length === 1 ? "1 member working" : `${states.length} members working`}</span>;
  }
  if (parts.length === 0) return <span>Starting</span>;
  return (
    <span>
      {parts.map((part, index) => (
        <span key={part}>
          {index > 0 ? <span aria-hidden> · </span> : null}
          <span>{part}</span>
        </span>
      ))}
    </span>
  );
}

function boardOwnerLabel(owner: string | null): string | null {
  if (!owner) return null;
  return owner === "lead" ? "Lead" : owner;
}

/** What a board row says at a glance: "claimed · backend", "waits on #1, #2", "done". */
export function boardTaskStateLabel(task: SubagentBoardTask, waitingOn: ReadonlyArray<string>): string {
  const owner = boardOwnerLabel(task.owner);
  const withOwner = (word: string) => (owner ? `${word} · ${owner}` : word);
  if (task.status === "completed") return withOwner("Done");
  if (task.status === "in_progress") return withOwner("In progress");
  if (task.status === "claimed") return withOwner("Assigned");
  if (waitingOn.length > 0) return `Waiting for ${waitingOn.map((id) => `#${id}`).join(", ")}`;
  return withOwner("Pending");
}

function BoardStatusIcon({ task, blocked }: { task: SubagentBoardTask; blocked: boolean }) {
  if (task.status === "completed") {
    return <CircleCheck aria-hidden className="size-3.5 shrink-0 text-success" />;
  }
  if (task.status === "in_progress") {
    return <CircleDot aria-hidden className="size-3.5 shrink-0 text-info" />;
  }
  if (task.status === "claimed") {
    return <CircleDot aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (blocked) return <Lock aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />;
  return <Circle aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />;
}

/** The row carries state and owner; the description is the lead's brief to the agent, one click away. */
function BoardTaskRow({ task, board }: { task: SubagentBoardTask; board: SubagentBoard }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const done = new Set(board.tasks.filter((item) => item.status === "completed").map((item) => item.id));
  const waitingOn = task.blockedBy.filter((id) => !done.has(id));
  const blocked = task.status === "pending" && waitingOn.length > 0;
  const state = boardTaskStateLabel(task, task.status === "pending" ? waitingOn : []);
  const hasBrief = task.description.trim().length > 0;
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={hasBrief ? open : undefined}
        aria-controls={hasBrief ? detailsId : undefined}
        aria-label={`#${task.id} ${task.subject}: ${state}${hasBrief ? `. ${open ? "Hide" : "Show"} brief` : ""}`}
        onClick={() => setOpen((value) => hasBrief && !value)}
        className={cn(
          "flex w-full min-w-0 items-center gap-2.5 px-4 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          hasBrief ? "hover:bg-[var(--rb-fill-quiet)]" : "cursor-default",
        )}
      >
        <BoardStatusIcon task={task} blocked={blocked} />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs",
            task.status === "completed" ? "text-muted-foreground" : "text-foreground",
          )}
          title={task.subject}
        >
          <span className="text-muted-foreground/70 tabular-nums">#{task.id}</span> {task.subject}
        </span>
        <span className="max-w-36 shrink-0 truncate text-[11px] text-muted-foreground">
          {state}
        </span>
      </button>
      {open && hasBrief ? (
        <div
          id={detailsId}
          className="mx-4 mb-2 ml-10 space-y-1 rounded-md bg-muted/40 p-2 text-xs"
        >
          <p className="text-[11px] font-medium text-muted-foreground">Brief for the agent</p>
          <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
            {task.description}
            {task.descriptionTruncated ? "…" : ""}
          </p>
        </div>
      ) : null}
    </li>
  );
}

function TeamBoard({ board }: { board: SubagentBoard }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const total = board.tasks.length;
  const done = board.tasks.filter((task) => task.status === "completed").length;
  const active = board.tasks.filter((task) => task.status === "in_progress").length;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        data-rubato-list-row=""
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-4 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <ChevronRight
          aria-hidden
          className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
        />
        <span className="text-[13px] font-medium">Board</span>
        <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{total === 0 ? "no tasks yet" : `${done}/${total} done`}</span>
          {active > 0 ? <span>{`${active} in progress`}</span> : null}
          {total > 0 ? (
            <span aria-hidden className="h-1 w-11 shrink-0 overflow-hidden rounded-[2px] bg-muted">
              <span
                className="block h-full rounded-[2px] bg-success"
                style={{ width: `${Math.round((done / total) * 100)}%` }}
              />
            </span>
          ) : null}
        </span>
      </button>
      {open && total > 0 ? (
        <ul id={listId} className="pb-1.5">
          {board.tasks.map((task) => (
            <BoardTaskRow key={task.id} task={task} board={board} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A taskforce as rows of the card it sits in: its header, then (open) its members and board.
 * A running team is its own card and starts open; an ended one is a row among the ended.
 */
function TaskforceRows({ group }: { group: AgentPanelWorkflowGroup }) {
  const team = group.workflow;
  const [open, setOpen] = useState(() => !isSettled(team.status));
  const members = teamMembers(group);
  const { working } = useContext(BoardContext);
  const nestedCount = members.reduce((count, member) => count + (working.get(member.id)?.length ?? 0), 0);
  const name = team.workflowName ?? agentTaskLabel(team);
  const failed = members.some((member) => member.status === "failed");
  const dotState: AgentDisplayState = failed ? "failed" : agentDisplayState(team);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-rubato-list-row=""
        data-rubato-team-row=""
        className="flex w-full min-w-0 items-start gap-2 px-4 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold" title={name} translate="no">
            {name}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <StatusDot state={dotState} />
            <span className="min-w-0 truncate" title={teamCountsLabel(members, true)}>
              <CountParts members={members} inTeam nested={nestedCount > 0} />
              {nestedCount > 0 ? <><span aria-hidden> · </span><span>{nestedCount === 1 ? "1 subagent" : `${nestedCount} subagents`}</span></> : null}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 pt-px text-xs text-muted-foreground tabular-nums">
          {team.startedAt ? <AgentElapsed agent={team} /> : null}
          <ChevronDown
            aria-hidden
            className={cn("size-3.5 text-muted-foreground/60 transition-transform", !open && "-rotate-90")}
          />
        </span>
      </button>
      {open
        ? members.length > 0
          ? members.map((member) => <AgentRow key={member.id} agent={member} inTeam />)
          : <AgentRow agent={team} />
        : null}
      {open && team.board ? <TeamBoard board={team.board} /> : null}
    </>
  );
}

/**
 * Working agents and those on a job of their own stay on top; finished and idle ones fold away
 * below, newest first.
 * An idle agent that is resumed is live again and moves back up on its own.
 */
export function splitAgentsByActivity(agents: ReadonlyArray<RuntimeSubagent>): {
  live: RuntimeSubagent[];
  finished: RuntimeSubagent[];
} {
  const live = agents.filter((agent) => isUnderWay(agent));
  const finishedAt = (agent: RuntimeSubagent) => agent.completedAt ?? agent.updatedAt;
  const finished = agents
    .filter((agent) => !isUnderWay(agent))
    .sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)));
  return { live, finished };
}

/** Plain agents: those under way in one card, the finished folded below it. */
function AgentGroups({ agents }: { agents: ReadonlyArray<RuntimeSubagent> }) {
  const { live, finished } = splitAgentsByActivity(agents);
  return (
    <>
      {live.length > 0 ? (
        <div data-rubato-grouped-card="">
          {live.map((agent) => (
            <AgentRow key={agent.id} agent={agent} />
          ))}
        </div>
      ) : null}
      {finished.length > 0 ? (
        <RubatoInactiveSection title="Finished" count={finished.length} summary={<CountParts members={finished} />}>
          <div data-rubato-rows="">
            {finished.map((agent) => (
              <AgentRow key={agent.id} agent={agent} />
            ))}
          </div>
        </RubatoInactiveSection>
      ) : null}
    </>
  );
}

/** Taskforces: each running one its own card, the ended folded below them. */
function TaskforceGroups({ groups }: { groups: ReadonlyArray<AgentPanelWorkflowGroup> }) {
  const running = groups.filter((group) => !isSettled(group.workflow.status));
  const ended = groups.filter((group) => isSettled(group.workflow.status));
  return (
    <>
      {running.map((group) => (
        <div key={group.workflow.id} data-rubato-grouped-card="">
          <TaskforceRows group={group} />
        </div>
      ))}
      {ended.length > 0 ? (
        <RubatoInactiveSection title="Ended teams" count={ended.length}>
          <div data-rubato-rows="">
            {ended.map((group) => (
              <TaskforceRows key={group.workflow.id} group={group} />
            ))}
          </div>
        </RubatoInactiveSection>
      ) : null}
    </>
  );
}

/** The agent a row opened, wherever it sits: a plain agent, a taskforce or one of its members. */
export function findPanelAgent(
  model: AgentPanelModel,
  agentId: string,
): { agent: RuntimeSubagent; inTeam: boolean } | null {
  const direct = model.directAgents.find((agent) => agent.id === agentId);
  if (direct) return { agent: direct, inTeam: false };
  for (const group of model.workflows) {
    if (group.workflow.id === agentId) return { agent: group.workflow, inTeam: false };
    const member = teamMembers(group).find((agent) => agent.id === agentId);
    if (member) return { agent: member, inTeam: true };
  }
  return null;
}

function sessionStatus(status: string | undefined, fallback: RuntimeSubagent["status"]): RuntimeSubagent["status"] {
  switch (status) {
    case "pending":
    case "running":
      return "running";
    case "waiting":
    case "idle":
    case "completed":
    case "interrupted":
      return status;
    case "failed":
    case "error":
      return "failed";
    case "lost":
    case "stopped":
    case "cancelled":
      return "cancelled";
    default:
      return fallback;
  }
}

export function AgentSessionHeader({
  agent: row,
  inTeam,
  control,
}: {
  agent: RuntimeSubagent;
  inTeam: boolean;
  control?: AgentControlState | undefined;
}) {
  const agent: RuntimeSubagent = control
    ? {
        ...row,
        status: sessionStatus(control.status, row.status),
        model: control.model,
        effort: control.effort ?? null,
        modelLabel: row.model === control.model && row.effort === control.effort ? row.modelLabel : null,
      }
    : row;
  const task = agentTaskLabel(agent);
  const alive = useRowLiveness(agent);
  const state = agentDisplayState(agent, inTeam);
  const live = control?.status === "lost" ? "lost"
    : isAgentControlWorking(control) === null ? liveDisplayState(agent, inTeam, alive) : state;
  const override = live === "lost" ? live : null;
  const job = state === "background" ? awaitedWorkLabel(agent) : null;
  const assignment = inTeam ? assignmentLabel(agent) : null;
  const titleParts = agentRowTitleParts(agent, inTeam);
  return (
    <div className="flex min-w-0 items-start gap-2.5 py-0.5">
      <AgentModelMark model={agent.model} state={live} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="line-clamp-3 text-[13px] font-medium [overflow-wrap:anywhere]" translate="no">
          {titleParts.name ? <span>{titleParts.name}</span> : null}
          {titleParts.name && titleParts.task ? (
            <span className="ml-1.5 font-normal text-muted-foreground">{titleParts.task}</span>
          ) : null}
          {titleParts.name ? null : task}
        </p>
        <p className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
          <span className={override ? LIVENESS_VISUALS[override].textClass : undefined}>
            {override ? "Disconnected" : agentStatusLabel(agent, state)}
          </span>
          {job ? (
            <>
              <span aria-hidden>·</span>
              <span translate="no" className="min-w-0 truncate">{job}</span>
            </>
          ) : null}
          {agent.startedAt ? (
            <>
              <span aria-hidden>·</span>
              <AgentElapsed agent={agent} />
            </>
          ) : null}
          {alive?.ago ? (
            <>
              <span aria-hidden>·</span>
              <BoardAgoPart alive={alive} override={override} />
            </>
          ) : null}
        </p>
        {assignment ? (
          <p className="truncate text-[11px] text-muted-foreground/80">
            <AssignmentLine agent={agent} />
          </p>
        ) : null}
        <AgentMetaLine agent={agent} className="block truncate text-[11px] text-muted-foreground/80" />
      </div>
    </div>
  );
}

/** The panel's totals; a running agent the board calls lost counts as that, not as working. */
function PanelFooter({ model }: { model: AgentPanelModel }) {
  const { working: children } = useContext(BoardContext);
  // Each row counted in the state its own row shows (members as members: resting is "waiting").
  const members = useLiveStates(model.workflows.flatMap(teamMembers), true);
  const direct = useLiveStates(model.directAgents, false);
  const states = [...members, ...direct];
  const nestedCount = [...children.values()].reduce((total, list) => total + list.length, 0);
  const workingMembers = members.filter((state) => state === "working").length;
  const workingAgents = nestedCount + direct.filter((state) => state === "working").length;
  const count = (...wanted: AgentDisplayState[]) => states.filter((state) => wanted.includes(state)).length;
  const working = count("working");
  const lost = count("lost");
  const background = count("background");
  const idle = count("waiting", "idle");
  const settled = count("completed", "failed", "stopped");
  return (
    <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t-[0.5px] border-[var(--rb-hairline)] px-4 py-1.5 text-[11px] text-muted-foreground tabular-nums">
      {nestedCount > 0 ? (
        <span className="flex items-center gap-1.5">
          <StatusDot state="working" />
          {workingMembers > 0 ? <span>{workingMembers === 1 ? "1 member" : `${workingMembers} members`}</span> : null}
          {workingMembers > 0 ? <span aria-hidden> · </span> : null}
          <span>{workingAgents === 1 ? "1 subagent working" : `${workingAgents} subagents working`}</span>
        </span>
      ) : working > 0 ? (
        <span className="flex items-center gap-1.5">
          <StatusDot state="working" />
          <span>{`${working} working`}</span>
        </span>
      ) : null}
      {lost > 0 ? (
        <span className="flex items-center gap-1.5 text-destructive-foreground">
          <StatusDot state="lost" />
          <span>{`${lost} disconnected`}</span>
        </span>
      ) : null}
      {background > 0 ? <span>{`${background} running`}</span> : null}
      {idle > 0 ? <span>{`${idle} idle`}</span> : null}
      {settled > 0 ? <span>{`${settled} done`}</span> : null}
    </footer>
  );
}

export function RubatoAgentsPanel({
  model,
  environmentId,
  threadId,
  cwd,
  onOpenThread,
}: {
  model: AgentPanelModel;
  environmentId?: EnvironmentId | null;
  threadId?: ThreadId | null;
  /** The thread's session directory; its children's conversations are read under it. */
  cwd?: string | null;
  /** Opens a T3 delegated child thread (e.g. from an agy acp session) directly. */
  onOpenThread?: ((threadId: ThreadId) => void) | undefined;
}) {
  // Per thread, for the app session: a thread switch or a hidden panel comes back to the agent
  // that was open; closing the Agents tab returns to the list (rubatoPanelViews.ts).
  const threadKey = environmentId && threadId ? scopedThreadKey(scopeThreadRef(environmentId, threadId)) : null;
  const openedId = useOpenedInPanel("agents", threadKey);
  const setOpened = useCallback(
    (agentId: string | null) => {
      if (threadKey) setOpenedInPanel("agents", threadKey, agentId);
    },
    [threadKey],
  );
  const openAgent = useCallback(
    (agentId: string) => {
      const match = findPanelAgent(model, agentId);
      if (match?.agent.childThreadId && onOpenThread) {
        onOpenThread(ThreadId.make(match.agent.childThreadId));
        return;
      }
      setOpened(agentId);
    },
    [model, onOpenThread, setOpened],
  );
  // The status board's answer for this thread's folder too, for each row's liveness.
  const { environmentId: boardEnvironmentId, folders } = useBoardFolders(environmentId);
  const boardFolders = useMemo(
    () => (cwd && !folders.includes(cwd) ? [...folders, cwd] : folders),
    [cwd, folders],
  );
  const answer = useStatusBoard(boardEnvironmentId, boardFolders, model.hasAgents);
  const board = answer?.environmentId && environmentId && answer.environmentId !== environmentId ? null : answer;
  const nodes = useBoardNodes(board);
  const { working, all } = useMemo(() => memberWork(board, model, cwd), [board, model, cwd]);
  const boardValue = useMemo(() => ({ board, nodes, working }), [board, nodes, working]);
  const found = openedId ? findPanelAgent(model, openedId) : null;
  // Aging off the board must not close an open transcript or discard its draft.
  const lastOpened = useRef<{ threadKey: typeof threadKey; agent: RuntimeSubagent } | null>(null);
  const current = found?.agent ?? (openedId ? all.get(openedId) : null);
  if (current) lastOpened.current = { threadKey, agent: current };
  const previous = lastOpened.current;
  const agent = current ?? (previous && previous.threadKey === threadKey && previous.agent.id === openedId
    ? previous.agent : null);
  function selectNode(node: AgentHierarchyNode) {
    if (node.kind === "agent") {
      if (!node.taskId) return;
      // The live roster/board above takes precedence. A finished descendant may only
      // exist in the tree; keep its metadata without inserting a row in the list.
      const launch = memberLaunchAgent({
        id: node.taskId, task: node.label, model: node.model ?? null, effort: node.effort ?? null,
      });
      lastOpened.current = {
        threadKey,
        agent: { ...launch, role: node.role ?? null, status: sessionStatus(node.status, launch.status) },
      };
      setOpened(node.taskId);
    } else if (node.kind === "companion" && node.threadId && onOpenThread) {
      onOpenThread(ThreadId.make(node.threadId));
    } else {
      setOpened(null);
    }
  }
  if (!model.hasAgents && !agent) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <Bot aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium">No agents yet</p>
        <p className="max-w-56 text-xs text-muted-foreground">
          Agents and teams this thread starts show up here with what they are working on,
          their model and their progress.
        </p>
      </div>
    );
  }
  const hasTeams = model.workflows.length > 0;
  return (
    <OpenAgentContext.Provider value={openAgent}>
      <BoardContext.Provider value={boardValue}>
        {agent ? (
          <RubatoAgentSession
            key={`${threadKey}:${agent.id}`}
            target={environmentId && threadId && cwd ? { environmentId, threadId, cwd, taskId: agent.id } : null}
            agent={agent}
            inTeam={found?.inTeam ?? false}
            childrenById={all}
            onBack={() => setOpened(null)}
            onSelectNode={selectNode}
          />
        ) : null}
        <div className={cn("h-full min-h-0 flex-col", agent ? "hidden" : "flex")}>
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-[22px] px-3 pt-4 pb-3">
              {hasTeams ? (
                <section className="flex flex-col gap-2">
                  <SectionLabel>Team</SectionLabel>
                  <TaskforceGroups groups={model.workflows} />
                </section>
              ) : null}
              {model.directAgents.length > 0 ? (
                <section className="flex flex-col gap-2">
                  {hasTeams ? <SectionLabel>Agents</SectionLabel> : null}
                  <AgentGroups agents={model.directAgents} />
                </section>
              ) : null}
            </div>
          </ScrollArea>
          <PanelFooter model={model} />
        </div>
      </BoardContext.Provider>
    </OpenAgentContext.Provider>
  );
}
