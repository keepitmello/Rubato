import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTaskSkillLoader } from "./task-skill-loader"
import {
  createCompletionNotifier,
  type PersistedTaskEvent,
  type TaskRecord,
} from "@rubato/task"

import type { SenpiExtensionAPI } from "../../extension/types"
import { createParentNotifier } from "./parent-notifier"

type SentMessage = {
  readonly message: Record<string, unknown>
  readonly options: Record<string, unknown> | undefined
}

function fakePi(): SenpiExtensionAPI & { readonly sent: SentMessage[] } {
  const sent: SentMessage[] = []
  return {
    sent,
    on: () => undefined,
    registerTool: () => undefined,
    registerCommand: () => undefined,
    registerFlag: () => undefined,
    getFlag: () => undefined,
    sendMessage: (message, options) => {
      sent.push({ message, options })
    },
    sendUserMessage: () => undefined,
    registerMessageRenderer: () => undefined,
  }
}

function completedFallbackRecord(): TaskRecord {
  return {
    task_id: "st_team_fallback",
    name: "team-worker",
    parent_session_id: "lead-session",
    root_session_id: "lead-session",
    depth: 1,
    preset: "worker",
    execution_mode: "process",
    model: "vendor-b/fallback-model",
    requested_model: {
      source: "preset",
      provider: "vendor-a",
      model_id: "primary-model",
      display: "vendor-a/primary-model",
    },
    resolved_model: {
      source: "preset",
      provider: "vendor-b",
      model_id: "fallback-model",
      display: "vendor-b/fallback-model",
    },
    status: "completed",
    residency_state: "resident",
    created_at: "2026-07-28T08:00:00.000Z",
    updated_at: "2026-07-28T08:00:03.000Z",
    final_response: "team worker completed",
    notification: { run_epoch: 0, notified_epoch: -1 },
    notify_on_terminal: false,
  }
}

describe("Rubato runtime task component fallback completion", () => {
  test("#given duplicate terminal delivery #when the task component notifies the lead #then it reports model fallback once at terminal completion", () => {
    // given
    const record = completedFallbackRecord()
    const records = new Map([[record.task_id, record]])
    const pi = fakePi()
    const completion = createCompletionNotifier({
      notifier: createParentNotifier(pi),
      store: {
        load: (taskId: string) => records.get(taskId) ?? null,
        list: () => ({ records: [...records.values()], diagnostics: [] }),
        replace: (next: TaskRecord) => {
          records.set(next.task_id, next)
        },
        mutate: (taskId: string, mutation: (record: TaskRecord) => TaskRecord) => {
          const current = records.get(taskId)
          if (current === undefined) return null
          const next = mutation(current)
          if (next !== current) records.set(taskId, next)
          return next
        },
        appendEvent: (_taskId: string, _event: PersistedTaskEvent) => "events.jsonl",
      },
    })

    // when
    completion.notifyTerminal({
      record,
      parentState: { kind: "idle" },
      runInBackground: true,
    })
    completion.notifyTerminal({
      record,
      parentState: { kind: "idle" },
      runInBackground: true,
    })

    // then
    expect(pi.sent).toHaveLength(1)
    const content = String(pi.sent[0]?.message.content)
    expect(content).not.toContain("fallback:")
    const details = pi.sent[0]?.message.details as readonly { requested_model?: { display?: string }; resolved_model?: { display?: string } }[] | undefined
    expect(details?.[0]?.requested_model?.display).toBe("vendor-a/primary-model")
    expect(details?.[0]?.resolved_model?.display).toBe("vendor-b/fallback-model")
  })

  test("#given custom env with RUBATO_PI_CODING_AGENT_DIR #when createTaskSkillLoader runs #then it resolves skills from that agent dir instead of process.env", () => {
    const scratch = mkdtempSync(join(tmpdir(), "rubato-task-skill-env-"))
    try {
      const customAgentDir = join(scratch, "custom-agent")
      const skillDir = join(customAgentDir, "skills", "env-test-skill")
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(
        join(skillDir, "SKILL.md"),
        "---\nname: env-test-skill\ndescription: skill from custom env\n---\n\nbody\n",
      )
      const loadSkills = createTaskSkillLoader({
        homeDir: join(scratch, "empty-home"),
        env: { RUBATO_PI_CODING_AGENT_DIR: customAgentDir },
      })
      const loaded = loadSkills(["env-test-skill"], scratch)
      expect(loaded.skills?.map((skill) => skill.name)).toEqual(["env-test-skill"])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
