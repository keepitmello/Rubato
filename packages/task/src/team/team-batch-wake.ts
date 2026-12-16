import { createHash } from "node:crypto"

import { buildCompletionDetails, buildCompletionMessage } from "../completion/notification"
import type { CompletionDetails, ParentNotifierMessage } from "../completion/types"
import type { TaskRecord } from "../state"

/**
 * A resident member's turn end is not assignment completion. Wake only after every roster member
 * finishes, all assigned board work closes, and no peer work remains queued. An empty board proves
 * nothing; a missing result is reported as stalled rather than successful. When the team reaches
 * quiescence (0 running members, no queued work for any live resident) with unfinished board items
 * remaining — whether members stopped/errored or all completed and parked without closing the
 * board — wake once with what completed and which board items remain open.
 *
 * Publish a stable batch id to the durable lead mailbox before advancing aggregate_woken_epoch.
 * The mailbox owns reservation, persistence acknowledgment and restart dedupe. An in-memory steer
 * enqueue is not delivery, and neither result bodies nor transcripts belong in the wake.
 */

export type TeamBatchMember = {
  readonly memberName: string
  /** The member's task record, or undefined when the member has no record in this store. */
  readonly record: TaskRecord | undefined
}

export type TeamBatchOpenTask = {
  readonly id: string
  readonly subject: string
  readonly status: string
  readonly owner?: string
}

export type TeamBatchDecision =
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "wake"; readonly members: readonly TeamBatchMember[] }
  // `members` is always the WHOLE batch: the bookkeeping must be closed for every member, otherwise
  // the ones that did leave a result stay owed and the stalled notice repeats forever.
  | { readonly kind: "stalled"; readonly members: readonly TeamBatchMember[]; readonly withoutResult: readonly string[] }
  | {
      readonly kind: "blocked"
      readonly members: readonly TeamBatchMember[]
      readonly completed: readonly TeamBatchMember[]
      readonly inactive: readonly TeamBatchMember[]
      readonly openTasks: readonly TeamBatchOpenTask[]
      readonly openBoardItems: number
    }

export type DecideTeamBatchWakeInput = {
  readonly members: readonly TeamBatchMember[]
  /** Non-deleted board items for the run. */
  readonly boardItems: number
  /** Board items for the run that are not `completed`. */
  readonly openBoardItems: number
  /** Optional details for non-completed board items so blocked wakes can name stuck tasks. */
  readonly openTasks?: readonly TeamBatchOpenTask[]
  /** Members with queued inbound work (unread mail or a pending injected message). */
  readonly pendingInbound: ReadonlySet<string>
  /** Live resident members holding an active background watch (e.g. a monitor) that can still wake them. */
  readonly watchingMembers?: ReadonlySet<string>
}

export function decideTeamBatchWake(input: DecideTeamBatchWakeInput): TeamBatchDecision {
  if (input.members.length === 0) return { kind: "wait", reason: "no-members" }
  for (const member of input.members) {
    if (member.record === undefined) return { kind: "wait", reason: `member-unmapped:${member.memberName}` }
    if (isActiveStatus(member.record.status)) {
      return { kind: "wait", reason: `member-unfinished:${member.memberName}:${member.record.status}` }
    }
  }
  if (input.boardItems === 0) return { kind: "wait", reason: "no-assigned-work" }
  if (input.openBoardItems > 0) {
    const liveResident = input.members.filter((member) => isLiveResidentCompleted(member.record))
    const inactive = input.members.filter((member) => !isLiveResidentCompleted(member.record))
    // Queued mail for a live resident member will auto-wake it; mail for a stopped/inactive member
    // will never be delivered and must not hold quiescence forever.
    for (const member of liveResident) {
      if (input.pendingInbound.has(member.memberName)) {
        return { kind: "wait", reason: `member-has-queued-work:${member.memberName}` }
      }
    }
    const unwoken = input.members.filter((member) => aggregateWokenEpoch(member.record) < runEpoch(member.record))
    const owed = unwoken.some((member) => {
      if (isLiveResidentCompleted(member.record)) {
        if (input.watchingMembers?.has(member.memberName)) return false
        if (isUserDirectEpoch(member.record)) return false
      }
      return true
    })
    if (!owed) {
      const watching = unwoken.find(
        (member) => isLiveResidentCompleted(member.record) && input.watchingMembers?.has(member.memberName),
      )
      if (watching !== undefined) return { kind: "wait", reason: `member-watching:${watching.memberName}` }
      const direct = unwoken.find(
        (member) => isLiveResidentCompleted(member.record) && isUserDirectEpoch(member.record),
      )
      if (direct !== undefined) return { kind: "wait", reason: `user-direct-turn:${direct.memberName}` }
      return { kind: "wait", reason: "already-woken" }
    }
    return {
      kind: "blocked",
      members: input.members,
      completed: liveResident,
      inactive,
      openTasks: input.openTasks ?? [],
      openBoardItems: input.openBoardItems,
    }
  }
  for (const member of input.members) {
    if (member.record !== undefined && member.record.status !== "completed") {
      return { kind: "wait", reason: `member-unfinished:${member.memberName}:${member.record.status}` }
    }
  }
  for (const member of input.members) {
    if (input.pendingInbound.has(member.memberName)) {
      return { kind: "wait", reason: `member-has-queued-work:${member.memberName}` }
    }
  }
  const owed = input.members.some((member) => aggregateWokenEpoch(member.record) < runEpoch(member.record))
  if (!owed) return { kind: "wait", reason: "already-woken" }
  const withoutResult = input.members.filter((member) => !hasResultBody(member.record))
  if (withoutResult.length > 0) {
    return { kind: "stalled", members: input.members, withoutResult: withoutResult.map((m) => m.memberName) }
  }
  return { kind: "wake", members: input.members }
}

export type TeamBatchTeam = {
  readonly teamRunId: string
  readonly teamName: string
  readonly members: readonly { readonly name: string; readonly taskId: string | undefined }[]
}

export type TeamBatchWakePorts = {
  /** Active teams whose lead session is `currentSessionId()`, with their member task map. */
  readonly activeTeams: () => Promise<readonly TeamBatchTeam[]>
  readonly currentSessionId: () => string | undefined
  readonly loadRecord: (taskId: string) => TaskRecord | null
  /** Non-deleted board items for the run, and how many of those are not `completed`. */
  readonly boardState: (teamRunId: string) => Promise<{
    readonly items: number
    readonly open: number
    readonly openTasks?: readonly TeamBatchOpenTask[]
  }>
  readonly pendingInbound: (teamRunId: string, memberName: string) => Promise<number>
  /** Whether a live resident member currently holds an active background watch (e.g. a monitor). */
  readonly isWatching?: (taskId: string) => Promise<boolean>
  /** Resolve only after the stable message id is durable in the recipient inbox (or already consumed). */
  readonly deliver: (message: ParentNotifierMessage, team: TeamBatchTeam, messageId: string) => void | Promise<void>
  /** Stamp only after durable mailbox acceptance, not after an in-memory steer enqueue. */
  readonly markWoken: (taskId: string, epoch: number) => void
  /** Resolved task state dir; result files live under `<stateDir>/completion-results`. */
  readonly stateDir: string
  readonly onError?: (error: unknown) => void
}

export type TeamBatchWakeResult =
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "delivered"; readonly teamRunId: string; readonly members: readonly string[] }
  | { readonly kind: "stalled"; readonly teamRunId: string; readonly members: readonly string[] }
  | { readonly kind: "blocked"; readonly teamRunId: string; readonly members: readonly string[] }
  | { readonly kind: "failed"; readonly teamRunId: string; readonly error: unknown }

export type TeamBatchWake = {
  /** Evaluate every lead-owned active team once. Returns what each run decided. */
  evaluate: () => Promise<readonly TeamBatchWakeResult[]>
  /** Coalesce a burst of store mutations into one evaluation. */
  schedule: () => void
}

export const BATCH_WAKE_DEBOUNCE_MS = 250

export function createTeamBatchWake(ports: TeamBatchWakePorts): TeamBatchWake {
  let scheduled = false
  // evaluate() is serialized. Two producers overlap in production (session_start's chain and the
  // debounced store-mutation schedule, both awaiting the async board/mailbox reads); without a lock
  // both read the pre-mark state and both deliver. Chaining instead of dropping means the second call
  // still sees whatever the first one marked, and a batch that only became true during the first pass
  // is still delivered exactly once.
  let tail: Promise<unknown> = Promise.resolve()

  async function evaluateTeam(team: TeamBatchTeam): Promise<TeamBatchWakeResult> {
    const board = await ports.boardState(team.teamRunId)
    const pending = new Set<string>()
    for (const member of team.members) {
      if ((await ports.pendingInbound(team.teamRunId, member.name)) > 0) pending.add(member.name)
    }
    // Read records after the asynchronous mailbox checks: a queued message may already have revived
    // a member while those checks ran.
    const members: TeamBatchMember[] = team.members.map((member) => ({
      memberName: member.name,
      record: member.taskId === undefined ? undefined : (ports.loadRecord(member.taskId) ?? undefined),
    }))
    const watchingMembers = new Set<string>()
    if (ports.isWatching !== undefined) {
      for (const member of members) {
        if (!isLiveResidentCompleted(member.record) || member.record === undefined) continue
        try {
          if (await ports.isWatching(member.record.task_id)) watchingMembers.add(member.memberName)
        } catch {
          // Best-effort liveness probe; a failed check falls back to normal quiescence detection.
        }
      }
    }
    const decision = decideTeamBatchWake({
      members,
      boardItems: board.items,
      openBoardItems: board.open,
      ...(board.openTasks === undefined ? {} : { openTasks: board.openTasks }),
      pendingInbound: pending,
      ...(watchingMembers.size > 0 ? { watchingMembers } : {}),
    })
    if (decision.kind === "wait") return { kind: "wait", reason: decision.reason }

    const names = decision.members.map((member) => member.memberName)
    const message = decision.kind === "stalled"
      ? buildStalledMessage(team, decision.withoutResult)
      : decision.kind === "blocked"
        ? buildBlockedMessage(
            team,
            decision.completed.map((member) => buildMemberDetails(ports.stateDir, member)),
            decision.inactive,
            decision.openTasks,
            decision.openBoardItems,
          )
        : buildTeamBatchMessage(team, decision.members, decision.members.map((member) => buildMemberDetails(ports.stateDir, member)))
    try {
      await ports.deliver(message, team, teamBatchMessageId(team, decision.members, decision.kind))
    } catch (error) {
      ports.onError?.(error)
      return { kind: "failed", teamRunId: team.teamRunId, error }
    }
    // The inbox now durably owns delivery, including a stalled notice for EVERY member. These
    // markers avoid republishing on ordinary ticks; the stable message id covers a crash mid-mark.
    for (const member of decision.members) {
      const record = member.record
      if (record === undefined) continue
      ports.markWoken(record.task_id, runEpoch(record))
    }
    return decision.kind === "stalled"
      ? { kind: "stalled", teamRunId: team.teamRunId, members: names }
      : decision.kind === "blocked"
        ? { kind: "blocked", teamRunId: team.teamRunId, members: names }
        : { kind: "delivered", teamRunId: team.teamRunId, members: names }
  }

  async function evaluate(): Promise<readonly TeamBatchWakeResult[]> {
    const sessionId = ports.currentSessionId()
    if (sessionId === undefined || sessionId.length === 0) return []
    let teams: readonly TeamBatchTeam[]
    try {
      teams = await ports.activeTeams()
    } catch (error) {
      ports.onError?.(error)
      return []
    }
    const results: TeamBatchWakeResult[] = []
    for (const team of teams) {
      try {
        results.push(await evaluateTeam(team))
      } catch (error) {
        ports.onError?.(error)
        results.push({ kind: "failed", teamRunId: team.teamRunId, error })
      }
    }
    return results
  }

  function serializedEvaluate(): Promise<readonly TeamBatchWakeResult[]> {
    const next = tail.then(evaluate)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  return {
    evaluate: serializedEvaluate,
    schedule(): void {
      if (scheduled) return
      scheduled = true
      const timer = setTimeout(() => {
        scheduled = false
        void serializedEvaluate()
      }, BATCH_WAKE_DEBOUNCE_MS)
      timer.unref?.()
    },
  }
}

function teamBatchMessageId(
  team: TeamBatchTeam,
  members: readonly TeamBatchMember[],
  kind: Exclude<TeamBatchDecision["kind"], "wait">,
): string {
  const runs = members.map((member) => [member.memberName, member.record?.task_id, runEpoch(member.record)])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
  const payload = kind === "wake" ? [team.teamRunId, runs] : [team.teamRunId, kind, runs]
  const hash = createHash("sha256").update(JSON.stringify(payload)).digest("hex")
  // UUIDv8: application-defined, deterministic identity for this roster and its run epochs.
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

function buildMemberDetails(stateDir: string, member: TeamBatchMember): CompletionDetails {
  const record = member.record
  if (record === undefined) throw new TypeError(`team batch member '${member.memberName}' has no record`)
  // Label the member, not the task name (`team:<run>:<member>`): the lead reads a member name.
  return { ...buildCompletionDetails(record, { stateDir }), name: member.memberName }
}

function buildTeamBatchMessage(
  team: TeamBatchTeam,
  members: readonly TeamBatchMember[],
  details: readonly CompletionDetails[],
): ParentNotifierMessage {
  const base = buildCompletionMessage(details)
  const header = `Team batch complete · ${team.teamName} · ${members.length} member(s) finished`
  return {
    ...base,
    content: [header, base.content].join("\n"),
    triggerTurn: true,
  }
}

function buildStalledMessage(team: TeamBatchTeam, members: readonly string[]): ParentNotifierMessage {
  return {
    customType: "rubato.task.completion",
    content: [
      `Team batch stalled · ${team.teamName} · no result left by ${members.join(", ")}`,
      "Every assigned board item is closed and these members are parked with no result body, so the batch cannot be reported as complete.",
    ].join("\n"),
    display: false,
    details: [],
    triggerTurn: true,
  }
}

function buildBlockedMessage(
  team: TeamBatchTeam,
  completedDetails: readonly CompletionDetails[],
  inactive: readonly TeamBatchMember[],
  openTasks: readonly TeamBatchOpenTask[],
  openBoardItems: number,
): ParentNotifierMessage {
  const openCount = openTasks.length > 0 ? openTasks.length : openBoardItems
  const inactiveNames = new Set(inactive.map((member) => member.memberName))
  const hasTaskOnInactive = inactive.length > 0 && (
    openTasks.length === 0 || openTasks.some((task) => task.owner === undefined || inactiveNames.has(task.owner))
  )
  const header = hasTaskOnInactive
    ? `Team batch quiescent · ${team.teamName} · 0 running, ${openCount} open task(s) stuck on inactive member(s)`
    : `Team batch quiescent · ${team.teamName} · 0 running, ${openCount} open board task(s) remaining`
  const lines: string[] = [
    header,
  ]
  if (completedDetails.length > 0) {
    lines.push(buildCompletionMessage(completedDetails).content)
  }
  for (const member of inactive) {
    const record = member.record
    if (record === undefined) continue
    lines.push(`inactive ${member.memberName} ${record.task_id} (${formatInactiveState(record)})`)
  }
  if (openTasks.length > 0) {
    for (const task of openTasks) {
      lines.push(`open task #${task.id} [${task.status}] ${task.subject} (owner: ${task.owner ?? "unassigned"})`)
    }
  } else {
    lines.push(`open tasks: ${openBoardItems} unfinished board item(s)`)
  }
  return {
    customType: "rubato.task.completion",
    content: lines.join("\n"),
    display: false,
    details: completedDetails,
    triggerTurn: true,
  }
}

function isActiveStatus(status: TaskRecord["status"]): boolean {
  return status === "pending" || status === "running"
}

function isLiveResidentCompleted(record: TaskRecord | undefined): boolean {
  return record !== undefined && record.status === "completed" && record.residency_state === "resident"
}

function formatInactiveState(record: TaskRecord): string {
  if (record.status !== "completed" && record.residency_state !== "resident") {
    return `${record.status}/${record.residency_state}`
  }
  return record.status !== "completed" ? record.status : record.residency_state
}

function hasResultBody(record: TaskRecord | undefined): boolean {
  if (record === undefined) return false
  return (record.final_response ?? record.error_message ?? "").length > 0
}

function runEpoch(record: TaskRecord | undefined): number {
  return record?.notification.run_epoch ?? -1
}

function aggregateWokenEpoch(record: TaskRecord | undefined): number {
  return record?.notification.aggregate_woken_epoch ?? -1
}

function isUserDirectEpoch(record: TaskRecord | undefined): boolean {
  if (record === undefined) return false
  const directEpoch = record.notification.user_direct_epoch
  return directEpoch !== undefined && directEpoch === record.notification.run_epoch
}
