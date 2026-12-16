import { describe, expect, test } from "bun:test"

import { writeCompletionResultFile } from "../completion/notification"
import type { ParentNotifierMessage } from "../completion/types"
import type { TaskRecord } from "../state"
import {
  createTeamBatchWake,
  decideTeamBatchWake,
  type TeamBatchOpenTask,
  type TeamBatchTeam,
} from "./team-batch-wake"

const TEAM_RUN = "2f9e2f40-87f7-4e92-a9ed-3516de761d81"
const LEAD_SESSION = "01a0c81c-9dc1-7701-bd59-fc7a9612db8b"
const STATE_DIR = "/tmp/rubato-team-batch-fixture"

function memberRecord(name: string, taskId: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    task_id: taskId,
    name: `team:${TEAM_RUN}:${name}`,
    parent_session_id: LEAD_SESSION,
    root_session_id: LEAD_SESSION,
    depth: 1,
    execution_mode: "process",
    model: "xai/grok-4.7",
    status: "completed",
    residency_state: "resident",
    created_at: "2026-09-22T08:17:28.761Z",
    updated_at: "2026-09-22T08:21:02.117Z",
    final_response: `${name} report`,
    notify_on_terminal: true,
    notification: { run_epoch: 0, notified_epoch: 0 },
    ...overrides,
  }
}

type Harness = ReturnType<typeof harness>

function harness(options: {
  readonly members?: readonly { name: string; taskId: string | undefined }[]
  readonly records?: readonly TaskRecord[]
  readonly boardItems?: number
  readonly openBoardItems?: number
  readonly openTasks?: readonly TeamBatchOpenTask[]
  readonly unread?: Readonly<Record<string, number>>
  readonly pendingInjected?: Readonly<Record<string, number>>
  readonly failDelivery?: boolean
  readonly sessionId?: string | undefined
  /** Resolves the board read manually, so two evaluate() calls can overlap deterministically. */
  readonly boardGate?: { readonly promise: Promise<void> }
} = {}) {
  const records = new Map((options.records ?? []).map((record) => [record.task_id, record]))
  const delivered: ParentNotifierMessage[] = []
  const members = options.members ?? [
    { name: "owner", taskId: "st_owner" },
    { name: "verifier", taskId: "st_verifier" },
  ]
  const teams: TeamBatchTeam[] = [{ teamRunId: TEAM_RUN, teamName: "agent-result-hygiene", members }]
  const wake = createTeamBatchWake({
    activeTeams: async () => teams,
    currentSessionId: () => ("sessionId" in options ? options.sessionId : LEAD_SESSION),
    loadRecord: (taskId) => records.get(taskId) ?? null,
    boardState: async () => {
      if (options.boardGate !== undefined) await options.boardGate.promise
      return {
        items: options.boardItems ?? 2,
        open: options.openBoardItems ?? 0,
        ...(options.openTasks === undefined ? {} : { openTasks: options.openTasks }),
      }
    },
    pendingInbound: async (_runId, memberName) =>
      (options.unread?.[memberName] ?? 0) + (options.pendingInjected?.[memberName] ?? 0),
    deliver: (message) => {
      if (options.failDelivery === true) throw new Error("parent gone")
      delivered.push(message)
    },
    markWoken: (taskId, epoch) => {
      const current = records.get(taskId)
      if (current === undefined) return
      records.set(taskId, {
        ...current,
        notification: { ...current.notification, aggregate_woken_epoch: epoch },
      })
    },
    stateDir: STATE_DIR,
  })
  return { wake, delivered, records, teams }
}

describe("team batch wake decision", () => {
  test("#given no board items #when every member is parked #then nothing is reported as finished", () => {
    // given: the prompted work is not observable on any board, so 'all parked' proves nothing
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner") },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier") },
    ]

    // when
    const decision = decideTeamBatchWake({ members, boardItems: 0, openBoardItems: 0, pendingInbound: new Set() })

    // then
    expect(decision).toEqual({ kind: "wait", reason: "no-assigned-work" })
  })

  test("#given an assigned item is still open #when every member is parked with no queued mail #then quiescence wakes as blocked", () => {
    // given: nobody is running and nobody has queued mail, so nothing can close the open item without the lead
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner") },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier") },
    ]

    // when
    const decision = decideTeamBatchWake({ members, boardItems: 2, openBoardItems: 1, pendingInbound: new Set() })

    // then
    expect(decision).toEqual({
      kind: "blocked",
      members,
      completed: members,
      inactive: [],
      openTasks: [],
      openBoardItems: 1,
    })
  })

  test("#given open items remain #when every member is parked but one has queued mail #then it waits", () => {
    // given: queued mail will auto-wake the parked resident member, so the team is not quiescent
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner") },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier") },
    ]

    // when
    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 2,
      openTasks: [
        { id: "1", subject: "Engine work", status: "pending" },
        { id: "2", subject: "UI work", status: "in_progress", owner: "verifier" },
      ],
      pendingInbound: new Set(["owner"]),
    })

    // then
    expect(decision).toEqual({ kind: "wait", reason: "member-has-queued-work:owner" })
  })

  test("#given a member is about to be revived by queued mail #when everything else is closed #then it waits", () => {
    // given
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner") },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier") },
    ]

    // when
    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 0,
      pendingInbound: new Set(["verifier"]),
    })

    // then
    expect(decision).toEqual({ kind: "wait", reason: "member-has-queued-work:verifier" })
  })

  test("#given a member is still running #when the other is parked #then it waits", () => {
    // given
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner", { status: "running" }) },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier") },
    ]

    // when
    const decision = decideTeamBatchWake({ members, boardItems: 2, openBoardItems: 0, pendingInbound: new Set() })

    // then
    expect(decision).toEqual({ kind: "wait", reason: "member-unfinished:owner:running" })
  })

  test("#given a member failed #when the board is closed #then it is never a success batch", () => {
    // given
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner") },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier", { status: "error" }) },
    ]

    // when
    const decision = decideTeamBatchWake({ members, boardItems: 2, openBoardItems: 0, pendingInbound: new Set() })

    // then
    expect(decision).toEqual({ kind: "wait", reason: "member-unfinished:verifier:error" })
  })

  test("#given every assigned item is closed and every member parked #then the batch is finished", () => {
    // given
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner") },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier") },
    ]

    // when
    const decision = decideTeamBatchWake({ members, boardItems: 2, openBoardItems: 0, pendingInbound: new Set() })

    // then
    expect(decision.kind).toBe("wake")
  })

  test("#given a parked member left no result #when the batch is otherwise closed #then it is a stalled batch, not a success", () => {
    // given
    const members = [
      { memberName: "owner", record: memberRecord("owner", "st_owner") },
      { memberName: "verifier", record: memberRecord("verifier", "st_verifier", { final_response: "" }) },
    ]

    // when
    const decision = decideTeamBatchWake({ members, boardItems: 2, openBoardItems: 0, pendingInbound: new Set() })

    // then: the whole batch is carried so the bookkeeping closes for every member
    expect(decision).toEqual({ kind: "stalled", members, withoutResult: ["verifier"] })
  })

  test("#given member A stopped with an open task #when member B completes and parks #then quiescence wakes as blocked", () => {
    const members = [
      { memberName: "gateway-owner", record: memberRecord("gateway-owner", "st_gw", { status: "error" }) },
      { memberName: "ui-owner", record: memberRecord("ui-owner", "st_ui") },
    ]
    const openTasks: TeamBatchOpenTask[] = [
      { id: "1", subject: "Fix gateway auth", status: "in_progress", owner: "gateway-owner" },
    ]

    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 1,
      openTasks,
      pendingInbound: new Set(),
    })

    expect(decision).toEqual({
      kind: "blocked",
      members,
      completed: [members[1]!],
      inactive: [members[0]!],
      openTasks,
      openBoardItems: 1,
    })
  })

  test("#given member A stopped with an open task #when member B is still running #then it waits", () => {
    const members = [
      { memberName: "gateway-owner", record: memberRecord("gateway-owner", "st_gw", { status: "error" }) },
      { memberName: "ui-owner", record: memberRecord("ui-owner", "st_ui", { status: "running" }) },
    ]
    const openTasks: TeamBatchOpenTask[] = [
      { id: "1", subject: "Fix gateway auth", status: "in_progress", owner: "gateway-owner" },
    ]

    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 1,
      openTasks,
      pendingInbound: new Set(),
    })

    expect(decision).toEqual({ kind: "wait", reason: "member-unfinished:ui-owner:running" })
  })

  test("#given member A stopped with an open task #when live resident member B has queued mail #then it waits", () => {
    const members = [
      { memberName: "gateway-owner", record: memberRecord("gateway-owner", "st_gw", { status: "error" }) },
      { memberName: "ui-owner", record: memberRecord("ui-owner", "st_ui") },
    ]
    const openTasks: TeamBatchOpenTask[] = [
      { id: "1", subject: "Fix gateway auth", status: "in_progress", owner: "gateway-owner" },
    ]

    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 1,
      openTasks,
      pendingInbound: new Set(["ui-owner"]),
    })

    expect(decision).toEqual({ kind: "wait", reason: "member-has-queued-work:ui-owner" })
  })

  test("#given stopped member A has unread mail #when live resident member B parks #then dead mail does not block quiescence", () => {
    const members = [
      { memberName: "gateway-owner", record: memberRecord("gateway-owner", "st_gw", { status: "error" }) },
      { memberName: "ui-owner", record: memberRecord("ui-owner", "st_ui") },
    ]
    const openTasks: TeamBatchOpenTask[] = [
      { id: "1", subject: "Fix gateway auth", status: "in_progress", owner: "gateway-owner" },
    ]

    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 1,
      openTasks,
      pendingInbound: new Set(["gateway-owner"]),
    })

    expect(decision.kind).toBe("blocked")
  })

  test("#given member A was evicted with an open task #when member B parks #then quiescence wakes as blocked", () => {
    const members = [
      { memberName: "gateway-owner", record: memberRecord("gateway-owner", "st_gw", { residency_state: "evicted" }) },
      { memberName: "ui-owner", record: memberRecord("ui-owner", "st_ui") },
    ]
    const openTasks: TeamBatchOpenTask[] = [
      { id: "1", subject: "Fix gateway auth", status: "in_progress", owner: "gateway-owner" },
    ]

    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 1,
      openTasks,
      pendingInbound: new Set(),
    })

    expect(decision.kind).toBe("blocked")
  })

  test("#given open task belongs only to live resident member B #when member A is stopped and B is parked #then quiescence wakes as blocked", () => {
    const members = [
      { memberName: "gateway-owner", record: memberRecord("gateway-owner", "st_gw", { status: "error" }) },
      { memberName: "ui-owner", record: memberRecord("ui-owner", "st_ui") },
    ]
    const openTasks: TeamBatchOpenTask[] = [
      { id: "2", subject: "Fix UI drawer", status: "in_progress", owner: "ui-owner" },
    ]

    const decision = decideTeamBatchWake({
      members,
      boardItems: 2,
      openBoardItems: 1,
      openTasks,
      pendingInbound: new Set(),
    })

    expect(decision).toEqual({
      kind: "blocked",
      members,
      completed: [members[1]!],
      inactive: [members[0]!],
      openTasks,
      openBoardItems: 1,
    })
  })
})

describe("team batch wake delivery", () => {
  test("#given both members parked and every item closed #when evaluated #then one wake carries both result paths", async () => {
    // given
    const owner = memberRecord("owner", "st_owner")
    const verifier = memberRecord("verifier", "st_verifier")
    writeCompletionResultFile(STATE_DIR, "st_owner", owner.notification.run_epoch, owner.final_response ?? "")
    writeCompletionResultFile(STATE_DIR, "st_verifier", verifier.notification.run_epoch, verifier.final_response ?? "")
    const h: Harness = harness({ records: [owner, verifier] })

    // when
    const results = await h.wake.evaluate()

    // then
    expect(results).toEqual([{ kind: "delivered", teamRunId: TEAM_RUN, members: ["owner", "verifier"] }])
    expect(h.delivered).toHaveLength(1)
    const content = h.delivered[0]?.content ?? ""
    expect(content).toContain("Team batch complete · agent-result-hygiene · 2 member(s) finished")
    expect(content).toContain("completed owner st_owner")
    expect(content).toContain("completed verifier st_verifier")
    expect(content).toContain(`result ${STATE_DIR}/completion-results/st_owner/0.txt`)
    expect(content).toContain(`result ${STATE_DIR}/completion-results/st_verifier/0.txt`)
    // never a body
    expect(content).not.toContain("owner report")
    expect(content).not.toContain("verifier report")
    expect(h.delivered[0]?.triggerTurn).toBe(true)
  })

  test("#given the batch already woke #when evaluated again #then no second wake", async () => {
    // given
    const h: Harness = harness({
      records: [
        memberRecord("owner", "st_owner"),
        memberRecord("verifier", "st_verifier"),
      ],
    })
    await h.wake.evaluate()

    // when
    const second = await h.wake.evaluate()

    // then
    expect(second).toEqual([{ kind: "wait", reason: "already-woken" }])
    expect(h.delivered).toHaveLength(1)
  })

  test("#given a restart after the batch woke #when evaluated on a fresh instance #then it does not repeat", async () => {
    // given: the marker rides the member records, so a new process sees it
    const owner = memberRecord("owner", "st_owner", {
      notification: { run_epoch: 0, notified_epoch: 0, aggregate_woken_epoch: 0 },
    })
    const verifier = memberRecord("verifier", "st_verifier", {
      notification: { run_epoch: 0, notified_epoch: 0, aggregate_woken_epoch: 0 },
    })
    const h: Harness = harness({ records: [owner, verifier] })

    // when
    const results = await h.wake.evaluate()

    // then
    expect(results).toEqual([{ kind: "wait", reason: "already-woken" }])
    expect(h.delivered).toHaveLength(0)
  })

  test("#given a member was revived with follow-up work #when it parks again #then the batch wakes once more", async () => {
    // given
    const h: Harness = harness({
      records: [
        memberRecord("owner", "st_owner", { notification: { run_epoch: 0, notified_epoch: 0, aggregate_woken_epoch: 0 } }),
        memberRecord("verifier", "st_verifier", { notification: { run_epoch: 0, notified_epoch: 0, aggregate_woken_epoch: 0 } }),
      ],
    })
    h.records.set("st_verifier", memberRecord("verifier", "st_verifier", {
      notification: { run_epoch: 1, notified_epoch: 1, aggregate_woken_epoch: 0 },
      final_response: "re-verification verdict",
    }))

    // when
    const results = await h.wake.evaluate()

    // then
    expect(results).toEqual([{ kind: "delivered", teamRunId: TEAM_RUN, members: ["owner", "verifier"] }])
    expect(h.delivered).toHaveLength(1)
    expect(h.records.get("st_verifier")?.notification.aggregate_woken_epoch).toBe(1)
  })

  test("#given a member parked without a result #when evaluated #then a stalled notice is delivered, not a success", async () => {
    // given
    const h: Harness = harness({
      records: [
        memberRecord("owner", "st_owner"),
        memberRecord("verifier", "st_verifier", { final_response: "" }),
      ],
    })

    // when
    const results = await h.wake.evaluate()

    // then
    // the whole batch is reported so the bookkeeping closes for every member
    expect(results).toEqual([{ kind: "stalled", teamRunId: TEAM_RUN, members: ["owner", "verifier"] }])
    const content = h.delivered[0]?.content ?? ""
    expect(content).toContain("Team batch stalled")
    expect(content).toContain("no result left by verifier")
    expect(content).not.toContain("Team batch complete")
  })

  test("#given a stalled notice was delivered #when evaluated again #then it does not repeat", async () => {
    // given: a member that did leave a result must be marked too, or it stays owed forever
    const h: Harness = harness({
      records: [
        memberRecord("owner", "st_owner"),
        memberRecord("verifier", "st_verifier", { final_response: "" }),
      ],
    })
    await h.wake.evaluate()

    // when
    const second = await h.wake.evaluate()

    // then
    expect(second).toEqual([{ kind: "wait", reason: "already-woken" }])
    expect(h.delivered).toHaveLength(1)
    expect(h.records.get("st_owner")?.notification.aggregate_woken_epoch).toBe(0)
    expect(h.records.get("st_verifier")?.notification.aggregate_woken_epoch).toBe(0)
  })

  test("#given two evaluate calls overlap #when both were held on the board read #then the batch wakes exactly once", async () => {
    // given: session_start's chain and the debounced store-mutation schedule both await async reads
    let release = () => {}
    const gate = { promise: new Promise<void>((resolve) => { release = resolve }) }
    const h: Harness = harness({
      records: [memberRecord("owner", "st_owner"), memberRecord("verifier", "st_verifier")],
      boardGate: gate,
    })

    // when: both calls are in flight before either has marked the batch
    const first = h.wake.evaluate()
    const second = h.wake.evaluate()
    await Promise.resolve()
    release()
    const results = await Promise.all([first, second])

    // then: the second call re-reads after the first mark instead of delivering a duplicate
    expect(h.delivered).toHaveLength(1)
    expect(results.flat().filter((result) => result.kind === "delivered")).toHaveLength(1)
    expect(results.flat().filter((result) => result.kind === "wait" && result.reason === "already-woken")).toHaveLength(1)
  })

  test("#given delivery fails #when evaluated #then the batch stays owed instead of being marked woken", async () => {
    // given
    const h: Harness = harness({
      records: [memberRecord("owner", "st_owner"), memberRecord("verifier", "st_verifier")],
      failDelivery: true,
    })

    // when
    const results = await h.wake.evaluate()

    // then
    expect(results[0]?.kind).toBe("failed")
    expect(h.records.get("st_owner")?.notification.aggregate_woken_epoch).toBeUndefined()
  })

  test("#given this session owns no team #when evaluated #then it does nothing", async () => {
    // given
    const h: Harness = harness({
      records: [memberRecord("owner", "st_owner"), memberRecord("verifier", "st_verifier")],
      sessionId: undefined,
    })

    // when
    const results = await h.wake.evaluate()

    // then
    expect(results).toEqual([])
    expect(h.delivered).toHaveLength(0)
  })

  test("#given member A stopped with open task and member B parked #when evaluated #then one blocked wake is delivered and not repeated", async () => {
    const gateway = memberRecord("gateway-owner", "st_gw", { status: "error", final_response: undefined, error_message: "quota exceeded" })
    const ui = memberRecord("ui-owner", "st_ui", { final_response: "UI task completed" })
    writeCompletionResultFile(STATE_DIR, "st_ui", ui.notification.run_epoch, ui.final_response ?? "")
    const h: Harness = harness({
      members: [
        { name: "gateway-owner", taskId: "st_gw" },
        { name: "ui-owner", taskId: "st_ui" },
      ],
      records: [gateway, ui],
      boardItems: 2,
      openBoardItems: 1,
      openTasks: [{ id: "1", subject: "Fix gateway auth", status: "in_progress", owner: "gateway-owner" }],
    })

    const first = await h.wake.evaluate()
    expect(first).toEqual([{ kind: "blocked", teamRunId: TEAM_RUN, members: ["gateway-owner", "ui-owner"] }])
    expect(h.delivered).toHaveLength(1)
    const content = h.delivered[0]?.content ?? ""
    expect(content).toContain("Team batch quiescent")
    expect(content).toContain("0 running, 1 open task(s) stuck on inactive member(s)")
    expect(content).toContain("completed ui-owner st_ui")
    expect(content).toContain(`result ${STATE_DIR}/completion-results/st_ui/0.txt`)
    expect(content).not.toContain("UI task completed")
    expect(content).toContain("inactive gateway-owner st_gw (error)")
    expect(content).toContain("open task #1 [in_progress] Fix gateway auth (owner: gateway-owner)")
    expect(h.delivered[0]?.triggerTurn).toBe(true)

    // Re-evaluating the same quiescent state must not send a duplicate wake.
    const second = await h.wake.evaluate()
    expect(second).toEqual([{ kind: "wait", reason: "already-woken" }])
    expect(h.delivered).toHaveLength(1)
  })

  test("#given all members completed and parked while board tasks remain open #when evaluated #then one quiescent wake surfaces open tasks and does not repeat", async () => {
    const engine = memberRecord("engine-owner", "st_engine", { final_response: "Engine work done" })
    const ui = memberRecord("ui-owner", "st_ui", { final_response: "UI work done" })
    writeCompletionResultFile(STATE_DIR, "st_engine", engine.notification.run_epoch, engine.final_response ?? "")
    writeCompletionResultFile(STATE_DIR, "st_ui", ui.notification.run_epoch, ui.final_response ?? "")
    const h: Harness = harness({
      members: [
        { name: "engine-owner", taskId: "st_engine" },
        { name: "ui-owner", taskId: "st_ui" },
      ],
      records: [engine, ui],
      boardItems: 2,
      openBoardItems: 2,
      openTasks: [
        { id: "1", subject: "Engine runtime", status: "pending" },
        { id: "2", subject: "Settings UI", status: "in_progress", owner: "ui-owner" },
      ],
    })

    const first = await h.wake.evaluate()
    expect(first).toEqual([{ kind: "blocked", teamRunId: TEAM_RUN, members: ["engine-owner", "ui-owner"] }])
    expect(h.delivered).toHaveLength(1)
    const content = h.delivered[0]?.content ?? ""
    expect(content).toContain("Team batch quiescent")
    expect(content).toContain("0 running, 2 open board task(s) remaining")
    expect(content).not.toContain("stuck on inactive member(s)")
    expect(content).toContain("completed engine-owner st_engine")
    expect(content).toContain(`result ${STATE_DIR}/completion-results/st_engine/0.txt`)
    expect(content).toContain("completed ui-owner st_ui")
    expect(content).toContain(`result ${STATE_DIR}/completion-results/st_ui/0.txt`)
    expect(content).toContain("open task #1 [pending] Engine runtime (owner: unassigned)")
    expect(content).toContain("open task #2 [in_progress] Settings UI (owner: ui-owner)")
    expect(h.delivered[0]?.triggerTurn).toBe(true)

    // Re-evaluating the same quiescent state must not send a duplicate wake.
    const second = await h.wake.evaluate()
    expect(second).toEqual([{ kind: "wait", reason: "already-woken" }])
    expect(h.delivered).toHaveLength(1)
  })

  test("#given an owner parked after a direct user chat turn while board work remains open #when evaluated #then it waits instead of waking the lead as blocked", () => {
    const owner = memberRecord("owner", "st_owner", {
      notification: { run_epoch: 2, notified_epoch: 2, aggregate_woken_epoch: 1, user_direct_epoch: 2 },
    })
    expect(decideTeamBatchWake({
      members: [{ memberName: "owner", record: owner }],
      boardItems: 1,
      openBoardItems: 1,
      openTasks: [{ id: "7", subject: "Phase 4-C", status: "in_progress", owner: "owner" }],
      pendingInbound: new Set(),
    })).toEqual({ kind: "wait", reason: "user-direct-turn:owner" })
  })

  test("#given an owner closed all board tasks during a direct user chat turn #when evaluated #then completion still wakes the lead", () => {
    const owner = memberRecord("owner", "st_owner", {
      notification: { run_epoch: 2, notified_epoch: 2, aggregate_woken_epoch: 1, user_direct_epoch: 2 },
    })
    expect(decideTeamBatchWake({
      members: [{ memberName: "owner", record: owner }],
      boardItems: 1,
      openBoardItems: 0,
      pendingInbound: new Set(),
    })).toEqual({ kind: "wake", members: [{ memberName: "owner", record: owner }] })
  })

  test("#given an owner parked with an active background watch while board work remains open #when evaluated #then it waits until the watch ends", () => {
    const owner = memberRecord("owner", "st_owner", {
      notification: { run_epoch: 1, notified_epoch: 1 },
    })
    expect(decideTeamBatchWake({
      members: [{ memberName: "owner", record: owner }],
      boardItems: 1,
      openBoardItems: 1,
      openTasks: [{ id: "7", subject: "Phase 4-C", status: "in_progress", owner: "owner" }],
      pendingInbound: new Set(),
      watchingMembers: new Set(["owner"]),
    })).toEqual({ kind: "wait", reason: "member-watching:owner" })

    // Once the watch clears with board work still open, quiescence surfaces as blocked.
    expect(decideTeamBatchWake({
      members: [{ memberName: "owner", record: owner }],
      boardItems: 1,
      openBoardItems: 1,
      openTasks: [{ id: "7", subject: "Phase 4-C", status: "in_progress", owner: "owner" }],
      pendingInbound: new Set(),
    })).toMatchObject({ kind: "blocked", openBoardItems: 1 })
  })

  test("#given one member errored with an open task while another member is in a direct user chat #when evaluated #then the lead is still woken as blocked", () => {
    const owner = memberRecord("owner", "st_owner", {
      notification: { run_epoch: 2, notified_epoch: 2, aggregate_woken_epoch: 1, user_direct_epoch: 2 },
    })
    const verifier = memberRecord("verifier", "st_verifier", {
      status: "error",
      final_response: undefined,
      error_message: "provider 500",
      notification: { run_epoch: 0, notified_epoch: 0 },
    })
    expect(decideTeamBatchWake({
      members: [
        { memberName: "owner", record: owner },
        { memberName: "verifier", record: verifier },
      ],
      boardItems: 2,
      openBoardItems: 2,
      openTasks: [{ id: "2", subject: "Verify", status: "in_progress", owner: "verifier" }],
      pendingInbound: new Set(),
    })).toMatchObject({ kind: "blocked", openBoardItems: 2 })
  })
})
