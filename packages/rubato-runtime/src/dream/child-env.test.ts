import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"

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

  // 2026-11-30, user: every document and memory is managed to the harness-engineering standard.
  test("#given any dream child #when its env is built #then it points at the bundle's prompting standard", () => {
    const env = childEnv({ HOME: "/home/u" })
    expect(env.PROMPTING_STANDARD).toBe(PROMPTING_STANDARD)
    expect(existsSync(PROMPTING_STANDARD)).toBe(true)
  })
})
