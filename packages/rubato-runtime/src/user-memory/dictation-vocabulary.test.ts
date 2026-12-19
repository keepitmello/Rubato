// What reaches the user dream for dictation's vocabulary: the terms a project dream noticed in the
// user's words, the companion dream's inbox, and the words dictation got wrong and the person fixed.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  CORRECTIONS_FILE,
  INBOX_DIR,
  cleanTerm,
  collectPending,
  consumeInputs,
  hasPending,
  normalizeObservations,
} from "./observations"
import { userStore } from "./store"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function memoryRoot() {
  const root = mkdtempSync(join(tmpdir(), "rubato-vocabulary-"))
  dirs.push(root)
  const store = userStore(root)
  mkdirSync(join(store.paths.runtime, INBOX_DIR), { recursive: true })
  return { root, store }
}

const NOW = Date.parse("2026-11-20T12:00:00Z")

describe("dictation vocabulary inputs", () => {
  test("a project dream's term line becomes an observation that keeps the term", () => {
    const sessions = [{ header: { id: "s1" }, userTurns: [{ text: "BrokerDemo 입금 화면 0원 표시 봐 줘", at: "2026-11-20T02:00:00Z" }] }]
    const [observation] = normalizeObservations(
      '{"term": "BrokerDemo", "quote": "BrokerDemo 입금 화면", "session": "s1"}\n{"term": "<bad>"}\n',
      sessions as never,
      { project: "demo-app", runId: "r1", seenAt: "2026-11-20T03:00:00Z" },
    )
    expect(observation).toMatchObject({ term: "BrokerDemo", typed: true, claim: 'The user says "BrokerDemo"', at: "2026-11-20T02:00:00Z" })
    expect(cleanTerm("  Vault\nOne ")).toBe("Vault One")
    expect(cleanTerm("x".repeat(61))).toBeUndefined()
  })

  test("a voice quote without its marker cannot certify a term, even if the model calls it typed", () => {
    const userTurns = [
      { text: "[voice] 이름은 토리안", at: "a" }, { text: "\u2063토리안 맞아", at: "b" },
      { text: "봇의 토리안", automated: true, at: "c" }, { text: "Arcaea 작업", at: "d" },
    ]
    const input = [{ term: "토리안", typed: true, quote: "토리안" }, { term: "토리안", quote: "Arcaea" },
      { term: "무근거" }, { term: "Arcaea", quote: "Arcaea 작업" }, { claim: "Keep voice preferences", quote: "토리안 맞아" }]
    const found = normalizeObservations(input.map(x => JSON.stringify(x)).join("\n"),
      [{ header: { id: "s" }, userTurns }] as never, { project: "app", runId: "run", seenAt: "today" })
    expect(found.map(o => o.term ?? o.claim)).toEqual(["Arcaea", "Keep voice preferences"])
  })

  test("the companion's inbox and new corrections are pending once, then taken", async () => {
    const { root, store } = memoryRoot()
    writeFileSync(join(store.paths.runtime, INBOX_DIR, "segno-1.json"), JSON.stringify([
      { claim: 'The user says "벳위즈"', term: "벳위즈", typed: true, quote: "벳위즈 순수 수수료", project: "segno", seenAt: "2026-11-20T04:00:00Z", kind: "session" },
      { claim: "Legacy unknown origin", term: "미확인", kind: "session" },
    ]))
    writeFileSync(join(store.paths.runtime, CORRECTIONS_FILE), [
      JSON.stringify({ at: "2026-08-01T00:00:00Z", from: "오래된", to: "기록" }),
      JSON.stringify({ at: "2026-11-20T05:00:00Z", from: "출근", to: "출금" }),
      "not json",
      JSON.stringify({ at: "2026-11-20T06:00:00Z", from: "로바토", to: "루바토" }),
      "",
    ].join("\n"))

    const pending = await collectPending(root, store, NOW)
    expect(pending.observations.map((entry) => entry.term)).toEqual(["벳위즈"])
    expect(pending.runs).toEqual(["inbox:segno-1.json"])
    // Older than the retention, so the dream never sees it.
    expect(pending.corrections.map((entry) => entry.to)).toEqual(["출금", "루바토"])
    expect(hasPending(pending)).toBe(true)

    await consumeInputs(store, pending, { runId: "u1", status: "merged", at: "2026-11-20T07:00:00Z" }, NOW)
    const { dictationTerms, dictationTermsPath } = await import(new URL("../../../../harness/t3-integration/src/voice/vocabulary.mjs", import.meta.url).href)
    const env = { RUBATO_MEMORY_HOME: root }
    mkdirSync(join(store.paths.repo, "vocabulary"), { recursive: true })
    writeFileSync(dictationTermsPath(env), "## Conclusion\n- 벳위즈\n- 미확인\n- 로바토\n- 루바토\n")
    expect(dictationTerms(env)).toEqual(["벳위즈", "루바토"])
    const after = await collectPending(root, store, NOW)
    expect(after.runs).toEqual([])
    expect(after.corrections).toEqual([])
    expect(hasPending(after)).toBe(false)

    writeFileSync(join(store.paths.runtime, CORRECTIONS_FILE), `${JSON.stringify({ at: "2026-11-20T08:00:00Z", from: "세뇨", to: "Segno" })}\n`, { flag: "a" })
    expect((await collectPending(root, store, NOW)).corrections.map((entry) => entry.to)).toEqual(["Segno"])
  })
})
