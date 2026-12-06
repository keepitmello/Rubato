import { afterEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { EventJournal } from "../src/journal.js"
import { HOST_ID, SESSION_ID, summary, temporaryDirectory } from "./helpers.js"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => Promise.all(cleanups.splice(0).map((cleanup) => cleanup())))

function snapshotState(revision: number) {
  return { revision, entries: [], tree: [], commands: [], capabilities: [] }
}

describe("event journal, replay, snapshot, and retention", () => {
  test("assigns canonical sequence and requires a snapshot outside retention", async () => {
    const temporary = await temporaryDirectory()
    cleanups.push(temporary.cleanup)
    let now = Date.parse("2026-08-31T00:00:00Z")
    const journal = new EventJournal(join(temporary.path, "journal"), join(temporary.path, "snapshots"), HOST_ID, {
      maxEvents: 3,
      maxAgeMs: 60_000,
      now: () => now,
    })
    await journal.load()
    for (let index = 1; index <= 5; index++) {
      await journal.append(SESSION_ID, "session.changed", { index })
      now += 1_000
    }
    const snapshot = await journal.snapshot(summary(), snapshotState(5))

    expect(snapshot.lastSeq).toBe(5)
    expect(journal.replay(SESSION_ID, 2).type).toBe("events")
    expect(journal.replay(SESSION_ID, 1)).toMatchObject({ type: "snapshot.required", snapshot: { lastSeq: 5 } })
    expect(journal.replay(SESSION_ID, 4)).toMatchObject({ type: "events", events: [{ seq: 5 }] })
  })

  test("rebuilds sequence and snapshot inventory after a hub restart", async () => {
    const temporary = await temporaryDirectory()
    cleanups.push(temporary.cleanup)
    const journalPath = join(temporary.path, "journal")
    const snapshotPath = join(temporary.path, "snapshots")
    const first = new EventJournal(journalPath, snapshotPath, HOST_ID)
    await first.load()
    await first.append(SESSION_ID, "session.changed", { revision: 1 }, true)
    await first.snapshot(summary({ title: "Restored" }), snapshotState(1))

    const restarted = new EventJournal(journalPath, snapshotPath, HOST_ID)
    await restarted.load()
    expect(restarted.lastSeq(SESSION_ID)).toBe(1)
    expect(restarted.summaries()[0]?.title).toBe("Restored")
    expect((await restarted.append(SESSION_ID, "session.changed", { revision: 2 }, true)).seq).toBe(2)
  })

  test("retains only events inside the age window", async () => {
    const temporary = await temporaryDirectory()
    cleanups.push(temporary.cleanup)
    let now = 100_000
    const journal = new EventJournal(join(temporary.path, "journal"), join(temporary.path, "snapshots"), HOST_ID, { maxAgeMs: 1_000, now: () => now })
    await journal.load()
    await journal.append(SESSION_ID, "session.changed", { old: true })
    now += 1_001
    await journal.append(SESSION_ID, "session.changed", { fresh: true })
    expect(journal.replay(SESSION_ID, 0).type).toBe("snapshot.required")
    expect(journal.replay(SESSION_ID, 1)).toMatchObject({ type: "events", events: [{ seq: 2 }] })
  })

  test("prunes sessions that are gone and quiet past retention, and keeps live or recent ones", async () => {
    const { utimes, readdir } = await import("node:fs/promises")
    const temporary = await temporaryDirectory()
    cleanups.push(temporary.cleanup)
    const journalPath = join(temporary.path, "journal")
    const snapshotPath = join(temporary.path, "snapshots")
    const journal = new EventJournal(journalPath, snapshotPath, HOST_ID, { maxAgeMs: 60_000 })
    await journal.load()
    const [live, dead, recent] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333"] as never[]
    for (const id of [live, dead, recent]) await journal.append(id, "session.changed", { id })
    await journal.drain()
    const old = new Date(Date.now() - 3_600_000)
    for (const id of [live, dead]) await utimes(join(journalPath, `${id}.jsonl`), old, old)

    expect(await journal.prune(new Set([live]))).toEqual([dead])
    expect((await readdir(journalPath)).sort()).toEqual([`${live}.jsonl`, `${recent}.jsonl`])
    expect(journal.lastSeq(dead)).toBe(0)
  })
})

