import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { childEnv, PROMPTING_STANDARD } from "./child-env"

describe("childEnv", () => {
  // 2026-10-04: a dream started from inside a notes-mode session failed on every rung at the notes gate.
  test("#given a caller session's identity and context mode #when the dream child env is built #then neither is passed on and the profile is pinned", () => {
    const env = childEnv({
      HOME: "/home/u", PATH: "/bin",
      PI_SESSION_ID: "s1", PI_MODEL: "m", RUBATO_CONTEXT_MODE: "history-notes", RUBATO_CONTEXT_MODE_ORIGIN: "session",
    })
    expect(env.PI_SESSION_ID).toBeUndefined()
    expect(env.PI_MODEL).toBeUndefined()
    expect(env.RUBATO_CONTEXT_MODE).toBeUndefined()
    expect(env.RUBATO_CONTEXT_MODE_ORIGIN).toBeUndefined()
    expect(env.PI_CODING_AGENT_DIR).toBe("/home/u/.rubato-pi/agent")
    expect(env.PATH).toBe("/bin")
  })

  // 2026-11-30, user: every document and memory is managed to the claude-prompting-lab standard.
  test("#given any dream child #when its env is built #then it points at the bundle's prompting standard, which every writer persona names", () => {
    const env = childEnv({ HOME: "/home/u" })
    expect(env.PROMPTING_STANDARD).toBe(PROMPTING_STANDARD)
    expect(existsSync(PROMPTING_STANDARD)).toBe(true)
    expect(readFileSync(PROMPTING_STANDARD, "utf8")).toContain("name: claude-prompting-lab")
    for (const persona of ["dream-persona.md", "../user-memory/user-dream-persona.md", "../user-memory/user-ask-persona.md", "../../../../harness/skills/memory-discipline/SKILL.md"]) {
      expect(readFileSync(join(import.meta.dir, persona), "utf8")).toContain("$PROMPTING_STANDARD")
    }
  })
})
