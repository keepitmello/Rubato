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
import { getInboxDir } from "@rubato/team-core/team-registry"
import { MessageSchema, type Message, type MessageDelivery } from "@rubato/team-core/types"

import { createTaskRecordStore, type PersistedTaskEvent } from "../../store"
import {
  MEMBER_TOOLS_ONLY_ENV,
  parseMemberExtensionEnv,
  type ParsedMemberExtensionEnv,
} from "../../team/member-extension"
import { readyQueuedMail } from "../../team/member-extension/self-poller"
import { readMemberTaskMap } from "../../team/member-map"
import { buildPeerMessageEnvelope } from "../../team/messaging/message"
import { resolveTeamRuntimeDirs } from "../../team/storage"

const DEFAULT_POLL_INTERVAL_MS = 1_000
const DEAD_PID_LEASE_STALE_MS = 0
const RESERVED_PREFIX = ".delivering-"
const RESERVED_SUFFIX = ".json"

export type AgyMemberInboxDeliver = (
  content: string,
  delivery: MessageDelivery | undefined,
  messageIds: readonly string[],
) => Promise<void>

export type AgyMemberInboxPoller = {
  pollOnce(settledAt?: number): Promise<void>
  shutdown(): void
}

export function parseAgyMemberInboxEnv(
  memberEnv: Readonly<Record<string, string>> | undefined,
): ParsedMemberExtensionEnv | undefined {
  if (!memberEnv) return undefined
  try {
    return parseMemberExtensionEnv({
      ...memberEnv,
      [MEMBER_TOOLS_ONLY_ENV]: "1",
    })
  } catch {
    return undefined
  }
}

export function startAgyMemberInboxPoller(deps: {
  readonly parsed: ParsedMemberExtensionEnv
  readonly isBusy: () => boolean
  readonly isDisposed: () => boolean
  readonly deliver: AgyMemberInboxDeliver
  readonly now?: () => number
  readonly pollIntervalMs?: number
}): AgyMemberInboxPoller {
  const { parsed } = deps
  const store = createTaskRecordStore({
    project_dir: parsed.stateDir,
    task: { state_dir: parsed.stateDir },
  })
  const appendEvent = (event: PersistedTaskEvent): void => {
    try {
      store.appendEvent(parsed.taskId, event)
    } catch {
      // best-effort audit trail
    }
  }
  const isCurrentMember = async (): Promise<boolean> => {
    const { runtimeDir } = resolveTeamRuntimeDirs(
      { project_dir: parsed.stateDir, task: { state_dir: parsed.stateDir } },
      parsed.teamRunId,
    )
    return (await readMemberTaskMap(runtimeDir))[parsed.memberName] === parsed.taskId
  }

  let stopped = false
  let recovered = false
  let inFlight: Promise<void> | undefined

  const withLease = <T>(fn: () => Promise<T>): Promise<T> =>
    withInboxConsumerLease(parsed.teamRunId, parsed.memberName, parsed.config, fn, {
      staleAfterMs: DEAD_PID_LEASE_STALE_MS,
    })

  const recoverStaleReservations = async (): Promise<void> => {
    const dir = getInboxDir(parsed.config.base_dir ?? "", parsed.teamRunId, parsed.memberName)
    let entries: string[]
    try {
      entries = (await readdir(dir))
        .filter((name) => name.startsWith(RESERVED_PREFIX) && name.endsWith(RESERVED_SUFFIX))
        .toSorted()
    } catch (error) {
      if (isMissingPath(error)) return
      throw error
    }
    for (const entry of entries) {
      let message: Message
      try {
        const parsedJson = JSON.parse(await readFile(join(dir, entry), "utf8"))
        const validated = MessageSchema.safeParse(parsedJson)
        if (!validated.success) continue
        message = validated.data
      } catch {
        continue
      }
      const reservation = await reserveMessageForDelivery(
        parsed.teamRunId,
        parsed.memberName,
        message.messageId,
        parsed.config,
      )
      if (reservation !== null) {
        await releaseDeliveryReservation(reservation)
      }
    }
  }

  const deliverImmediate = async (message: Message): Promise<void> => {
    if (await isMessageConsumed(parsed.teamRunId, parsed.memberName, message.messageId, parsed.config)) {
      await ackMessages(parsed.teamRunId, parsed.memberName, [message.messageId], parsed.config)
      return
    }
    const reservation = await reserveMessageForDelivery(
      parsed.teamRunId,
      parsed.memberName,
      message.messageId,
      parsed.config,
    )
    if (reservation === null) return
    if (stopped || deps.isDisposed()) {
      await releaseDeliveryReservation(reservation)
      return
    }
    try {
      await deps.deliver(buildPeerMessageEnvelope(message), message.delivery, [message.messageId])
      await commitDeliveryReservation(reservation)
      appendDeliveredEvent(appendEvent, message)
    } catch {
      await releaseDeliveryReservation(reservation)
    }
  }

  const deliverQueuedBatch = async (messages: readonly Message[]): Promise<void> => {
    const reserved: Array<{ readonly message: Message; readonly reservation: DeliveryReservation }> = []
    for (const message of messages) {
      if (await isMessageConsumed(parsed.teamRunId, parsed.memberName, message.messageId, parsed.config)) {
        await ackMessages(parsed.teamRunId, parsed.memberName, [message.messageId], parsed.config)
        continue
      }
      const reservation = await reserveMessageForDelivery(
        parsed.teamRunId,
        parsed.memberName,
        message.messageId,
        parsed.config,
      )
      if (reservation === null) continue
      if (stopped || deps.isDisposed()) {
        await releaseDeliveryReservation(reservation)
        continue
      }
      reserved.push({ message, reservation })
    }
    if (reserved.length === 0) return
    const combined = reserved.map((item) => buildPeerMessageEnvelope(item.message)).join("\n\n")
    const ids = reserved.map((item) => item.message.messageId)
    try {
      await deps.deliver(combined, "queue", ids)
      for (const item of reserved) {
        await commitDeliveryReservation(item.reservation)
        appendDeliveredEvent(appendEvent, item.message)
      }
    } catch {
      for (const item of reserved) {
        await releaseDeliveryReservation(item.reservation)
      }
    }
  }

  const pollOnce = async (settledAt?: number): Promise<void> => {
    if (stopped || deps.isDisposed()) return
    // A timer poll already in flight may have read the inbox while the turn was busy.
    if (inFlight !== undefined) return settledAt === undefined ? inFlight : inFlight.then(() => pollOnce(settledAt))
    const run = (async () => {
      try {
        await withLease(async () => {
          if (stopped || deps.isDisposed()) return
          if (!(await isCurrentMember())) return
          if (!recovered) {
            await recoverStaleReservations()
            recovered = true
          }
          const messages = await listUnreadMessages(parsed.teamRunId, parsed.memberName, parsed.config)
          if (messages.length === 0) return
          const immediate: Message[] = []
          const queued: Message[] = []
          for (const message of messages) {
            if (message.delivery === "queue") queued.push(message)
            else immediate.push(message)
          }
          for (const message of immediate) {
            if (stopped || deps.isDisposed()) return
            await deliverImmediate(message)
          }
          if (queued.length > 0 && !deps.isBusy() && !stopped && !deps.isDisposed()) {
            const ready = readyQueuedMail(queued, deps.now?.() ?? Date.now(), settledAt)
            if (ready.length > 0) await deliverQueuedBatch(ready)
          }
        })
      } catch {
        // Keep the timer alive; the next tick retries cleanly.
      }
    })().finally(() => {
      if (inFlight === run) inFlight = undefined
    })
    inFlight = run
    return run
  }

  const intervalMs = Math.max(25, deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
  const timer = setInterval(() => {
    void pollOnce()
  }, intervalMs)
  timer.unref?.()
  void pollOnce()

  return {
    pollOnce,
    shutdown() {
      stopped = true
      clearInterval(timer)
    },
  }
}

function appendDeliveredEvent(
  appendEvent: (event: PersistedTaskEvent) => void,
  message: Message,
): void {
  appendEvent({
    type: "team_message_delivered",
    payload: {
      message_id: message.messageId,
      from: message.from,
      to: message.to,
      kind: message.kind,
    },
  })
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "ENOENT"
}
