import { describe, expect, test } from "bun:test"

import { SIZE_CAPS, companionsOfRefused, fileRefusals, landingGate, retireCap, type StoreChange } from "./gate"

const record = (conclusion: string, extra = "") =>
  `---\ndescription: why the dream lands without approval\n---\n\n## Conclusion\n- ${conclusion}\n\n## Rationale\n- Chose landing without approval.\n${extra}`
const quoted = record("Land without approval.", "- User: \"하나씩 승인하는 건 싫어\"\n\n## Symptom\n결과는 승인 없이 들어가야 해\n")

describe("landing gate refusals", () => {
  test("#given a record whose user quote was reworded #then it is refused", () => {
    const after = quoted.replace("\"하나씩 승인하는 건 싫어\"", "\"승인은 싫어\"")
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: quoted, after }).join()).toContain("quoted text changed")
  })

  test("#given a record whose symptom text was edited #then it is refused", () => {
    const after = quoted.replace("결과는 승인 없이 들어가야 해", "결과는 승인 없이")
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: quoted, after }).join()).toContain("symptom line changed")
  })

  test("#given a symptom section that gains a quote, or a one-word or code quote that changes #then it passes", () => {
    const grown = quoted.replace("결과는 승인 없이 들어가야 해\n", "결과는 승인 없이 들어가야 해\n\n> 새로 한 말\n")
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: quoted, after: grown })).toEqual([])
    const terms = quoted.replace("- Chose", "- `exposure: \"direct pass\"` and \"default\".\n- Chose")
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: terms, after: quoted })).toEqual([])
    const short = quoted.replace("- Chose", "- User: \"ㅇㅇ\"\n- Chose")
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: short, after: short.replace("ㅇㅇ", "응") }).join()).toContain("quoted text changed: \"ㅇㅇ\"")
  })

  test("#given a decisions record without ## Conclusion #then it is refused, also when new", () => {
    const after = quoted.replace("## Conclusion", "## Answer")
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: quoted, after })).toContain("no `## Conclusion` section")
    expect(fileRefusals({ path: "reference/b.md", status: "A", after })).toContain("no `## Conclusion` section")
    expect(fileRefusals({ path: "skills/c/SKILL.md", status: "A", after })).toEqual([])
    // A record that never had one may still change; the one-time cleanup adds it.
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: after, after: `${after}- more\n` })).toEqual([])
  })

  test("#given a record grown past its cap #then it is refused; one over the cap that shrinks passes", () => {
    const cap = SIZE_CAPS["decisions/"]!
    const big = record("x", "y".repeat(cap))
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: quoted, after: big }).join()).toContain("cap")
    expect(fileRefusals({ path: "decisions/a.md", status: "A", after: big }).join()).toContain("cap")
    const bigger = record("x", "y".repeat(cap + 500))
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: bigger, after: big })).toEqual([])
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: big, after: bigger }).join()).toContain("not smaller")
  })

  test("#given a read_only record in decisions/ #then editing or deleting it is refused", () => {
    const pinned = quoted.replace("---\ndescription", "---\nread_only: true\ndescription")
    expect(fileRefusals({ path: "decisions/a.md", status: "M", before: pinned, after: `${pinned}\n- more\n` })).toContain("read_only record changed or removed")
    expect(fileRefusals({ path: "decisions/a.md", status: "D", before: pinned })).toContain("read_only record changed or removed")
  })

  test("#given a run that retires more than the cap #then the whole run is refused", () => {
    expect(retireCap(20)).toBe(5)
    expect(retireCap(229)).toBe(23)
    const deletes: StoreChange[] = Array.from({ length: 6 }, (_, i) => ({ path: `decisions/d${i}.md`, status: "D", before: quoted }))
    const report = deletes.map((change) => `- \`${change.path}\`: deleted — noise`).join("\n")
    expect(landingGate({ changes: deletes, totalRecords: 20, report }).runRefusal).toContain("at most 5")
    expect(landingGate({ changes: deletes.slice(0, 5), totalRecords: 20, report }).runRefusal).toBeUndefined()
    // Moving into the archive retires the record too.
    const archived: StoreChange[] = deletes.flatMap((change) => [change, { path: `archive/${change.path}`, status: "A", after: quoted }])
    expect(landingGate({ changes: archived, totalRecords: 20, report }).runRefusal).toContain("retires 6")
  })

  test("#given a change the report does not name #then that file is refused; an archive copy is named through its source", () => {
    const changes: StoreChange[] = [
      { path: "decisions/a.md", status: "M", before: quoted, after: quoted.replace("- Chose", "- Rejected: per-item approval.\n- Chose") },
      { path: "decisions/b.md", status: "D", before: quoted },
      { path: "archive/decisions/b.md", status: "A", after: quoted },
    ]
    const verdict = landingGate({ changes, totalRecords: 50, report: "## Changed\n- `decisions/b.md`: archived — unused\n" })
    expect([...verdict.refused.keys()]).toEqual(["decisions/a.md"])
    expect(verdict.refused.get("decisions/a.md")).toEqual(["not named in the report"])
  })

  test("#given a merge that rewords the deleted record's user words in its target #then the deletion is refused", () => {
    const target = record("Merged answer.")
    const changes: StoreChange[] = [
      { path: "decisions/old.md", status: "D", before: quoted },
      { path: "decisions/new.md", status: "M", before: target, after: target.replace("- Chose", "- User wants no per-item approval.\n- Chose") },
    ]
    const report = "- `decisions/old.md`: merged into `decisions/new.md` — same question\n- `decisions/new.md`: rewritten — merged\n"
    expect(landingGate({ changes, totalRecords: 50, report }).refused.get("decisions/old.md")?.join()).toContain("merged into decisions/new.md")
    const kept: StoreChange[] = [changes[0]!, { ...changes[1]!, after: `${target}- User: "하나씩 승인하는 건 싫어"\n\n## Symptom\n결과는 승인 없이 들어가야 해\n` }]
    expect(landingGate({ changes: kept, totalRecords: 50, report }).refused.size).toBe(0)
  })

  test("#given an archive copy that differs from its source, or a deletion inside the archive #then both are refused", () => {
    const report = "- `decisions/a.md`: archived — unused\n- `archive/decisions/old.md`: deleted\n"
    const verdict = landingGate({ totalRecords: 50, report, changes: [
      { path: "decisions/a.md", status: "D", before: quoted },
      { path: "archive/decisions/a.md", status: "A", after: quoted.replace("싫어", "좋아") },
      { path: "archive/decisions/old.md", status: "D", before: quoted },
    ] })
    expect(verdict.refused.get("archive/decisions/a.md")).toEqual(["an archive entry must be an unchanged copy of the record it retires"])
    expect(verdict.refused.get("archive/decisions/old.md")).toEqual(["the archive is not emptied by a run"])
  })

  test("#given a refused merge target #then the record merged into it is put back too", () => {
    const report = "- `decisions/old.md`: merged into `decisions/new.md` — same question\n- `decisions/x.md`: deleted — noise\n"
    expect(companionsOfRefused(report, new Set(["decisions/new.md"]), new Set(["decisions/old.md", "decisions/x.md"]))).toEqual(["decisions/old.md"])
  })
})
