import { randomUUID } from "node:crypto"

import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent"
import type { TeamModeConfig } from "@rubato/team-core/config"
import { sendMessage } from "@rubato/team-core/team-mailbox"
import { Type, type Static } from "typebox"

import type { PersistedTaskEvent } from "../../store"
import { toolResult } from "../../tools/control/tool-result"
import { formatTeamColdCacheWarning, type ColdMemberEntry } from "../cold-cache-guard"
import { buildTeamMessage } from "../messaging/message"
import { TEAM_LEAD_SENTINEL } from "../normalize"

const MEMBER_DELIVERY_DESCRIPTION =
  "Required (no default). Use 'queue' for checkpoints, review findings, answers, and handoffs so the peer finishes its current turn first; an idle peer is woken once mail to it has been quiet for a minute, so several messages land as one turn. Use 'steer' only when failing to interrupt mid-turn would cause the peer to keep wasting work or cause harm (wrong premise/target/DB or retracting a checkpoint)."

export const MemberTaskSendParams = Type.Object({
  to: Type.String({ description: "Recipient member name or lead." }),
  message: Type.String({ description: "Message body." }),
  delivery: Type.Union([Type.Literal("queue"), Type.Literal("steer")], { description: MEMBER_DELIVERY_DESCRIPTION }),
  summary: Type.Optional(Type.String({ description: "Optional short summary." })),
  allowCold: Type.Optional(
    Type.Boolean({
      description:
        "Set true to wake a cold or unknown-cache peer above the 100,000-token context limit after seeing a cold-cache warning.",
    }),
  ),
})

export type MemberTaskSendInput = Static<typeof MemberTaskSendParams>

export type MemberTaskSendDetails =
  | {
      readonly kind: "team_message"
      readonly message_id: string
      readonly to: string
    }
  | {
      readonly kind: "cold_context"
      readonly to: string
      readonly cache_state: "cold" | "unknown"
      readonly context_tokens: number
      readonly reason: string
    }

export type MemberTaskSendDeps = {
  readonly teamRunId: string
  readonly memberName: string
  readonly taskId: string
  readonly config: TeamModeConfig
  readonly members: readonly string[]
  /** The live roster; members added or removed after this process started. Falls back to `members`. */
  readonly currentMembers?: () => Promise<readonly string[]>
  readonly appendEvent?: (taskId: string, event: PersistedTaskEvent) => void
  readonly inspectColdCache?: (memberName: string) => Promise<ColdMemberEntry | undefined> | ColdMemberEntry | undefined
  readonly now?: () => number
  readonly newMessageId?: () => string
  readonly isCurrentMember?: () => Promise<boolean>
}

export class UnknownMemberRecipientError extends Error {
  readonly recipient: string

  constructor(recipient: string, members: readonly string[]) {
    const valid = [...members, TEAM_LEAD_SENTINEL].sort().join(", ")
    super(`Unknown team recipient: ${recipient}. Valid recipients: ${valid}.`)
    this.name = "UnknownMemberRecipientError"
    this.recipient = recipient
  }
}

export async function runMemberTaskSend(
  deps: MemberTaskSendDeps,
  input: MemberTaskSendInput,
): Promise<AgentToolResult<MemberTaskSendDetails>> {
  const members = await resolveMembers(deps)
  const recipients = new Set([...members, TEAM_LEAD_SENTINEL])
  if (!recipients.has(input.to)) throw new UnknownMemberRecipientError(input.to, members)
  if (deps.isCurrentMember !== undefined && !(await deps.isCurrentMember())) {
    throw new Error("This execution is not the team's active member. If still starting, retry after activation; a replaced execution must not use the peer address.")
  }

  if (input.to !== TEAM_LEAD_SENTINEL && input.allowCold !== true && deps.inspectColdCache !== undefined) {
    const cold = await deps.inspectColdCache(input.to)
    if (cold !== undefined) {
      const reason = formatTeamColdCacheWarning("team_send", [cold])
      return toolResult(reason, {
        kind: "cold_context",
        to: input.to,
        cache_state: cold.cacheState,
        context_tokens: cold.contextTokens,
        reason,
      })
    }
  }

  const message = buildTeamMessage({
    from: deps.memberName,
    to: input.to,
    body: input.message,
    delivery: input.delivery,
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
  }, {
    now: deps.now ?? Date.now,
    newMessageId: deps.newMessageId ?? randomUUID,
  })

  await sendMessage(message, deps.teamRunId, deps.config, {
    isLead: false,
    activeMembers: [...members],
    leadRecipient: TEAM_LEAD_SENTINEL,
  })
  deps.appendEvent?.(deps.taskId, {
    type: "team_message_sent",
    payload: { message_id: message.messageId, from: message.from, to: message.to, kind: message.kind, delivery: input.delivery },
  })
  // A member cannot see task records: say what storage establishes and no more.
  return toolResult(`Enqueued to ${input.to} (${input.delivery}, id: ${message.messageId}).`, {
    kind: "team_message",
    message_id: message.messageId,
    to: input.to,
  })
}

async function resolveMembers(deps: MemberTaskSendDeps): Promise<readonly string[]> {
  if (deps.currentMembers === undefined) return deps.members
  try {
    return await deps.currentMembers()
  } catch {
    return deps.members
  }
}

export function createMemberTaskSendTool(
  deps: MemberTaskSendDeps,
): ToolDefinition<typeof MemberTaskSendParams, MemberTaskSendDetails> {
  return defineTool({
    name: "team_send",
    label: "Team Send",
    // A member's work is team_send and the board, so they must be live from the first turn.
    exposure: "direct",
    description: "Send a durable team mailbox message. Always choose delivery explicitly ('queue' or 'steer'): 'queue' delivers after the recipient finishes its current turn, or to an idle recipient once mail to it has been quiet for a minute; 'steer' interrupts at the next tool boundary. Use 'queue' for checkpoints, review findings, answers, and handoffs; use 'steer' only when failing to interrupt immediately would waste work or cause harm (wrong premise/target or retracted checkpoint). Keep routine progress on the board; do not acknowledge a message that asks nothing. Contact the lead only for decisions beyond peer authority, unresolvable failures, or user-facing corrections. Use a few lines plus artifact/revision links. Enqueued is not evidence of receipt or action.",
    parameters: MemberTaskSendParams,
    execute: (_toolCallId, params) => runMemberTaskSend(deps, params),
  })
}
