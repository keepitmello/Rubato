import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import {
  ackMessages,
  commitDeliveryReservation,
  isMessageConsumed,
  listUnreadMessages,
  releaseDeliveryReservation,
  reserveMessageForDelivery,
  withInboxConsumerLease,
  type DeliveryReservation,
} from "@rubato/team-core/team-mailbox"
import type { TeamModeConfig } from "@rubato/team-core/config"
import { getInboxDir } from "@rubato/team-core/team-registry"
import { MessageSchema, type Message, type MessageDelivery } from "@rubato/team-core/types"

import type { PersistedTaskEvent } from "../../store"
import { buildPeerMessageEnvelope } from "../messaging/message"
import { isMissingPath, sessionJsonlContainsMessage } from "./session-scan"

export { sessionJsonlContainsMessage } from "./session-scan"

const DEAD_PID_LEASE_STALE_MS = 0
const RESERVED_PREFIX = ".delivering-"
const RESERVED_SUFFIX = ".json"

/**
 * Queued mail wakes an idle member only after it stops arriving for this long, so a burst (a lead
 * relaying several decisions, peers reporting the same news) lands as one turn instead of a turn per
 * message: one PG team member got three lead messages within a minute and restarted for each.
 */
export const QUEUE_QUIET_MS = 60_000
/** A steady stream still reaches the member once its oldest queued message has waited this long. */
export const QUEUE_MAX_HOLD_MS = 180_000

export function queuedBatchSettled(messages: readonly Pick<Message, "timestamp">[], now: number): boolean {
  if (messages.length === 0) return false
  const stamps = messages.map((message) => message.timestamp)
  return now - Math.max(...stamps) >= QUEUE_QUIET_MS || now - Math.min(...stamps) >= QUEUE_MAX_HOLD_MS
}

// Drain mail already waiting at settlement, but batch later arrivals while idle.
export function readyQueuedMail(queued: readonly Message[], now: number, settledAt?: number): readonly Message[] {
  return queuedBatchSettled(queued, now)
    ? queued
    : queued.filter((message) => settledAt !== undefined && message.timestamp <= settledAt)
}

export type MemberSelfPollerDeps = {
  readonly teamRunId: string
  readonly memberName: string
  readonly config: TeamModeConfig
  readonly sessionDir: string
  readonly inject: (content: string, messageId: string, delivery?: MessageDelivery, messageIds?: readonly string[]) => void
  readonly isBusy?: () => boolean
  readonly appendEvent?: (event: PersistedTaskEvent) => void
  readonly afterInject?: (message: Message) => Promise<void>
  readonly isCurrentMember?: () => Promise<boolean>
  readonly now?: () => number
}

export type MemberPollFilter = Readonly<{ from?: string; settledAt?: number }>

export type MemberSelfPoller = {
  pollOnce(filter?: MemberPollFilter): Promise<void>
  checkPendingAcks(): Promise<void>
  recoverReservations(): Promise<void>
  shutdown(): void
}

type PendingDelivery = { readonly message: Message; readonly reservation: DeliveryReservation }

type MemberPollState = {
  readonly pending: Map<string, PendingDelivery>
  readonly isStopped: () => boolean
}

class InvalidReservedMessageError extends Error {
  readonly path: string

  constructor(path: string) {
    super(`Invalid reserved team message: ${path}`)
    this.name = "InvalidReservedMessageError"
    this.path = path
  }
}

export function createMemberSelfPoller(deps: MemberSelfPollerDeps): MemberSelfPoller {
  const pending = new Map<string, PendingDelivery>()
  let stopped = false
  let recovered = false
  const state: MemberPollState = { pending, isStopped: () => stopped }

  const withLease = <T>(fn: () => Promise<T>): Promise<T> => withInboxConsumerLease(
    deps.teamRunId,
    deps.memberName,
    deps.config,
    fn,
    { staleAfterMs: DEAD_PID_LEASE_STALE_MS },
  )

  const checkPendingUnderLease = async (): Promise<void> => {
    for (const delivery of [...pending.values()]) {
      if (!(await sessionJsonlContainsMessage(deps.sessionDir, delivery.message.messageId))) continue
      await commitDeliveryReservation(delivery.reservation)
      pending.delete(delivery.message.messageId)
      appendDeliveredEvent(deps, delivery.message)
    }
  }

  return {
    async pollOnce(filter = {}) {
      if (stopped) return
      await withLease(async () => {
        if (deps.isCurrentMember !== undefined && !(await deps.isCurrentMember())) return
        // A newly launched replacement may bind before its task mapping is published.
        // Recover reservations on the first *current* poll, not just at session_start.
        if (!recovered) {
          await recoverReservations(deps)
          recovered = true
        }
        await checkPendingUnderLease()
        const messages = (await listUnreadMessages(deps.teamRunId, deps.memberName, deps.config))
          .filter((message) => filter.from === undefined || message.from === filter.from)
        const immediate: Message[] = []
        const queued: Message[] = []
        for (const message of messages) {
          if (message.delivery === "queue") queued.push(message)
          else immediate.push(message)
        }
        for (const message of immediate) {
          await processMessage(deps, message, state)
        }
        if (queued.length > 0 && !(deps.isBusy?.() ?? false)) {
          const ready = readyQueuedMail(queued, deps.now?.() ?? Date.now(), filter.settledAt)
          if (ready.length > 0) await processQueuedBatch(deps, ready, state)
        }
      })
    },
    async checkPendingAcks() {
      if (stopped) return
      await withLease(async () => {
        if (deps.isCurrentMember !== undefined && !(await deps.isCurrentMember())) return
        await checkPendingUnderLease()
      })
    },
    async recoverReservations() {
      if (stopped) return
      await withLease(async () => {
        if (deps.isCurrentMember !== undefined && !(await deps.isCurrentMember())) return
        await recoverReservations(deps)
        recovered = true
      })
    },
    shutdown() {
      stopped = true
    },
  }
}

async function processMessage(
  deps: MemberSelfPollerDeps,
  message: Message,
  state: MemberPollState,
): Promise<void> {
  if (await isMessageConsumed(deps.teamRunId, deps.memberName, message.messageId, deps.config)) {
    await ackMessages(deps.teamRunId, deps.memberName, [message.messageId], deps.config)
    return
  }

  const reservation = await reserveMessageForDelivery(
    deps.teamRunId,
    deps.memberName,
    message.messageId,
    deps.config,
  )
  if (reservation === null) return

  if (state.isStopped()) {
    await releaseDeliveryReservation(reservation)
    return
  }

  if (await sessionJsonlContainsMessage(deps.sessionDir, message.messageId)) {
    await commitDeliveryReservation(reservation)
    appendDeliveredEvent(deps, message)
    return
  }

  state.pending.set(message.messageId, { message, reservation })
  deps.inject(buildPeerMessageEnvelope(message), message.messageId, message.delivery)
  await deps.afterInject?.(message)
}

async function processQueuedBatch(
  deps: MemberSelfPollerDeps,
  messages: readonly Message[],
  state: MemberPollState,
): Promise<void> {
  const ready: PendingDelivery[] = []
  for (const message of messages) {
    if (await isMessageConsumed(deps.teamRunId, deps.memberName, message.messageId, deps.config)) {
      await ackMessages(deps.teamRunId, deps.memberName, [message.messageId], deps.config)
      continue
    }
    const reservation = await reserveMessageForDelivery(
      deps.teamRunId,
      deps.memberName,
      message.messageId,
      deps.config,
    )
    if (reservation === null) continue
    if (state.isStopped()) {
      await releaseDeliveryReservation(reservation)
      continue
    }
    if (await sessionJsonlContainsMessage(deps.sessionDir, message.messageId)) {
      await commitDeliveryReservation(reservation)
      appendDeliveredEvent(deps, message)
      continue
    }
    ready.push({ message, reservation })
  }
  if (ready.length === 0) return

  for (const item of ready) {
    state.pending.set(item.message.messageId, item)
  }
  const combined = ready.map((item) => buildPeerMessageEnvelope(item.message)).join("\n\n")
  const ids = ready.map((item) => item.message.messageId)
  deps.inject(combined, ids[0]!, "queue", ids)
  for (const item of ready) {
    await deps.afterInject?.(item.message)
  }
}

async function recoverReservations(deps: MemberSelfPollerDeps): Promise<void> {
  let entries: string[]
  try {
    entries = (await readdir(inboxDir(deps)))
      .filter((name) => name.startsWith(RESERVED_PREFIX) && name.endsWith(RESERVED_SUFFIX))
      .toSorted()
  } catch (error) {
    if (isMissingPath(error)) return
    throw error
  }

  for (const entry of entries) {
    const message = await readReservedMessage(join(inboxDir(deps), entry))
    const reservation = await reserveMessageForDelivery(
      deps.teamRunId,
      deps.memberName,
      message.messageId,
      deps.config,
    )
    if (reservation === null) continue
    if (await sessionJsonlContainsMessage(deps.sessionDir, message.messageId)) {
      await commitDeliveryReservation(reservation)
      appendDeliveredEvent(deps, message)
    } else {
      await releaseDeliveryReservation(reservation)
    }
  }
}

async function readReservedMessage(path: string): Promise<Message> {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(await readFile(path, "utf8"))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new InvalidReservedMessageError(path)
  }
  const parsed = MessageSchema.safeParse(parsedJson)
  if (!parsed.success) throw new InvalidReservedMessageError(path)
  return parsed.data
}

function inboxDir(deps: MemberSelfPollerDeps): string {
  return getInboxDir(deps.config.base_dir ?? "", deps.teamRunId, deps.memberName)
}

function appendDeliveredEvent(deps: MemberSelfPollerDeps, message: Message): void {
  deps.appendEvent?.({
    type: "team_message_delivered",
    payload: { message_id: message.messageId, from: message.from, to: message.to, kind: message.kind },
  })
}


