// Rubato: what runs under the phone's thread list, as on the desktop's sidebar (apps/web
// RubatoThreadAgents.tsx, RubatoCompanionWork.tsx):
// - in a thread's row that has agents at work, their models' logos and who they are ("Team imgbox",
//   "2 agents") on the row's bottom line left of the provider's logo (or beside the title when no
//   separate metadata line carries the provider's logo); a
//   tap unfolds a line per agent by team below the row (its logo, its name in its team, what it last
//   said), and a line opens that agent;
// - below the ordinary threads, the leads companions started, which the list leaves out, under their
//   companion's mark (its SVG icon, else its picture) while they run: as a card a lead is two lines,
//   as tall as the person's own rows (its project's icon, title and status; its agents or last words
//   beside its model's logo), and its agents unfold below it.
// The agents come from the Mac's status board (packages/shared rubatoWorkingAgents.ts), asked while
// the list is on screen. The folds are kept in the phone's preferences.
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  type CompanionLead,
  type CompanionLeadGroup,
  type HiddenCompanionWork,
  companionLeadGroups,
  delegatedCompanionWork,
  importedWorkSessionId,
  leadEndStatus,
} from "@t3tools/shared/rubatoCompanionWorkThreads";
import {
  type WorkingAgent,
  type WorkingAgentGroup,
  workingAgentGroups,
} from "@t3tools/shared/rubatoWorkingAgents";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { Image } from "expo-image";
import { Pressable, useWindowDimensions, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { SvgXml } from "react-native-svg";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useAppActive } from "../../lib/appState";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { environmentThreadShells } from "../../state/threads";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { AgentModelMark } from "../companions/AgentModelMark";
import { CompanionAvatar } from "../companions/CompanionAvatar";
import { hasCompanionMascot } from "../companions/companionAvatarDisplay";
import { mascotSvg } from "../companions/mascotSvg";
import { useCompanions } from "../companions/companionsStore";
import { phoneLocale } from "../companions/copy";
import { awaitPrepared, postRubato, rubatoFetch } from "../companions/rubatoHttp";
import { startRoomPoll } from "../companions/roomPoll";
import { dismissMobileWorkingLeads, useMobileWorkingDismissed } from "./threadListVisibility";
import { projectKey } from "./threadListVisibilityModel";
import {
  type PhoneWorkingBoard,
  companionIconSvg,
  createWorkingBoardReader,
  dismissalBatches,
  reconcileWorkingAgentRows,
  selectWorkingAgentRows,
  withCompanionWork,
  workingFilterCount,
  workingInspection,
} from "./workingAgentsModel";

const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);
const POLL_MS = 5_000;
const MAX_FOLDS = 200;
/** Logos a folded row shows before the rest becomes a count. */
const MARKS_SHOWN = 4;
const LEAD_MARKS_SHOWN = 2;
const NO_AGENTS: readonly WorkingAgent[] = [];
const NO_FOLDS: readonly string[] = [];

const threadKey = (environmentId: string, threadId: string) => `${environmentId}\u0000${threadId}`;

// ---- the agents at work, by thread -------------------------------------------------------------

let agentsByThread: ReadonlyMap<string, readonly WorkingAgent[]> = new Map();
/** Which thread shows each host session, by environment and session; null while none does. */
const threadOfSession = new Map<string, string | null>();
const agentListeners = new Set<() => void>();

function subscribeAgents(listener: () => void) {
  agentListeners.add(listener);
  return () => {
    agentListeners.delete(listener);
  };
}
const readAgents = () => agentsByThread;

function publishAgents(next: Map<string, readonly WorkingAgent[]>) {
  const merged = reconcileWorkingAgentRows(agentsByThread, next);
  if (merged === agentsByThread) return;
  agentsByThread = merged;
  for (const listener of agentListeners) listener();
}

async function askThreads(environmentId: EnvironmentId, sessionIds: readonly string[], signal: AbortSignal) {
  const missing = sessionIds.filter((id) => !threadOfSession.get(threadKey(environmentId, id)));
  if (missing.length === 0) return;
  const prepared = await awaitPrepared(environmentId, 0, signal);
  if (!prepared) return;
  const response = await rubatoFetch(prepared, `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/board-threads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionIds: missing }),
    signal,
  });
  if (!response.ok) return;
  const answer = (await response.json().catch(() => null)) as { threads?: Record<string, string | null> } | null;
  for (const id of missing) threadOfSession.set(threadKey(environmentId, id), answer?.threads?.[id] ?? null);
}

/**
 * Asks each Mac's status board for the agents at work in its projects while `active`, and keeps
 * them by the thread that started them. One caller polls for every reader.
 */
export function useWorkingAgentsPoll(
  projects: readonly { readonly environmentId: string; readonly workspaceRoot?: string | null }[],
  active: boolean,
) {
  const appActive = useAppActive();
  const folders = JSON.stringify(
    [...new Set(projects.flatMap((project) => (project.workspaceRoot ? [`${project.environmentId}\u0000${project.workspaceRoot}`] : [])))].sort(),
  );
  useEffect(() => {
    if (!active || !appActive) return;
    const byEnvironment = new Map<string, string[]>();
    for (const entry of JSON.parse(folders) as string[]) {
      const [environmentId, root] = entry.split("\u0000") as [string, string];
      byEnvironment.set(environmentId, [...(byEnvironment.get(environmentId) ?? []), root]);
    }
    if (byEnvironment.size === 0) return;
    const readBoard = createWorkingBoardReader();
    return startRoomPoll(POLL_MS, async (signal) => {
      const next = new Map<string, readonly WorkingAgent[]>();
      await Promise.allSettled(
        [...byEnvironment].map(async ([environmentId, cwds]) => {
          const bySession = await readBoard(environmentId, (version) => postRubato<PhoneWorkingBoard>(
            environmentId as EnvironmentId, "/rubato/status-board", "read", { cwds, version }, { timeoutMs: 4_000, signal },
          ));
          await askThreads(environmentId as EnvironmentId, [...bySession.keys()], signal).catch(() => undefined);
          for (const [sessionId, agents] of bySession) {
            const thread = threadOfSession.get(threadKey(environmentId, sessionId));
            if (!thread) continue;
            const key = threadKey(environmentId, thread);
            next.set(key, [...(next.get(key) ?? NO_AGENTS), ...agents]);
          }
        }),
      );
      if (signal.aborted) return false;
      publishAgents(next);
    });
  }, [active, appActive, folders]);
}

function useThreadAgents(environmentId: string, threadId: string): readonly WorkingAgent[] {
  const key = threadKey(environmentId, threadId);
  const read = () => agentsByThread.get(key) ?? NO_AGENTS;
  return useSyncExternalStore(subscribeAgents, read, read);
}

// ---- folds -------------------------------------------------------------------------------------

/** Whether `key` is open: `defaultOpen` until the person flips it, then their choice, kept. */
function usePhoneFold(key: string, defaultOpen: boolean): [boolean, () => void] {
  const read = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const kept = AsyncResult.isSuccess(read) ? (read.value.rubatoSidebarFolds ?? NO_FOLDS) : NO_FOLDS;
  // The tap shows at once; the saved list follows.
  const [flippedNow, setFlippedNow] = useState<boolean | null>(null);
  const flipped = flippedNow ?? kept.includes(key);
  const toggle = () => {
    setFlippedNow(!flipped);
    void save({
      transform: (current) => {
        const list = current.rubatoSidebarFolds ?? NO_FOLDS;
        const next = list.includes(key) ? list.filter((item) => item !== key) : [...list, key];
        return { rubatoSidebarFolds: next.slice(-MAX_FOLDS) };
      },
    });
  };
  return [flipped ? !defaultOpen : defaultOpen, toggle];
}

// ---- companion marks ---------------------------------------------------------------------------

/** Icons by `<environment>:<companion>`, asked from the companion's own Mac and again after a while. */
const icons = new Map<string, { readonly url: string | null; readonly at: number }>();
const iconsLoading = new Set<string>();
const iconListeners = new Set<() => void>();
const ICON_FRESH_MS = 10 * 60_000;

function subscribeIcons(listener: () => void) {
  iconListeners.add(listener);
  return () => {
    iconListeners.delete(listener);
  };
}

function usePhoneCompanionIcon(environmentId: string, companionId: string): string | null {
  const key = `${environmentId}:${companionId}`;
  const held = useSyncExternalStore(subscribeIcons, () => icons.get(key));
  useEffect(() => {
    if ((held && Date.now() - held.at < ICON_FRESH_MS) || iconsLoading.has(key)) return;
    iconsLoading.add(key);
    postRubato<{ icon: { url: string } | null }>(
      environmentId as EnvironmentId, "/rubato/companion", "icon", { companionId }, { timeoutMs: 8_000 },
    )
      .then(
        (answer) => icons.set(key, { url: answer.icon?.url ?? null, at: Date.now() }),
        // A Mac without icons, or one out of reach: keep what was shown and ask again later.
        () => icons.set(key, { url: icons.get(key)?.url ?? null, at: Date.now() }),
      )
      .finally(() => {
        iconsLoading.delete(key);
        for (const listener of iconListeners) listener();
      });
  }, [companionId, environmentId, held, key]);
  return held?.url ?? null;
}

/**
 * A companion's mark, for every companion alike and on whichever Mac it lives: its SVG icon (drawn in
 * the text color), else the built-in companion's line drawing, else its picture, else its initial.
 */
function CompanionMark(props: { environmentId: string; companionId: string; art: string | null; title: string }) {
  const theme = useUniwindTheme();
  const icon = usePhoneCompanionIcon(props.environmentId, props.companionId);
  const svg = icon ? companionIconSvg(icon) : null;
  if (svg) return <SvgXml xml={svg} width={22} height={22} color={theme["--color-foreground"]} accessible={false} />;
  if (icon) return <Image source={{ uri: icon }} contentFit="contain" style={{ width: 22, height: 22 }} accessible={false} />;
  if (hasCompanionMascot(props.companionId)) {
    return <SvgXml xml={mascotSvg[props.companionId]} width={22} height={22} color={theme["--color-foreground"]} accessible={false} />;
  }
  return <CompanionAvatar companionId={props.companionId} art={props.art} title={props.title} size={22} />;
}

// ---- rows --------------------------------------------------------------------------------------

type Pane = "screen" | "sidebar";
const inset = (pane: Pane) => (pane === "sidebar" ? "px-3" : "px-5");

function useMarkSurface(pane: Pane) {
  const theme = useUniwindTheme();
  return pane === "sidebar" ? theme["--color-drawer"] : theme["--color-screen"];
}

/** The agents' logos side by side, the ones past `max` as "+n"; idle live team members dim slightly. */
function AgentMarks(props: { agents: readonly WorkingAgent[]; max: number; size?: number }) {
  const extra = props.agents.length - props.max;
  return (
    <View className="flex-row items-center gap-1.5">
      {props.agents.slice(0, props.max).map((agent) => (
        <View key={agent.id} style={agent.working === false ? { opacity: 0.55 } : undefined}>
          <ProviderIcon provider="rubato-pi" model={agent.model} size={props.size ?? 16} />
        </View>
      ))}
      {extra > 0 ? <Text className="text-xs tabular-nums text-foreground-muted">+{extra}</Text> : null}
    </View>
  );
}

function groupLabel(group: WorkingAgentGroup): string {
  if (group.team !== null) return l(`팀 ${group.team}`, `Team ${group.team}`);
  const count = group.agents.length;
  return l(`에이전트 ${count}개`, count === 1 ? "1 agent" : `${count} agents`);
}

function useMemberInspection(agents: readonly WorkingAgent[]) {
  const [trail, setTrail] = useState<readonly string[]>([]);
  const { member, path } = workingInspection(agents, trail);
  const inspect = (id: string | null) => setTrail(id === null ? path.slice(0, -1) : [...path, id]);
  return { member, inspect };
}

/** The agents' lines by team, each under its words; `firstHeading` false when the row above names the first. */
function AgentGroups(props: {
  inspection: ReturnType<typeof useMemberInspection>;
  groups: readonly WorkingAgentGroup[];
  firstHeading: boolean;
  environmentId: string;
  threadId: string;
  pane: Pane;
}) {
  const { member, inspect } = props.inspection;
  if (member?.children) {
    return <AgentLines agents={member.children} environmentId={props.environmentId} threadId={props.threadId} pane={props.pane} onInspect={inspect} nested />;
  }
  return (
    <View>
      {props.groups.map((group, index) => (
        <View key={group.team ?? ""}>
          {index > 0 || props.firstHeading ? <Text className="pt-1 text-xs text-foreground-muted">{groupLabel(group)}</Text> : null}
          <AgentLines agents={group.agents} environmentId={props.environmentId} threadId={props.threadId} pane={props.pane} onInspect={inspect} />
        </View>
      ))}
    </View>
  );
}

function AgentLines(props: {
  agents: readonly WorkingAgent[];
  environmentId: string;
  threadId: string;
  pane: Pane;
  onInspect?: (id: string) => void;
  nested?: boolean;
}) {
  const navigation = useNavigation();
  const theme = useUniwindTheme();
  const surface = useMarkSurface(props.pane);
  return (
    <View>
      {props.agents.map((agent) => {
        const statusText = props.nested || agent.children?.length ? agent.task ?? agent.doing : agent.doing;
        const rolePrefix = agent.children?.length && agent.role === "owner"
          ? l("오너 · ", "Owner · ")
          : agent.children?.length && agent.role === "verifier"
            ? l("검증자 · ", "Verifier · ")
            : null;
        const hasStatus = Boolean(statusText || rolePrefix);
        return (
        <View key={agent.id} className="flex-row items-center">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${l("에이전트 열기", "Open agent")}: ${agent.name ?? agent.task ?? agent.doing ?? ""}`}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("RubatoAgentConversation", {
                  environmentId: props.environmentId,
                  threadId: props.threadId,
                  taskId: agent.id,
                  // The agent's conversation file is found under its project folder.
                  ...(agent.cwd ? { cwd: agent.cwd } : {}),
                  title: agent.name ?? agent.task ?? l("에이전트", "Agent"),
                  model: agent.model,
                  live: agent.working !== false,
                }),
              )
            }
            className="min-h-[36px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-60"
          >
            <AgentModelMark
              model={agent.model}
              dotColor={agent.working === false ? theme["--color-foreground-muted"] : theme["--color-primary"]}
              surfaceColor={surface}
              size={16}
            />
            {agent.name ? (
              <Text
                numberOfLines={1}
                className={hasStatus ? "min-w-0 max-w-[45%] shrink text-sm text-foreground" : "min-w-0 flex-1 text-sm text-foreground"}
              >
                {agent.name}
              </Text>
            ) : null}
            {hasStatus ? (
              <Text numberOfLines={1} className={props.nested ? "min-w-0 flex-1 text-sm text-foreground" : "min-w-0 flex-1 text-sm text-foreground-muted"}>
                {rolePrefix}
                {statusText}
              </Text>
            ) : null}
            {props.nested ? <SymbolView name="chevron.right" size={10} tintColorClassName="text-foreground-muted" /> : null}
          </Pressable>
          {agent.children?.length && props.onInspect ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[
                agent.name ?? agent.task ?? agent.doing,
                l(`서브에이전트 ${agent.children.length}개`, `${agent.children.length} subagents`),
              ].filter(Boolean).join(": ")}
              onPress={() => props.onInspect?.(agent.id)}
              className="min-h-[36px] min-w-12 flex-row items-center justify-end gap-1.5 pl-2 active:opacity-60"
            >
              <SymbolView name="list.bullet.indent" size={12} tintColorClassName="text-foreground-muted" />
              <Text className="text-sm tabular-nums text-foreground-muted">{agent.children.length}</Text>
              <SymbolView name="chevron.right" size={10} tintColorClassName="text-foreground-muted" />
            </Pressable>
          ) : null}
        </View>
        );
      })}
    </View>
  );
}

/** Who the agents are, in words, beside their logos ("Team imgbox · 2 agents"). */
function AgentsSummary(props: {
  inspection: ReturnType<typeof useMemberInspection>;
  environmentId: string;
  threadId: string;
  agents: readonly WorkingAgent[];
  open: boolean;
  onToggle: () => void;
  slim?: boolean;
}) {
  const groups = workingAgentGroups(props.agents);
  const { member, inspect } = props.inspection;
  if (props.open && member) {
    const label = member.name ?? member.task ?? member.doing ?? l("에이전트", "Agent");
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={l("이전 목록으로 돌아가기", "Back to previous list")}
        hitSlop={8}
        onPress={() => inspect(null)}
        className="min-w-0 flex-shrink flex-row items-center gap-1.5 active:opacity-60"
      >
        <SymbolView name="chevron.left" size={10} tintColorClassName="text-foreground-muted" />
        <Text numberOfLines={1} className="min-w-0 flex-shrink text-xs text-foreground-muted">
          {props.slim || !member.team ? label : `${member.team} / ${label}`}
        </Text>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.open }}
      accessibilityLabel={props.open ? l("에이전트 숨기기", "Hide agents") : l("에이전트 보기", "Show agents")}
      onPress={props.onToggle}
      // On a row's bottom line it is no taller than the line, so the touch area reaches past it.
      hitSlop={props.slim ? 6 : { top: 10, bottom: 10, left: 6, right: 6 }}
      className={
        props.slim
          ? "shrink-0 flex-row items-center gap-1 rounded-[5px] bg-subtle px-1 py-0.5 active:opacity-60"
          : "min-w-0 flex-shrink flex-row items-center gap-1.5 active:opacity-60"
      }
    >
      {/* Unfolded, the lines below show the logos, and this names the first group they fall in. */}
      {props.open && !props.slim ? null : (
        <AgentMarks agents={props.agents} max={props.slim ? LEAD_MARKS_SHOWN : MARKS_SHOWN} size={14} />
      )}
      {props.slim ? null : (
        <Text numberOfLines={1} className="min-w-0 flex-shrink text-xs text-foreground-muted">
          {(props.open ? groups.slice(0, 1) : groups).map(groupLabel).join(" · ")}
        </Text>
      )}
      <SymbolView name={props.open ? "chevron.up" : "chevron.down"} size={10} tintColorClassName="text-foreground-muted" />
    </Pressable>
  );
}

/** A folded row takes no extra line. Opening it reveals the teams and their agents. */
export function ThreadRowWithAgents(props: {
  environmentId: string;
  threadId: string;
  pane: Pane;
  renderRow: (agentsSummary?: ReactElement) => ReactElement;
}) {
  const agents = useThreadAgents(props.environmentId, props.threadId);
  const [open, toggle] = usePhoneFold(`agents:${props.environmentId}:${props.threadId}`, false);
  const inspection = useMemberInspection(agents);
  if (agents.length === 0) return props.renderRow();
  const summary = (
    <AgentsSummary
      inspection={inspection}
      environmentId={props.environmentId}
      threadId={props.threadId}
      agents={agents}
      open={open}
      onToggle={toggle}
    />
  );
  if (!open) return props.renderRow(summary);
  return (
    <View className={props.pane === "sidebar" ? undefined : "bg-screen"}>
      {props.renderRow(summary)}
      {/* Past the project's icon, under the row. */}
      <View className={props.pane === "sidebar" ? "-mt-1 pb-2 pl-9 pr-3" : "-mt-1.5 pb-2.5 pl-11 pr-5"}>
        <AgentGroups
          inspection={inspection}
          groups={workingAgentGroups(agents)}
          firstHeading={false}
          environmentId={props.environmentId}
          threadId={props.threadId}
          pane={props.pane}
        />
      </View>
    </View>
  );
}

// ---- the companions' leads ---------------------------------------------------------------------

export type PhoneCompanionLeadGroup = CompanionLeadGroup<EnvironmentThreadShell, WorkingAgent>;

export interface PhoneCompanionLeads {
  readonly groups: readonly PhoneCompanionLeadGroup[];
  /** Each companion's picture, by `<environment>:<companion>`. */
  readonly art: ReadonlyMap<string, string | null>;
}

/** The companions' leads at work, by companion, from the work the list leaves out. */
function usePhoneCompanionLeads(
  work: readonly HiddenCompanionWork<EnvironmentThreadShell>[],
  visible: boolean,
  workingOnly: boolean,
): PhoneCompanionLeads {
  const read = useMemo(
    () => selectWorkingAgentRows(work.map(({ thread }) => threadKey(thread.environmentId, thread.id)), readAgents),
    [work],
  );
  const agents = useSyncExternalStore(subscribeAgents, read, read);
  const { companions } = useCompanions(visible);
  const dismissedByEnvironment = useMobileWorkingDismissed();
  const [now, setNow] = useState(() => Date.now());
  const hasWork = work.length > 0;
  useEffect(() => {
    if (!visible || !hasWork) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [visible, hasWork]);
  return useMemo(
    () => ({
      groups: companionLeadGroups(
        work,
        (thread) => agents.get(threadKey(thread.environmentId, thread.id)) ?? NO_AGENTS,
        companions.map((companion) => ({ id: companion.id, title: companion.title, environmentId: companion.environmentId })),
        { now, dismissedByEnvironment, ...(workingOnly ? { idleTtlMs: 0 } : {}) },
      ),
      art: new Map(companions.map((companion) => [`${companion.environmentId}:${companion.id}`, companion.art ?? null] as const)),
    }),
    [work, agents, companions, now, dismissedByEnvironment, workingOnly],
  );
}

/** Home and the navigation drawer must show the same scope, count and companion rows. */
export function usePhoneWorkList<I extends { readonly type: string; readonly key: string }>(input: {
  items: readonly I[];
  projects: Parameters<typeof useWorkingAgentsPoll>[0];
  visible: boolean;
  work: readonly HiddenCompanionWork<EnvironmentThreadShell>[];
  environmentId: string | null;
  projectRefs: readonly { environmentId: string; projectId: string }[] | null;
  hiddenProjectKeys: ReadonlySet<string>;
  searching: boolean;
  liveCount: number;
  workingOnly: boolean;
  toggleWorkingFilter: () => void;
}) {
  useWorkingAgentsPoll(input.projects, input.visible);
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const { companions } = useCompanions(input.visible);
  const delegated = useMemo(() => delegatedCompanionWork(shells, companions.flatMap(({ id, environmentId, threadId }) =>
    threadId ? [{ companionId: id, environmentId, threadId }] : [])), [shells, companions]);
  const scoped = input.searching ? [] : [...input.work, ...delegated].filter(({ thread }) =>
    !input.hiddenProjectKeys.has(projectKey(thread)) &&
    (input.environmentId === null || thread.environmentId === input.environmentId) &&
    (input.projectRefs === null || input.projectRefs.some((ref) =>
      ref.environmentId === thread.environmentId && ref.projectId === thread.projectId)),
  );
  const leads = usePhoneCompanionLeads(scoped, input.visible, input.workingOnly);
  const count = workingFilterCount(input.liveCount, leads.groups);
  return {
    leads,
    items: withCompanionWork(input.items, leads.groups.length),
    workingFilter: input.searching || (!count && !input.workingOnly)
      ? undefined
      : { count, selected: input.workingOnly, toggle: input.toggleWorkingFilter },
  };
}

function formatElapsedMs(at: number): string {
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return l("방금", "now");
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function timeLabel(thread: EnvironmentThreadShell): string {
  return formatElapsedMs(Date.parse(thread.latestUserMessageAt ?? thread.updatedAt));
}

function sessionIdOfLead(lead: CompanionLead<EnvironmentThreadShell, WorkingAgent>): string {
  return importedWorkSessionId(lead.thread.id) ?? lead.thread.id;
}

function dismissLeadQuietly(
  environmentId: EnvironmentId,
  items: ReadonlyArray<{ readonly sessionId: string; readonly activityAt?: number }>,
) {
  void dismissMobileWorkingLeads(environmentId, items).catch(() => {});
}

export type PhoneLeadDensity = "card" | "mid" | "slim";

/** How the companions' leads look (Settings > Threads > List display), a card by default. */
export function usePhoneCompanionDensity(): PhoneLeadDensity {
  const read = useAtomValue(mobilePreferencesAtom);
  const kept = AsyncResult.isSuccess(read) ? read.value.rubatoCompanionDensity : undefined;
  return kept === "mid" || kept === "slim" ? kept : "card";
}

type LeadProject = {
  readonly environmentId: string;
  readonly title: string;
  readonly faviconPath?: string | null;
  readonly projectIcon?: unknown;
  readonly workspaceRoot?: string | null;
};

export function PhoneCompanionWork(props: {
  leads: PhoneCompanionLeads;
  pane: Pane;
  projectFor: (thread: EnvironmentThreadShell) => LeadProject | null;
  onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const density = usePhoneCompanionDensity();
  return (
    <View accessibilityLabel={l("컴패니언 작업", "Companion work")} className={props.pane === "sidebar" ? "pb-1" : "bg-screen pb-1"}>
      {props.leads.groups.map((group) => (
        <CompanionGroup
          key={`${group.companion.environmentId}:${group.companion.id}`}
          group={group}
          art={props.leads.art.get(`${group.companion.environmentId}:${group.companion.id}`) ?? null}
          density={density}
          pane={props.pane}
          projectFor={props.projectFor}
          onSelectThread={props.onSelectThread}
        />
      ))}
    </View>
  );
}

function CompanionGroup(props: {
  group: PhoneCompanionLeadGroup;
  art: string | null;
  density: PhoneLeadDensity;
  pane: Pane;
  projectFor: (thread: EnvironmentThreadShell) => LeadProject | null;
  onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const { companion, leads, visibleLeads, overflowIdleLeads, idleCount } = props.group;
  const [open, toggle] = usePhoneFold(`companion-open:${companion.environmentId}:${companion.id}`, false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const openedSwipe = useRef<SwipeableMethods | null>(null);
  const idleLeads = useMemo(() => leads.filter((lead) => !lead.active), [leads]);
  const shownLeads = overflowOpen ? leads : visibleLeads;
  const clearAllIdle = () => {
    openedSwipe.current?.close();
    if (idleLeads.length === 0) return;
    for (const [environmentId, leads] of dismissalBatches(idleLeads)) {
      dismissLeadQuietly(environmentId, leads.map((lead) => ({ sessionId: sessionIdOfLead(lead), activityAt: lead.activityAt })));
    }
  };
  return (
    <View>
      <View className={`${inset(props.pane)} min-h-[44px] flex-row items-center gap-2`}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={toggle}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-60"
        >
          <CompanionMark environmentId={companion.environmentId} companionId={companion.id} art={props.art} title={companion.title} />
          <Text numberOfLines={1} className="min-w-0 flex-1 text-[15px] font-t3-bold text-foreground">
            {companion.title}
          </Text>
          <Text className="text-sm tabular-nums text-foreground-muted">{leads.length}</Text>
          <SymbolView name={open ? "chevron.down" : "chevron.right"} size={11} tintColorClassName="text-foreground-muted" />
        </Pressable>
        {open && idleCount > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l("완료 항목 모두 치우기", "Clear completed")}
            onPress={clearAllIdle}
            className="min-h-[32px] justify-center rounded-md px-2 active:opacity-60"
          >
            <Text className="text-xs font-medium text-foreground-muted">{l("치우기", "Clear")}</Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View className={props.pane === "sidebar" ? "ml-[22px] mr-3" : "ml-[30px] mr-5"}>
          <View className="border-l-[0.5px] border-border pl-3">
            {shownLeads.map((lead) => (
              <LeadRow
                key={threadKey(lead.thread.environmentId, lead.thread.id)}
                lead={lead}
                density={props.density}
                pane={props.pane}
                project={props.projectFor(lead.thread)}
                onSelectThread={props.onSelectThread}
                onSwipeOpen={(swipe) => {
                  if (openedSwipe.current !== swipe) openedSwipe.current?.close();
                  openedSwipe.current = swipe;
                }}
              />
            ))}
            {overflowIdleLeads.length > 0 ? (
              <View className="min-h-[36px] flex-row items-center justify-between gap-2 py-1">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setOverflowOpen((prev) => !prev)}
                  className="min-h-[32px] min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-60"
                >
                  <SymbolView
                    name={overflowOpen ? "chevron.down" : "chevron.right"}
                    size={10}
                    tintColorClassName="text-foreground-muted"
                  />
                  <Text numberOfLines={1} className="text-xs text-foreground-muted">
                    {overflowOpen
                      ? l("접기", "Show less")
                      : l(`완료 ${overflowIdleLeads.length}건 더 보기`, `${overflowIdleLeads.length} more completed`)}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={clearAllIdle}
                  className="min-h-[32px] justify-center px-1.5 active:opacity-60"
                >
                  <Text className="text-xs text-foreground-muted">{l("모두 치우기", "Clear all")}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * A companion's lead as a card (its project and status, its title, its agents or what it last said
 * with its model's logo in the corner), two lines, or one. A tap opens its conversation; its agents
 * unfold inside it, what the lead last said first.
 */
function LeadRow(props: {
  lead: CompanionLead<EnvironmentThreadShell, WorkingAgent>;
  density: PhoneLeadDensity;
  pane: Pane;
  project: LeadProject | null;
  onSelectThread: (thread: EnvironmentThreadShell) => void;
  onSwipeOpen: (swipe: SwipeableMethods) => void;
}) {
  const { lead, density, project } = props;
  const { thread } = lead;
  const theme = useUniwindTheme();
  const { width, fontScale } = useWindowDimensions();
  const wrapSlimMeta = props.pane === "sidebar" || fontScale >= 1.3 || width < 360;
  const surface = useMarkSurface(props.pane);
  const [open, toggle] = usePhoneFold(`agents:${thread.environmentId}:${thread.id}`, false);
  const inspection = useMemberInspection(lead.agents);
  const swipeRef = useRef<SwipeableMethods>(null);
  const hasAgents = lead.agents.length > 0;
  const leadLogo = (
    <View style={{ opacity: 0.6 }}>
      <ProviderIcon provider="rubato-pi" model={thread.modelSelection.model} size={14} />
    </View>
  );
  const summary = hasAgents ? (
    <AgentsSummary
      inspection={inspection}
      environmentId={thread.environmentId}
      threadId={thread.id}
      agents={lead.agents}
      open={open}
      onToggle={toggle}
      slim={density === "slim"}
    />
  ) : null;
  const said = !hasAgents && lead.said ? (
    <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
      {lead.said}
    </Text>
  ) : null;
  const projectIcon = project ? (
    <ProjectFavicon
      environmentId={project.environmentId as EnvironmentId}
      faviconPath={project.faviconPath ?? null}
      projectIcon={project.projectIcon as never}
      size={14}
      projectTitle={project.title}
      workspaceRoot={project.workspaceRoot ?? ""}
    />
  ) : null;
  const projectName = project ? (
    <Text numberOfLines={1} className="min-w-0 flex-shrink text-xs text-foreground-muted">
      {project.title}
    </Text>
  ) : null;
  const endStatus = lead.active ? null : leadEndStatus(thread);
  const elapsed = lead.active ? timeLabel(thread) : formatElapsedMs(lead.activityAt);
  const dismissLabel = l("치우기", "Dismiss");
  const dismissLead = () => {
    if (lead.active) return;
    dismissLeadQuietly(thread.environmentId as EnvironmentId, [
      { sessionId: sessionIdOfLead(lead), activityAt: lead.activityAt },
    ]);
  };
  const status = lead.active ? (
    <Text className="text-xs tabular-nums text-primary">
      {l("작업 중", "Working")} {elapsed}
    </Text>
  ) : (
    <Text
      className={
        endStatus === "failed"
          ? "text-xs tabular-nums text-danger"
          : "text-xs tabular-nums text-foreground-muted"
      }
    >
      {endStatus === "failed"
        ? l("실패", "Failed")
        : endStatus === "stopped"
          ? l("중단", "Stopped")
          : l("완료", "Done")}
      {elapsed ? ` ${elapsed}` : ""}
    </Text>
  );
  const title = (
    <Text numberOfLines={1} className="min-w-0 flex-1 text-base text-foreground">
      {thread.title}
    </Text>
  );
  const rowBody = (
    <View style={{ backgroundColor: surface }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={thread.title}
        accessibilityActions={!lead.active ? [{ name: "dismiss", label: dismissLabel }] : undefined}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "dismiss") dismissLead();
        }}
        onPress={() => props.onSelectThread(thread)}
        className={density === "slim" ? "min-h-[44px] justify-center active:opacity-60" : density === "card" ? "gap-1 py-2.5 active:opacity-60" : "gap-1 py-2 active:opacity-60"}
      >
        {density === "card" ? (
          // As tall as the person's own rows: the project's icon, the title and its status, then its
          // agents or last words beside the lead's logo.
          <>
            <View className="flex-row items-center gap-2">
              {projectIcon ? <View style={{ width: 20, alignItems: "center" }}>{projectIcon}</View> : null}
              {title}
              {status}
            </View>
            <View className={`flex-row items-center gap-2${project ? " pl-7" : ""}`}>
              {summary ?? said}
              <View className="flex-1" />
              {leadLogo}
            </View>
          </>
        ) : density === "mid" ? (
          <>
            <View className="flex-row items-center gap-2">
              {title}
              {status}
            </View>
            <View className="min-h-[22px] flex-row items-center gap-1.5">
              {projectIcon}
              {projectName}
              {summary ?? said}
              <View className="flex-1" />
              {leadLogo}
            </View>
          </>
        ) : (
          wrapSlimMeta ? (
            <View className="gap-1 py-1.5">
              <View className="flex-row items-center gap-2">
                {project ? <View style={{ opacity: 0.4 }}>{projectIcon}</View> : null}
                {title}
                {elapsed ? <Text numberOfLines={1} className="shrink-0 text-sm tabular-nums text-foreground-tertiary">{elapsed}</Text> : null}
              </View>
              <View className={`flex-row items-center gap-1.5${project ? " pl-[22px]" : ""}`}>
                {summary}
                <View className="flex-1" />
                <View className="shrink-0">{leadLogo}</View>
              </View>
            </View>
          ) : (
            <View className="flex-row items-center gap-1.5">
              {project ? <View style={{ opacity: 0.4 }}>{projectIcon}</View> : null}
              {title}
              {summary}
              <View className="shrink-0">{leadLogo}</View>
              {elapsed ? <Text numberOfLines={1} className="shrink-0 text-sm tabular-nums text-foreground-tertiary">{elapsed}</Text> : null}
            </View>
          )
        )}
      </Pressable>
      {open && hasAgents ? (
        <View className="border-l-[0.5px] border-border pb-2 pl-3">
          {lead.said && !inspection.member ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => props.onSelectThread(thread)}
              className="min-h-[36px] flex-row items-center gap-2 active:opacity-60"
            >
              <AgentModelMark model={thread.modelSelection.model} dotColor={theme["--color-primary"]} surfaceColor={surface} size={16} />
              <Text className="text-sm text-foreground">{l("리드", "Lead")}</Text>
              <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
                {lead.said}
              </Text>
              <SymbolView name="chevron.right" size={10} tintColorClassName="text-foreground-muted" />
            </Pressable>
          ) : null}
          <AgentGroups
            inspection={inspection}
            groups={workingAgentGroups(lead.agents)}
            firstHeading={workingAgentGroups(lead.agents).length > 1}
            environmentId={thread.environmentId}
            threadId={thread.id}
            pane={props.pane}
          />
        </View>
      ) : null}
    </View>
  );
  if (lead.active) return rowBody;
  return (
    <Swipeable
      ref={swipeRef}
      overshootRight={false}
      renderRightActions={(_progress, _drag, swipe) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={dismissLabel}
          onPress={() => {
            swipe.close();
            dismissLead();
          }}
          className="ml-2 min-w-[72px] justify-center rounded-md bg-primary px-3 active:opacity-80"
        >
          <Text className="text-center text-xs font-semibold text-primary-foreground">{dismissLabel}</Text>
        </Pressable>
      )}
      onSwipeableWillOpen={() => {
        if (swipeRef.current) props.onSwipeOpen(swipeRef.current);
      }}
    >
      {rowBody}
    </Swipeable>
  );
}
