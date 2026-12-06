// Rubato: what runs under the phone's thread list, as on the desktop's sidebar (apps/web
// RubatoThreadAgents.tsx, RubatoCompanionWork.tsx):
// - under a thread that has agents at work, one row of their models' logos; a tap unfolds a line
//   per agent (its logo, its name in its team, what it last said), and a line opens that agent;
// - at the end of Working, the leads companions started, which the list leaves out, under their
//   companion's mark while they run: a lead is one line (its model's logo, its title, its agents'
//   logos, when it last moved), and a tap unfolds what it last said, its agents and "Open".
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
} from "@t3tools/shared/rubatoCompanionWorkThreads";
import { type WorkingAgent, type WorkingAgentBoard, workingAgentsBySession } from "@t3tools/shared/rubatoWorkingAgents";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import { Pressable, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useAppActive } from "../../lib/appState";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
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

const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);
const POLL_MS = 5_000;
const MAX_FOLDS = 200;
/** Logos a folded row shows before the rest becomes a count. */
const MARKS_SHOWN = 4;
const LEAD_MARKS_SHOWN = 3;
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

function publishAgents(next: ReadonlyMap<string, readonly WorkingAgent[]>) {
  const same =
    next.size === agentsByThread.size &&
    [...next].every(([key, agents]) => JSON.stringify(agents) === JSON.stringify(agentsByThread.get(key)));
  if (same) return;
  agentsByThread = next;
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
    return startRoomPoll(POLL_MS, async (signal) => {
      const next = new Map<string, readonly WorkingAgent[]>();
      await Promise.allSettled(
        [...byEnvironment].map(async ([environmentId, cwds]) => {
          const board = await postRubato<WorkingAgentBoard>(
            environmentId as EnvironmentId, "/rubato/status-board", "read", { cwds }, { timeoutMs: 4_000, signal },
          );
          const bySession = workingAgentsBySession(board);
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
  return useSyncExternalStore(subscribeAgents, readAgents, readAgents).get(threadKey(environmentId, threadId)) ?? NO_AGENTS;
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

// ---- rows --------------------------------------------------------------------------------------

type Pane = "screen" | "sidebar";
const inset = (pane: Pane) => (pane === "sidebar" ? "px-3" : "px-5");

function useMarkSurface(pane: Pane) {
  const theme = useUniwindTheme();
  return pane === "sidebar" ? theme["--color-drawer"] : theme["--color-screen"];
}

/** The agents' logos side by side, the ones past `max` as "+n"; all of them work, so no state dot. */
function AgentMarks(props: { agents: readonly WorkingAgent[]; max: number; size?: number }) {
  const extra = props.agents.length - props.max;
  return (
    <View className="flex-row items-center gap-1.5">
      {props.agents.slice(0, props.max).map((agent) => (
        <ProviderIcon key={agent.id} provider="rubato-pi" model={agent.model} size={props.size ?? 16} />
      ))}
      {extra > 0 ? <Text className="text-xs tabular-nums text-foreground-muted">+{extra}</Text> : null}
    </View>
  );
}

function AgentLines(props: { agents: readonly WorkingAgent[]; environmentId: string; threadId: string; pane: Pane }) {
  const navigation = useNavigation();
  const theme = useUniwindTheme();
  const surface = useMarkSurface(props.pane);
  return (
    <View>
      {props.agents.map((agent) => (
        <Pressable
          key={agent.id}
          accessibilityRole="button"
          accessibilityLabel={agent.name ? `${l("에이전트 열기", "Open agent")}: ${agent.name}` : l("에이전트 열기", "Open agent")}
          onPress={() =>
            navigation.dispatch(
              StackActions.push("RubatoAgentConversation", {
                environmentId: props.environmentId,
                threadId: props.threadId,
                taskId: agent.id,
                title: agent.name ?? l("에이전트", "Agent"),
                model: agent.model,
                live: true,
              }),
            )
          }
          className="min-h-[36px] flex-row items-center gap-2 active:opacity-60"
        >
          <AgentModelMark model={agent.model} dotColor={theme["--color-primary"]} surfaceColor={surface} size={16} />
          {agent.name ? <Text className="text-sm text-foreground">{agent.name}</Text> : null}
          <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
            {agent.doing ?? ""}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * A thread row with the agents it runs under it, folded to their logos. Rows without agents at
 * work render as they are; with them, the row's divider moves below the agents.
 */
export function ThreadRowWithAgents(props: {
  environmentId: string;
  threadId: string;
  pane: Pane;
  showTrailingDivider: boolean;
  renderRow: (showTrailingDivider: boolean) => ReactElement;
}) {
  const agents = useThreadAgents(props.environmentId, props.threadId);
  const [open, toggle] = usePhoneFold(`agents:${props.environmentId}:${props.threadId}`, false);
  if (agents.length === 0) return props.renderRow(props.showTrailingDivider);
  return (
    <View className={props.pane === "sidebar" ? undefined : "bg-screen"}>
      {props.renderRow(false)}
      <View className={`${inset(props.pane)} -mt-1 pb-1.5`}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={open ? l("에이전트 숨기기", "Hide agents") : l("에이전트 보기", "Show agents")}
          onPress={toggle}
          className="min-h-[36px] flex-row items-center gap-2 active:opacity-60"
        >
          <AgentMarks agents={agents} max={MARKS_SHOWN} />
          <SymbolView name={open ? "chevron.up" : "chevron.down"} size={11} tintColorClassName="text-foreground-muted" />
        </Pressable>
        {open ? <AgentLines agents={agents} environmentId={props.environmentId} threadId={props.threadId} pane={props.pane} /> : null}
      </View>
      {props.showTrailingDivider && props.pane !== "sidebar" ? <View className="ml-5 h-px bg-border-subtle" /> : null}
    </View>
  );
}

// ---- the companions' leads ---------------------------------------------------------------------

export type PhoneCompanionLeadGroup = CompanionLeadGroup<EnvironmentThreadShell, WorkingAgent>;

export interface PhoneCompanionLeads {
  readonly groups: readonly PhoneCompanionLeadGroup[];
  /** Each companion's face. */
  readonly art: ReadonlyMap<string, string | null>;
}

/** The companions' leads at work, by companion, from the work the list leaves out. */
export function usePhoneCompanionLeads(
  work: readonly HiddenCompanionWork<EnvironmentThreadShell>[],
  visible: boolean,
): PhoneCompanionLeads {
  const agents = useSyncExternalStore(subscribeAgents, readAgents, readAgents);
  const { companions } = useCompanions(visible);
  return useMemo(
    () => ({
      groups: companionLeadGroups(
        work,
        (thread) => agents.get(threadKey(thread.environmentId, thread.id)) ?? NO_AGENTS,
        companions.map((companion) => ({ id: companion.id, title: companion.title })),
      ),
      art: new Map(companions.map((companion) => [companion.id, companion.art ?? null] as const)),
    }),
    [work, agents, companions],
  );
}

function timeLabel(thread: EnvironmentThreadShell): string {
  const at = Date.parse(thread.latestUserMessageAt ?? thread.updatedAt);
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return l("방금", "now");
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function PhoneCompanionWork(props: {
  leads: PhoneCompanionLeads;
  pane: Pane;
  onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  return (
    <View accessibilityLabel={l("컴패니언 작업", "Companion work")} className={props.pane === "sidebar" ? "pb-1" : "bg-screen pb-1"}>
      {props.leads.groups.map((group) => (
        <CompanionGroup
          key={group.companion.id}
          group={group}
          art={props.leads.art.get(group.companion.id) ?? null}
          pane={props.pane}
          onSelectThread={props.onSelectThread}
        />
      ))}
    </View>
  );
}

/** A companion's mark, as the desktop rail draws it: the built-in companion's line drawing, else its face. */
function CompanionMark(props: { companionId: string; art: string | null; title: string }) {
  const theme = useUniwindTheme();
  if (hasCompanionMascot(props.companionId)) {
    return <SvgXml xml={mascotSvg[props.companionId]} width={22} height={22} color={theme["--color-foreground"]} accessible={false} />;
  }
  return <CompanionAvatar companionId={props.companionId} art={props.art} title={props.title} size={22} />;
}

function CompanionGroup(props: {
  group: PhoneCompanionLeadGroup;
  art: string | null;
  pane: Pane;
  onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const { companion, leads } = props.group;
  const [open, toggle] = usePhoneFold(`companion:${companion.id}`, true);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        className={`${inset(props.pane)} min-h-[44px] flex-row items-center gap-2.5 active:opacity-60`}
      >
        <CompanionMark companionId={companion.id} art={props.art} title={companion.title} />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-[15px] font-t3-bold text-foreground">
          {companion.title}
        </Text>
        <Text className="text-sm tabular-nums text-foreground-muted">{leads.length}</Text>
        <SymbolView name={open ? "chevron.down" : "chevron.right"} size={11} tintColorClassName="text-foreground-muted" />
      </Pressable>
      {open
        ? leads.map((lead) => (
            <LeadLine key={threadKey(lead.thread.environmentId, lead.thread.id)} lead={lead} pane={props.pane} onSelectThread={props.onSelectThread} />
          ))
        : null}
    </View>
  );
}

function LeadLine(props: {
  lead: CompanionLead<EnvironmentThreadShell, WorkingAgent>;
  pane: Pane;
  onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const { lead } = props;
  const { thread } = lead;
  const [open, toggle] = usePhoneFold(`lead:${thread.environmentId}:${thread.id}`, false);
  return (
    <View className={props.pane === "sidebar" ? "pl-[22px] pr-3" : "pl-[30px] pr-5"}>
      <View className="border-l-[0.5px] border-border pl-3">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={thread.title}
          onPress={toggle}
          className="min-h-[44px] flex-row items-center gap-2 active:opacity-60"
        >
          <ProviderIcon provider="rubato-pi" model={thread.modelSelection.model} size={16} />
          <Text numberOfLines={1} className="min-w-0 flex-1 text-base text-foreground">
            {thread.title}
          </Text>
          {!open && lead.agents.length > 0 ? <AgentMarks agents={lead.agents} max={LEAD_MARKS_SHOWN} size={14} /> : null}
          <Text className="text-sm tabular-nums text-foreground-tertiary">{timeLabel(thread)}</Text>
        </Pressable>
        {open ? (
          <View className="pb-2 pl-6">
            {lead.said ? (
              <Text numberOfLines={2} className="pb-1 text-sm text-foreground-muted">
                {lead.said}
              </Text>
            ) : null}
            {lead.agents.length > 0 ? (
              <AgentLines agents={lead.agents} environmentId={thread.environmentId} threadId={thread.id} pane={props.pane} />
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => props.onSelectThread(thread)}
              className="min-h-[36px] flex-row items-center gap-1 active:opacity-60"
            >
              <Text className="text-sm text-foreground-muted">{l("대화 열기", "Open conversation")}</Text>
              <SymbolView name="chevron.right" size={10} tintColorClassName="text-foreground-muted" />
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}
