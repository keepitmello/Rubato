/**
 * A child agent's conversation (/rubato/agents/transcript, Rubato's src/agents/transcript.mjs) in
 * the shapes a thread is drawn from, so the desktop's Agents panel (MessagesTimeline) and the
 * phone's agent screen (ThreadFeed) paint it as they paint the lead's own thread: thoughts and
 * tool calls fold the same way, words read at the same size. The rows are V2 turn items as the
 * Pi adapter makes them for the lead (packages/provider-pi adapter.ts): bash is a command, edit
 * and write a file change, anything else a tool call; one run per message the agent was sent.
 */
import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  type ToolLifecycleItemType,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export type AgentRunnerFamily = "pi" | "agy";

export interface AgentContextUsage {
  readonly usedTokens: number;
  readonly contextWindow: number;
  readonly percent: number;
}

export interface AgentHierarchyNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: "companion" | "lead" | "agent";
  readonly label: string;
  readonly threadId?: string;
  readonly companionId?: string;
  readonly taskId?: string;
  readonly role?: string;
  readonly team?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly status?: string;
}

export interface AgentHierarchy {
  readonly currentId: string;
  readonly nodes: readonly AgentHierarchyNode[];
}

export interface FlatHierarchyRow {
  readonly node: AgentHierarchyNode;
  readonly depth: number;
  readonly isCurrent: boolean;
}

export function hierarchyAncestors(
  hierarchy: AgentHierarchy | null | undefined,
  nodeId?: string,
): readonly AgentHierarchyNode[] {
  if (!hierarchy) return [];
  const byId = new Map(hierarchy.nodes.map((node) => [node.id, node]));
  const chain: AgentHierarchyNode[] = [];
  const seen = new Set<string>();
  let node = byId.get(nodeId ?? hierarchy.currentId);
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    chain.push(node);
    node = node.parentId === null ? undefined : byId.get(node.parentId);
  }
  return chain.reverse();
}

export function hierarchyChildren(
  hierarchy: AgentHierarchy | null | undefined,
  parentId: string,
): readonly AgentHierarchyNode[] {
  return hierarchy?.nodes.filter((node) => node.parentId === parentId) ?? [];
}

export function hierarchySiblings(
  hierarchy: AgentHierarchy | null | undefined,
  nodeId?: string,
): readonly AgentHierarchyNode[] {
  if (!hierarchy) return [];
  const target = hierarchy.nodes.find((node) => node.id === (nodeId ?? hierarchy.currentId));
  return target ? hierarchy.nodes.filter((node) => node.parentId === target.parentId) : [];
}

export function flattenAgentHierarchy(
  hierarchy: AgentHierarchy | null | undefined,
): readonly FlatHierarchyRow[] {
  if (!hierarchy) return [];
  const children = new Map<string | null, AgentHierarchyNode[]>();
  for (const node of hierarchy.nodes) {
    const group = children.get(node.parentId);
    if (group) group.push(node);
    else children.set(node.parentId, [node]);
  }
  const rows: FlatHierarchyRow[] = [];
  const seen = new Set<string>();
  const stack: FlatHierarchyRow[] = [];
  const enqueue = (parentId: string | null, depth: number) => {
    for (const node of (children.get(parentId) ?? []).reverse()) {
      stack.push({ node, depth, isCurrent: node.id === hierarchy.currentId });
    }
  };
  enqueue(null, 0);
  while (stack.length) {
    const row = stack.pop();
    if (!row || seen.has(row.node.id)) continue;
    seen.add(row.node.id);
    rows.push(row);
    enqueue(row.node.id, row.depth + 1);
  }
  return rows;
}

export interface AgentControlState {
  readonly model: string;
  readonly effort?: string;
  readonly runner: AgentRunnerFamily;
  readonly status: string;
  readonly controllable: boolean;
  readonly canSetModel: boolean;
  readonly pendingModel?: string;
  readonly pendingEffort?: string;
}

export const AGY_CHILD_MODEL_SLUGS = [
  "agy/gemini-4-neon",
  "agy/gemini-4-carbon",
  "agy/gemini-helium",
  "agy/gemini-4-hydrogen",
  "agy/gemini-4-argon",
  "agy/claude-opus-5-5",
  "agy/claude-sonnet-5-5",
] as const;

const AGY_CHILD_MODEL_LABELS: Readonly<Record<string, string>> = {
  "claude-opus-5-5": "Opus 5.5 (Antigravity)",
  "claude-sonnet-5-5": "Sonnet 5.5 (Antigravity)",
};

export function agyChildModelLabel(slug: string): string | null {
  const bare = slug.trim().split("/").at(-1)?.toLowerCase() ?? "";
  return AGY_CHILD_MODEL_LABELS[bare] ?? null;
}

export function isAgyAgentModelSlug(model: string | null | undefined): boolean {
  const trimmed = model?.trim() ?? "";
  return trimmed === "agy" || trimmed.startsWith("agy/");
}

export function agentModelRunner(model: string | null | undefined): AgentRunnerFamily | null {
  if (!model?.trim()) return null;
  return isAgyAgentModelSlug(model) ? "agy" : "pi";
}

export function normalizeAgentModelForRunner(model: string, runner: AgentRunnerFamily): string | null {
  const trimmed = model.trim();
  if (agentModelRunner(trimmed) !== runner) return null;
  if (runner === "pi") return trimmed.includes("/") ? trimmed : null;
  // AGY's account is a routing choice, not part of a child's model id.
  const slug = /^agy\/(?:[^/\s]+\/)?([^/\s]+)$/.exec(trimmed)?.[1];
  return AGY_CHILD_MODEL_SLUGS.find((id) => id === `agy/${slug}`) ?? null;
}

export function agyChildEffortLevels(model: string): readonly ("low" | "medium" | "high" | "xhigh")[] {
  const slug = model.trim().split("/").at(-1);
  return slug === "gemini-4-neon" || slug === "gemini-helium" || slug === "gemini-4-hydrogen"
    ? ["low", "medium", "high", "xhigh"]
    : ["low", "medium", "high"];
}

const AGENT_EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function clampAgentEffortForModel(
  model: string,
  effort: string | undefined,
  allowedEfforts?: readonly string[],
): string | undefined {
  if (!effort) return undefined;
  const supported: readonly string[] | undefined = allowedEfforts?.length
    ? allowedEfforts
    : isAgyAgentModelSlug(model) ? agyChildEffortLevels(model) : undefined;
  if (!supported || supported.includes(effort)) return effort;
  // Switching models shouldn't raise the requested effort unless it's below the minimum.
  const rank = AGENT_EFFORT_ORDER.indexOf(effort);
  if (rank === -1) return supported.at(-1);
  return AGENT_EFFORT_ORDER.slice(0, rank).reverse().find((level) => supported.includes(level)) ?? supported[0];
}

export function isAgentControlWorking(control: AgentControlState | null | undefined): boolean | null {
  if (!control) return null;
  if (control.status === "running" || control.status === "pending") return true;
  if (["idle", "completed", "error", "cancelled", "lost", "stopped", "interrupted", "failed"].includes(control.status)) return false;
  return null;
}

/** A launch in the transcript. The status of the tool itself only says whether it started. */
export interface AgentLaunch {
  readonly id: string;
  readonly task: string | null;
  readonly model: string | null;
  readonly status?: "running" | "completed" | "failed" | "stopped";
  readonly startedAt?: number;
  readonly endedAt?: number | null;
  readonly detail?: string | null;
}

/**
 * One piece of a child agent's conversation, in the order it happened. `at` is the epoch
 * time of the entry it came from; pieces of one model message share `message`. `writing`
 * marks the message the agent is still writing, which its session file does not hold yet.
 */
export type AgentTranscriptItem =
  | { readonly kind: "user"; readonly text: string; readonly at?: number }
  | {
      readonly kind: "assistant";
      readonly text: string;
      readonly message: number;
      readonly at?: number;
      readonly writing?: boolean;
    }
  | {
      readonly kind: "thinking";
      readonly text: string;
      readonly message: number;
      readonly at?: number;
      readonly writing?: boolean;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly name: string;
      /** The item type and row title the lead's thread gives the same call. */
      readonly itemType: ToolLifecycleItemType;
      readonly title: string;
      readonly detail?: string;
      readonly input: string;
      readonly output?: string;
      readonly isError?: boolean;
      readonly child?: AgentLaunch;
      readonly message: number;
      readonly at?: number;
      readonly writing?: boolean;
    }
  | { readonly kind: "compaction"; readonly text: string; readonly at?: number }
  | {
      readonly kind: "error";
      readonly text: string;
      readonly message: number;
      readonly at?: number;
      readonly writing?: boolean;
    };

/** What /rubato/agents/transcript answers. */
export interface AgentTranscript {
  readonly contextUsage?: AgentContextUsage | null;
  readonly hierarchy?: AgentHierarchy | null;
  /** False when the agent left no session file (a team row, or a child that never started). */
  readonly found: boolean;
  /** Names the files read; sent back so an unchanged transcript is not sent again. */
  readonly version: string;
  /** Absent when `unchanged`. */
  readonly items?: ReadonlyArray<AgentTranscriptItem>;
  readonly unchanged?: boolean;
  /** For a working agent asked with `live`: the message it is writing now, after `items`. */
  readonly writing?: ReadonlyArray<AgentTranscriptItem>;
  /** Whether the agent's immediate parent can stop it or deliver a message. */
  readonly controllable: boolean;
  /** The current state is returned even when the file version is unchanged. */
  readonly control?: AgentControlState;
}

/**
 * The file's items, then the message being written, numbered after the file's last message
 * so the finished message takes its place when it lands.
 */
export function withWriting(
  items: ReadonlyArray<AgentTranscriptItem>,
  writing: ReadonlyArray<AgentTranscriptItem> | undefined,
): ReadonlyArray<AgentTranscriptItem> {
  if (!writing || writing.length === 0) return items;
  let next = 0;
  for (const item of items) if ("message" in item) next = Math.max(next, item.message + 1);
  return [...items, ...writing.map((item) => ("message" in item ? { ...item, message: next } : item))];
}

/**
 * Whether the agent is inside a turn by what it last wrote: a message still coming, a brief or a
 * tool result it has not answered, or a call still running. Its last answer closes the turn.
 */
export function agentTurnOpen(items: readonly AgentTranscriptItem[]): boolean {
  const last = items.at(-1);
  if (last === undefined) return true;
  if ("writing" in last && last.writing === true) return true;
  return last.kind !== "assistant" && last.kind !== "error";
}

export interface AgentRun {
  readonly id: RunId;
  readonly startedAt: string;
  lastAt: string;
}

export interface AgentTurnItems {
  readonly threadId: ThreadId;
  readonly launches: ReadonlyMap<string, AgentLaunch>;
  readonly visibleTurnItems: OrchestrationV2ProjectedTurnItem[];
  /** One per message the agent was sent, oldest first. */
  readonly runs: ReadonlyArray<AgentRun>;
}

const parse = (input: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(input);
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const text = (record: Record<string, unknown> | null, key: string): string | undefined => {
  const value = record?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

/**
 * The agent's conversation as a thread's turn items, with one run per message it was sent. The
 * rows name `threadId` as theirs when given (the phone passes the lead's thread, so a row's lookups
 * find a thread that exists), else a thread of the agent's own.
 */
export function agentTurnItems(
  items: ReadonlyArray<AgentTranscriptItem>,
  { taskId, threadId: hostThreadId }: { taskId: string; threadId?: string },
): AgentTurnItems {
  const threadId = ThreadId.make(hostThreadId ?? `agent:${taskId}`);
  const turnItems: OrchestrationV2TurnItem[] = [];
  const runs: AgentRun[] = [];
  const launches = new Map<string, AgentLaunch>();
  // Rows order by time, and pieces of one message share a timestamp; every piece takes
  // the next millisecond so the file order holds. A time that is not a number (an older
  // server sent ISO strings) is skipped, so one bad entry cannot take the app down.
  let clock = 0;
  const stamp = (at: number | undefined) => {
    clock = Math.max(clock + 1, typeof at === "number" && Number.isFinite(at) ? at : 0);
    return DateTime.formatIso(DateTime.makeUnsafe(clock));
  };
  const runAt = (createdAt: string): AgentRun => {
    let run = runs.at(-1);
    if (!run) {
      run = { id: RunId.make(`agent-run:${taskId}:0`), startedAt: createdAt, lastAt: createdAt };
      runs.push(run);
    }
    run.lastAt = createdAt;
    return run;
  };
  const base = (id: string, createdAt: string, runId: RunId | null, done: boolean) => {
    const at = DateTime.makeUnsafe(createdAt);
    return {
      id: TurnItemId.make(id),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: turnItems.length,
      title: null,
      startedAt: at,
      completedAt: done ? at : null,
      updatedAt: at,
    } as const;
  };
  // One answer and one thought per model message, as the adapter streams them.
  const said = new Map<string, number>();
  // A message still being written streams, as the lead's own reply does while it comes in.
  const say = (
    type: "assistant_message" | "reasoning",
    key: string,
    body: string,
    createdAt: string,
    writing: boolean,
  ) => {
    const held = said.get(key);
    const run = runAt(createdAt);
    if (held !== undefined) {
      const previous = turnItems[held]!;
      if (previous.type === "assistant_message" || previous.type === "reasoning") {
        turnItems[held] = {
          ...previous,
          text: `${previous.text}\n\n${body}`,
          updatedAt: DateTime.makeUnsafe(createdAt),
        };
      }
      return;
    }
    said.set(key, turnItems.length);
    const status = writing ? "running" : "completed";
    turnItems.push(
      type === "assistant_message"
        ? {
            ...base(key, createdAt, run.id, !writing),
            status,
            type,
            messageId: MessageId.make(key),
            text: body,
            streaming: writing,
          }
        : { ...base(key, createdAt, run.id, !writing), status, type, text: body, streaming: writing },
    );
  };

  for (const [index, item] of items.entries()) {
    const createdAt = stamp(item.at);
    switch (item.kind) {
      case "user": {
        const run = {
          id: RunId.make(`agent-run:${taskId}:${runs.length + 1}`),
          startedAt: createdAt,
          lastAt: createdAt,
        };
        runs.push(run);
        const id = `agent-user:${taskId}:${index}`;
        turnItems.push({
          ...base(id, createdAt, run.id, true),
          status: "completed",
          type: "user_message",
          createdBy: "user",
          creationSource: "server",
          messageId: MessageId.make(id),
          inputIntent: "turn_start",
          text: item.text,
          attachments: [],
        });
        break;
      }
      case "assistant":
        say("assistant_message", `agent-assistant:${taskId}:${item.message}`, item.text, createdAt, item.writing === true);
        break;
      case "thinking":
        say("reasoning", `agent-reasoning:${taskId}:${item.message}`, item.text, createdAt, item.writing === true);
        break;
      case "tool": {
        const done = item.output !== undefined;
        const status = !done ? "running" : item.isError ? "failed" : "completed";
        const shared = {
          ...base(`agent-tool:${taskId}:${item.id || index}`, createdAt, runAt(createdAt).id, done),
          status,
          title: item.name,
        } as const;
        if (item.child && !item.isError) {
          // A real subagent resource stays visible when the rest of a turn folds. Its file is
          // addressed by task id, not by a fabricated T3 child thread.
          const child = item.child;
          const active = child.status === "running";
          const finished = child.endedAt ? DateTime.makeUnsafe(child.endedAt) : null;
          launches.set(child.id, child);
          turnItems.push({
            ...shared,
            id: TurnItemId.make(`agent-launch:${taskId}:${item.id || index}`),
            type: "subagent",
            origin: "provider_native",
            subagentId: NodeId.make(child.id),
            driver: ProviderDriverKind.make("rubato-pi"),
            providerInstanceId: ProviderInstanceId.make("rubato"),
            childThreadId: null,
            title: child.task ?? item.detail ?? item.title,
            prompt: child.task ?? "",
            result: child.detail ?? null,
            status: child.status === "stopped" ? "cancelled" : (child.status ?? "idle"),
            startedAt: child.startedAt ? DateTime.makeUnsafe(child.startedAt) : shared.startedAt,
            completedAt: active ? null : finished,
            updatedAt: finished ?? shared.updatedAt,
          });
          break;
        }
        const args = parse(item.input);
        if (item.name === "bash" || item.name === "powershell") {
          turnItems.push({
            ...shared,
            type: "command_execution",
            input: text(args, "command") ?? item.input,
            ...(item.output ? { output: item.output } : {}),
            ...(item.isError ? { outputIndicatesFailure: true } : {}),
          });
          break;
        }
        const fileName =
          item.name === "edit" || item.name === "write"
            ? (text(args, "path") ?? text(args, "file_path"))
            : undefined;
        if (fileName !== undefined) {
          const newStr = item.name === "write" ? text(args, "content") : undefined;
          turnItems.push({
            ...shared,
            type: "file_change",
            fileName,
            ...(newStr === undefined ? {} : { newStr }),
            ...(item.isError && item.output ? { diffStr: item.output } : {}),
          });
          break;
        }
        turnItems.push({
          ...shared,
          type: "dynamic_tool",
          toolName: item.name,
          input: args ?? item.input,
          ...(item.output === undefined ? {} : { output: item.output }),
        });
        break;
      }
      case "compaction":
        turnItems.push({
          ...base(`agent-compaction:${taskId}:${index}`, createdAt, runAt(createdAt).id, true),
          status: "completed",
          type: "system_notice",
          message: "Context Optimized",
        });
        break;
      case "error":
        turnItems.push({
          ...base(`agent-error:${taskId}:${index}`, createdAt, runAt(createdAt).id, true),
          status: "completed",
          type: "system_notice",
          message: item.text,
        });
        break;
    }
  }

  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = turnItems.map((item, position) => ({
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  }));
  return { threadId, visibleTurnItems, runs, launches };
}
