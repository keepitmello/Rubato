import type { Message, MessageDelivery } from "@rubato/team-core/types"

import type { ResidencyState, TaskStatus } from "../../state"
import type { PersistedTaskEvent, StateDirConfig } from "../../store"
import type { ColdMemberEntry } from "../cold-cache-guard"
import type { MemberTaskMap } from "../member-map"
import type { TeamCoreConfig } from "../runtime-config"

export type SendTeamMessageInput = {
  readonly from: string
  // A member name, the reserved lead sentinel "lead", or "*" for a lead broadcast to every member.
  readonly to: string
  readonly body: string
  readonly delivery?: MessageDelivery
  readonly summary?: string
  readonly allowCold?: boolean
}

export type MessagingEngineDeps = {
  readonly teamRunId: string
  readonly stateDir: StateDirConfig
  readonly config: TeamCoreConfig
  readonly activeMembers: readonly string[]
  readonly appendEvent?: (taskId: string, event: PersistedTaskEvent) => void
  /**
   * Optional task-record view of a member. When present, a member-direction send reports recipients
   * whose execution is suspended or gone, so "enqueued" is never mistaken for "will be read".
   */
  readonly inspectMember?: (taskId: string) => MemberExecutionView | undefined
  /**
   * Optional single-writer revival hook for suspended (`persisted_only` / `rpc_detached`) team
   * members. When present, sending mail to a suspended member attempts to resume its persisted
   * session so the member's inbox poller can process the message without manual replacement.
   */
  readonly reviveSuspendedMember?: (taskId: string) => Promise<void>
  /**
   * Optional cold-cache inspector for member-direction sends. When present and `allowCold !== true`,
   * waking a cold/unknown-cache member above COLD_SEND_TOKENS is refused before writing to any inbox.
   */
  readonly inspectColdCache?: (memberName: string, taskId: string | undefined) => ColdMemberEntry | undefined
  readonly now?: () => number
  readonly newMessageId?: () => string
}

export type MemberExecutionView = {
  readonly status: TaskStatus
  readonly residency_state: ResidencyState
  readonly killed?: boolean
}

/** A recipient whose inbox accepted the message but whose execution cannot read it right now. */
export type NotLiveRecipient = {
  readonly member: string
  readonly status: TaskStatus
  readonly residency_state: ResidencyState
  /**
   * suspended: the message waits for a successful resume of the member; disposed: no live
   * execution exists now (a stopped, killed or disposed record) and sending did not restart it.
   */
  readonly state: "suspended" | "disposed"
}

export type SendTeamMessageResult =
  | { readonly kind: "to_lead"; readonly messageId: string }
  | {
      readonly kind: "to_members"
      readonly messageId: string
      readonly recipients: readonly string[]
      readonly notLive?: readonly NotLiveRecipient[]
    }

export type { Message, MessageDelivery, MemberTaskMap }
