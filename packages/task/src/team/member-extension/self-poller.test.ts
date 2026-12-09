import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, test } from "bun:test"
import { TeamModeConfigSchema, type TeamModeConfig } from "@rubato/team-core/config"
import {
  commitDeliveryReservation,
  reserveMessageForDelivery,
  sendMessage,
} from "@rubato/team-core/team-mailbox"
import type { Message } from "@rubato/team-core/types"

import type { PersistedTaskEvent } from "../../store"
import { buildPeerMessageEnvelope } from "../messaging/message"
import { QUEUE_MAX_HOLD_MS, QUEUE_QUIET_MS, createMemberSelfPoller } from "./self-poller"

const TEAM_RUN_ID = "11111111-1111-4111-8111-111111111111"
const roots: string[] = []

type Harness = {
  readonly config: TeamModeConfig
  readonly inboxDir: string
  readonly sessionDir: string
  readonly injected: string[]
  readonly events: PersistedTaskEvent[]
}

function createHarness(): Harness {
  const root = mkdtempSync(join(tmpdir(), "senpi-member-poller-"))
  roots.push(root)
  const baseDir = join(root, "teams")
  const sessionDir = join(root, "sessions")
  mkdirSync(sessionDir, { recursive: true })
  return {
    config: TeamModeConfigSchema.parse({ base_dir: baseDir }),
    inboxDir: join(baseDir, "runtime", TEAM_RUN_ID, "inboxes", "alice"),
    sessionDir,
    injected: [],
    events: [],
  }
}

function message(messageId: string, body = "hello"): Message {
  return {
    version: 1,
    messageId,
    from: "lead",
    to: "alice",
    kind: "message",
    body,
    timestamp: 1,
  }
}

async function seed(harness: Harness, value: Message): Promise<void> {
  await sendMessage(value, TEAM_RUN_ID, harness.config, { isLead: true, activeMembers: ["alice"] })
}

function poller(harness: Harness) {
  return createMemberSelfPoller({
    teamRunId: TEAM_RUN_ID,
    memberName: "alice",
    config: harness.config,
    sessionDir: harness.sessionDir,
    inject: (content) => harness.injected.push(content),
    appendEvent: (event) => harness.events.push(event),
  })
}

function persistEnvelope(harness: Harness, value: Message): void {
  const entry = {
    type: "custom_message",
    customType: "senpi-task:team-message",
    content: buildPeerMessageEnvelope(value),
    details: { messageId: value.messageId },
  }
  writeFileSync(join(harness.sessionDir, "20260712_session.jsonl"), `${JSON.stringify(entry)}\n`, "utf8")
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("member self-poller", () => {
  test("#given an after-inject hold w2mem #when delivery reaches the crash window #then reservation stays uncommitted until released", async () => {
    // given
    const harness = createHarness()
    const value = message("11111111-1111-4111-8111-111111111111")
    await seed(harness, value)
    let releaseHold = (): void => undefined
    const hold = new Promise<void>((resolve) => { releaseHold = resolve })
    let reportEntered = (): void => undefined
    const entered = new Promise<void>((resolve) => { reportEntered = resolve })
    const selfPoller = createMemberSelfPoller({
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      config: harness.config,
      sessionDir: harness.sessionDir,
      inject: (content) => harness.injected.push(content),
      appendEvent: (event) => harness.events.push(event),
      afterInject: async () => {
        reportEntered()
        await hold
      },
    })

    // when
    const polling = selfPoller.pollOnce()
    await entered

    // then
    expect(harness.injected).toEqual([buildPeerMessageEnvelope(value)])
    expect(existsSync(join(harness.inboxDir, `.delivering-${value.messageId}.json`))).toBe(true)
    expect(existsSync(join(harness.inboxDir, "processed", `${value.messageId}.json`))).toBe(false)

    releaseHold()
    await polling
  })

  test("#given an unread message w2mem #when its envelope reaches the session JSONL #then commit happens only after persistence", async () => {
    // given
    const harness = createHarness()
    const value = message("22222222-2222-4222-8222-222222222222")
    await seed(harness, value)
    const selfPoller = poller(harness)

    // when
    await selfPoller.pollOnce()

    // then
    expect(harness.injected).toEqual([buildPeerMessageEnvelope(value)])
    expect(existsSync(join(harness.inboxDir, `.delivering-${value.messageId}.json`))).toBe(true)
    expect(existsSync(join(harness.inboxDir, "processed", `${value.messageId}.json`))).toBe(false)

    // when durable acknowledgement appears
    persistEnvelope(harness, value)
    await selfPoller.checkPendingAcks()

    // then
    expect(existsSync(join(harness.inboxDir, "processed", `${value.messageId}.json`))).toBe(true)
    expect(harness.events.at(-1)).toEqual({
      type: "team_message_delivered",
      payload: { message_id: value.messageId, from: "lead", to: "alice", kind: "message" },
    })
  })

  test("#given an inject with no acknowledgement yet w2mem #when ack checks repeat #then the reservation is held and never double-injected", async () => {
    // given
    const harness = createHarness()
    const value = message("33333333-3333-4333-8333-333333333333")
    await seed(harness, value)
    const selfPoller = poller(harness)

    // when
    await selfPoller.pollOnce()
    await selfPoller.checkPendingAcks()
    await selfPoller.pollOnce()

    // then
    expect(harness.injected).toHaveLength(1)
    expect(existsSync(join(harness.inboxDir, `.delivering-${value.messageId}.json`))).toBe(true)
    expect(existsSync(join(harness.inboxDir, `${value.messageId}.json`))).toBe(false)

    // when
    persistEnvelope(harness, value)
    await selfPoller.checkPendingAcks()

    // then
    expect(harness.injected).toHaveLength(1)
    expect(existsSync(join(harness.inboxDir, "processed", `${value.messageId}.json`))).toBe(true)
  })

  test("#given a crash after envelope persistence w2mem #when a new poller recovers #then it commits without reinjecting", async () => {
    // given
    const harness = createHarness()
    const value = message("44444444-4444-4444-8444-444444444444")
    await seed(harness, value)
    await poller(harness).pollOnce()
    persistEnvelope(harness, value)

    // when
    await poller(harness).recoverReservations()

    // then
    expect(harness.injected).toHaveLength(1)
    expect(existsSync(join(harness.inboxDir, "processed", `${value.messageId}.json`))).toBe(true)
    expect(existsSync(join(harness.inboxDir, `.delivering-${value.messageId}.json`))).toBe(false)
  })

  test("#given a consumed-ledger stray w2mem #when the poller sees the duplicate unread file #then it acks without injecting", async () => {
    // given
    const harness = createHarness()
    const value = message("55555555-5555-4555-8555-555555555555")
    await seed(harness, value)
    const reservation = await reserveMessageForDelivery(TEAM_RUN_ID, "alice", value.messageId, harness.config)
    expect(reservation).not.toBeNull()
    if (reservation === null) return
    await commitDeliveryReservation(reservation)
    await seed(harness, value)

    // when
    await poller(harness).pollOnce()

    // then
    expect(harness.injected).toEqual([])
    expect(existsSync(join(harness.inboxDir, `${value.messageId}.json`))).toBe(false)
    expect(existsSync(join(harness.inboxDir, "processed", `${value.messageId}.json`))).toBe(true)
  })
  test("#given queued mail arriving in a burst #when an idle member polls #then it waits for a quiet minute and delivers the burst as one turn", async () => {
    // given
    const harness = createHarness()
    let now = 1_000_000_000
    const first = { ...message("33333333-3333-4333-8333-333333333333", "decision one"), delivery: "queue" as const, timestamp: now - 10_000 }
    const second = { ...message("44444444-4444-4444-8444-444444444444", "decision two"), delivery: "queue" as const, timestamp: now - 5_000 }
    await seed(harness, first)
    await seed(harness, second)
    const calls: (readonly string[] | undefined)[] = []
    const selfPoller = createMemberSelfPoller({
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      config: harness.config,
      sessionDir: harness.sessionDir,
      inject: (content, _id, _delivery, ids) => { harness.injected.push(content); calls.push(ids) },
      isBusy: () => false,
      now: () => now,
    })

    // when / then: still inside the quiet window
    await selfPoller.pollOnce()
    expect(harness.injected).toEqual([])

    // when / then: a quiet minute after the newest
    now = second.timestamp + QUEUE_QUIET_MS
    await selfPoller.pollOnce()
    expect(calls).toEqual([[first.messageId, second.messageId]])
  })

  test("queued mail already waiting at turn settlement does not wait for idle quiet", async () => {
    const harness = createHarness()
    const settledAt = 1_000_000_000
    let busy = true
    const queued = { ...message("77777777-7777-4777-8777-777777777777"), delivery: "queue" as const, timestamp: settledAt - 1_000 }
    const later = { ...message("88888888-8888-4888-8888-888888888888"), delivery: "queue" as const, timestamp: settledAt + 1 }
    await seed(harness, queued)
    const received: string[] = []
    const selfPoller = createMemberSelfPoller({
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      config: harness.config,
      sessionDir: harness.sessionDir,
      inject: (_content, id) => received.push(id),
      isBusy: () => busy,
      now: () => settledAt + 10,
    })

    await selfPoller.pollOnce()
    expect(received).toEqual([])
    busy = false
    await seed(harness, later)
    await selfPoller.pollOnce({ settledAt })
    expect(received).toEqual([queued.messageId])
  })

  test("#given queued mail that keeps arriving #when the oldest has waited the maximum hold #then it is delivered without a quiet minute", async () => {
    // given
    const harness = createHarness()
    const now = 2_000_000_000
    const oldest = { ...message("55555555-5555-4555-8555-555555555555"), delivery: "queue" as const, timestamp: now - QUEUE_MAX_HOLD_MS }
    const newest = { ...message("66666666-6666-4666-8666-666666666666"), delivery: "queue" as const, timestamp: now - 1_000 }
    await seed(harness, oldest)
    await seed(harness, newest)
    const selfPoller = createMemberSelfPoller({
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      config: harness.config,
      sessionDir: harness.sessionDir,
      inject: (content) => harness.injected.push(content),
      isBusy: () => false,
      now: () => now,
    })

    // when
    await selfPoller.pollOnce()

    // then
    expect(harness.injected).toHaveLength(1)
  })
})
