import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { SpawnJob } from "./job"
import { isAgyDreamModel, parseAgyDreamModel, resolveAgyDreamTarget } from "./agy-job"
import { collectVerifiedSkillInputs, detectUserLanguage, discoverAllSessionFiles } from "./skill-evidence"
import { evaluateSkillProposalGate } from "./skill-gate"
import { parseDraftResponse, parseTriageResponse, runSkillProposalPass } from "./skill-proposals"
import {
  MANAGED_SKILL_MARKER,
  detectAuthorEnvironment,
  hashContent,
  proposalFingerprint,
  readProposals,
  recordRejectedFingerprint,
  scanInstalledSkills,
} from "./skill-store"

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function writeJsonlSession(filePath: string, input: {
  id: string
  cwd: string
  startedAt?: string
  turns: readonly { user: string; assistant: string; at?: string }[]
}): void {
  const startedAt = input.startedAt ?? "2026-12-09T10:00:00.000Z"
  const lines: string[] = [
    JSON.stringify({ type: "session", version: 3, id: input.id, timestamp: startedAt, cwd: input.cwd }),
  ]
  for (const [idx, turn] of input.turns.entries()) {
    const at = turn.at ?? new Date(Date.parse(startedAt) + (idx + 1) * 60_000).toISOString()
    lines.push(JSON.stringify({
      type: "message",
      timestamp: at,
      message: { role: "user", content: [{ type: "text", text: turn.user }] },
    }))
    lines.push(JSON.stringify({
      type: "message",
      timestamp: new Date(Date.parse(at) + 10_000).toISOString(),
      message: { role: "assistant", content: [{ type: "text", text: turn.assistant }] },
    }))
  }
  mkdirSync(join(filePath, ".."), { recursive: true })
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8")
}

function writeTeamVerifierRun(teamsDir: string, input: {
  teamRunId: string
  leadSessionId: string
  verdict: string
  subject?: string
}): void {
  const runDir = join(teamsDir, input.teamRunId)
  mkdirSync(join(runDir, "tasks"), { recursive: true })
  writeFileSync(join(runDir, "state.json"), JSON.stringify({
    version: 1,
    teamRunId: input.teamRunId,
    teamName: "verify-team",
    leadSessionId: input.leadSessionId,
    createdAt: Date.parse("2026-12-09T10:05:00.000Z"),
    members: [
      { name: "owner", kind: "owner", status: "completed" },
      { name: "verifier", kind: "verifier", status: "completed" },
    ],
  }), "utf8")
  writeFileSync(join(runDir, "tasks", "1.json"), JSON.stringify({
    id: "1",
    owner: "verifier",
    status: "completed",
    subject: input.subject ?? `Independent verification: ${input.verdict}`,
    description: `Verdict: ${input.verdict} after running full regression suite.`,
  }), "utf8")
}

const FAKE_LAUNCH = { command: "fake-engine", prefixArgs: [], env: {} }

describe("skill-evidence hard filter & multi-thread discovery", () => {
  test("drops unverified one-off sessions and FAIL verdicts before any LLM call", () => {
    const root = makeTempDir("rubato-skill-ev-")
    try {
      const sessionsDir = join(root, "sessions")
      const teamsDir = join(root, "teams")
      const unverified = join(sessionsDir, "s1.jsonl")
      const failedVerify = join(sessionsDir, "s2.jsonl")

      writeJsonlSession(unverified, {
        id: "sess-oneoff",
        cwd: "/repo/demo",
        turns: [{ user: "잠깐 이 로그 한 번만 봐줘", assistant: "확인했습니다. 그냥 임시로 넘어가도 될 것 같아요." }],
      })
      writeJsonlSession(failedVerify, {
        id: "sess-failed",
        cwd: "/repo/demo",
        turns: [{ user: "결제 테스트 돌려봐", assistant: "verifier verdict: FAIL — 웹훅 검증이 깨졌습니다." }],
      })
      writeTeamVerifierRun(teamsDir, {
        teamRunId: "team-fail-1",
        leadSessionId: "sess-failed",
        verdict: "FAIL",
      })

      const bundles = collectVerifiedSkillInputs({
        store: "demo",
        sessionPaths: [unverified, failedVerify],
        sinceMs: () => 0,
        teamsRuntimeDir: teamsDir,
      })
      expect(bundles).toHaveLength(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("accepts independent verifier PASS and repeated confirmed success across >=2 sessions", () => {
    const root = makeTempDir("rubato-skill-ev-pass-")
    try {
      const sessionsDir = join(root, "sessions")
      const agyDir = join(root, "agy-bridge-sessions")
      const teamsDir = join(root, "teams")

      const passSession = join(sessionsDir, "pass.jsonl")
      writeJsonlSession(passSession, {
        id: "sess-pass",
        cwd: "/repo/demo",
        turns: [{ user: "해외 PG 웹훅 검증 절차 마무리해줘", assistant: "독립 검증자 PASS 판정 완료했습니다." }],
      })
      writeTeamVerifierRun(teamsDir, {
        teamRunId: "team-pass-1",
        leadSessionId: "sess-pass",
        verdict: "PASS",
      })

      const rep1 = join(sessionsDir, "rep1.jsonl")
      const rep2 = join(agyDir, "rep2.jsonl")
      writeJsonlSession(rep1, {
        id: "sess-rep-1",
        cwd: "/repo/demo",
        turns: [
          { user: "테스트 트리에서 `with-test-tree.sh` 돌려줘", assistant: "`with-test-tree.sh`로 검증 통과했습니다." },
          { user: "좋아 완벽해", assistant: "끝났습니다." },
        ],
      })
      writeJsonlSession(rep2, {
        id: "sess-rep-2",
        cwd: "/repo/demo",
        turns: [
          { user: "이번에도 `with-test-tree.sh`로 검증하자", assistant: "`with-test-tree.sh` 전부 통과했습니다." },
          { user: "됐어 고마워", assistant: "완료했습니다." },
        ],
      })

      const discovered = discoverAllSessionFiles({
        sessionsRoots: [sessionsDir, agyDir],
        sinceMs: () => 0,
      })
      expect(discovered.map((d) => d.sessionId).sort()).toEqual(["sess-pass", "sess-rep-1", "sess-rep-2"])

      const bundles = collectVerifiedSkillInputs({
        store: "demo",
        sessionPaths: discovered.map((d) => d.path),
        sinceMs: () => 0,
        teamsRuntimeDir: teamsDir,
      })
      expect(bundles).toHaveLength(3)
      const passBundle = bundles.find((b) => b.sessionId === "sess-pass")
      expect(passBundle?.evidence[0]?.kind).toBe("verifier_pass")
      expect(passBundle?.language).toBe("ko")
      expect(detectUserLanguage(["Run the test suite and check diffs"])).toBe("en")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("skill-gate safety, evidence, and author boundary enforcement", () => {
  const validEvidence = [{
    kind: "verifier_pass" as const,
    sessionId: "sess-1",
    timestamp: "2026-12-09T10:10:00.000Z",
    teamRunId: "team-1",
    verdict: "PASS",
    excerpt: "Independent verifier PASS",
  }]

  const baseDraft = [
    "---",
    "name: pg-live-check",
    "description: Verify overseas PG checkout and webhook ledger parity before release.",
    "---",
    "",
    "# 해외 PG 검증",
    "",
    "## 목적",
    "실거래 키를 건드리지 않고 샌드박스 결제로 원장 합계를 검증한다.",
    "",
    "## 금지",
    "- 승인 없이 운영 키를 절대 사용하지 않는다.",
  ].join("\n")

  test("rejects delete actions, missing evidence, and single-session repeated_success", () => {
    const deleteRes = evaluateSkillProposalGate({
      proposal: {
        kind: "skill",
        action: "delete",
        skillName: "pg-live-check",
        targetScope: "user",
        title: "Delete skill",
        summary: "Removing old skill",
        behaviorChange: "Stop loading skill",
        preservedGuarantees: "None needed",
        draftContent: baseDraft,
        evidence: validEvidence,
        fingerprint: "fp-del",
      },
      isAuthor: true,
      bundledNames: new Set(),
      existingPending: [],
      rejectedFingerprints: [],
    })
    expect(deleteRes.ok).toBe(false)
    expect(deleteRes.reasons.some((r) => r.includes("forbidden action"))).toBe(true)

    const noEvRes = evaluateSkillProposalGate({
      proposal: {
        kind: "skill",
        action: "create",
        skillName: "pg-live-check",
        targetScope: "user",
        title: "PG 검증",
        summary: "검증 절차 추가",
        behaviorChange: "원장 대조 누락 방지",
        preservedGuarantees: "운영 키 격리 유지",
        draftContent: baseDraft,
        evidence: [{ kind: "repeated_success", sessionId: "only-one", timestamp: "2026-12-09T10:00:00Z", excerpt: "once" }],
        fingerprint: "fp-noev",
      },
      isAuthor: false,
      bundledNames: new Set(),
      existingPending: [],
      rejectedFingerprints: [],
    })
    expect(noEvRes.ok).toBe(false)
    expect(noEvRes.reasons.some((r) => r.includes("at least 2 sessions"))).toBe(true)
  })

  test("blocks silent removal of existing safety/permission rules on update", () => {
    const before = [
      "---",
      "name: pg-live-check",
      "description: Verify PG checkout.",
      "---",
      "",
      "# PG 검증",
      "- 승인 없이 운영 키를 절대 사용하지 않는다.",
      "- Never delete production ledger rows without explicit user approval.",
    ].join("\n")
    const strippedAfter = [
      "---",
      "name: pg-live-check",
      "description: Verify PG checkout faster.",
      "---",
      "",
      "# PG 검증",
      "- 테스트 결제 후 로그를 본다.",
    ].join("\n")

    const res = evaluateSkillProposalGate({
      proposal: {
        kind: "skill",
        action: "update",
        skillName: "pg-live-check",
        targetScope: "user",
        title: "PG 검증 단순화",
        summary: "절차를 짧게 줄임",
        behaviorChange: "불필요한 단계 제거",
        preservedGuarantees: "기본 확인 유지",
        draftContent: strippedAfter,
        evidence: validEvidence,
        fingerprint: "fp-strip",
      },
      existingContent: before,
      isAuthor: false,
      bundledNames: new Set(),
      existingPending: [],
      rejectedFingerprints: [],
    })
    expect(res.ok).toBe(false)
    expect(res.reasons.some((r) => r.includes("permission/safety rule appears removed"))).toBe(true)
  })

  test("enforces author-only boundary for bundled skills", () => {
    const nonAuthor = evaluateSkillProposalGate({
      proposal: {
        kind: "skill",
        action: "update",
        skillName: "agent-taskforce",
        targetScope: "user",
        title: "Update bundled skill",
        summary: "Refine handoff wording",
        behaviorChange: "Clarify verifier handoff",
        preservedGuarantees: "Keeps independence contract",
        draftContent: baseDraft.replace("pg-live-check", "agent-taskforce"),
        evidence: validEvidence,
        fingerprint: "fp-bundled",
      },
      isAuthor: false,
      bundledNames: new Set(["agent-taskforce"]),
      existingPending: [],
      rejectedFingerprints: [],
    })
    expect(nonAuthor.ok).toBe(false)
    expect(nonAuthor.reasons.some((r) => r.includes("author environments"))).toBe(true)
  })
})

describe("runSkillProposalPass two-stage prompting-lab pipeline", () => {
  test("the same brief contract keeps technical content folded and refuses ungrounded candidates", () => {
    const brief = { problem: "Receipts went missing.", action: "Keep a copy.", effect: "Returns are easier.", scope: "Paid orders only." }
    const details = { change: "Save a receipt", guarantees: "No early receipt", draft: "```ts\nsaveReceipt()\n```" }
    const draft = { kind: "structural", action: "note", skillName: "receipt-copy", brief, details, checkSpec: "One receipt per payment." } as const
    expect(parseDraftResponse(JSON.stringify(draft))).toEqual({ value: { ...draft, files: [] } })
    for (const problem of ["Check `saveReceipt()`", "Change receipts.ts", "API 오류가 나요", ""]) {
      expect(parseDraftResponse(JSON.stringify({ ...draft, brief: { ...brief, problem } }))).toHaveProperty("error")
    }
    expect(parseDraftResponse('{"skip":true}')).toEqual({ value: null })
    expect(parseTriageResponse(JSON.stringify({ candidates: [{ ...draft, reason: "Missing receipt", target: "workspace" }] }))).toEqual({ value: [] })
  })

  test("never overwrites live skills, uses 2 stages with prompting-lab + user language, and respects author boundary", async () => {
    const root = makeTempDir("rubato-skill-pass-")
    try {
      const memoryRoot = join(root, "memory")
      const home = join(root, "home")
      const agentsSkillsDir = join(home, ".agents", "skills")
      const repoRoot = join(root, "rubato-checkout")
      const bundledDir = join(repoRoot, "harness", "skills")
      const teamsDir = join(root, "teams")
      const sessionsDir = join(root, "sessions")

      mkdirSync(join(repoRoot, ".git"), { recursive: true })
      mkdirSync(join(bundledDir, "agent-taskforce"), { recursive: true })
      mkdirSync(join(bundledDir, "harness-engineering"), { recursive: true })
      mkdirSync(agentsSkillsDir, { recursive: true })

      writeFileSync(join(bundledDir, "harness-engineering", "SKILL.md"), "---\nname: harness-engineering\ndescription: Prompting lab\n---\n# Prompting Lab Sentinel Rule\nFix structure before wording.\n", "utf8")
      const bundledOriginal = "---\nname: agent-taskforce\ndescription: Team orchestration\n---\n# Team\n- Never bypass user approval.\n"
      writeFileSync(join(bundledDir, "agent-taskforce", "SKILL.md"), bundledOriginal, "utf8")
      symlinkSync(join(bundledDir, "agent-taskforce"), join(agentsSkillsDir, "agent-taskforce"))

      // Windows-style managed skill marker directory.
      mkdirSync(join(agentsSkillsDir, "keep-simple"), { recursive: true })
      writeFileSync(join(agentsSkillsDir, "keep-simple", "SKILL.md"), "---\nname: keep-simple\ndescription: Keep simple\n---\n# Simple\n", "utf8")
      writeFileSync(join(agentsSkillsDir, "keep-simple", MANAGED_SKILL_MARKER), JSON.stringify({ managedBy: "rubato" }), "utf8")

      // User-owned skill.
      mkdirSync(join(agentsSkillsDir, "my-deploy"), { recursive: true })
      const userSkillOriginal = "---\nname: my-deploy\ndescription: Personal deploy helper\n---\n# 내 배포 절차\n- 승인 없이 운영 DB를 절대 초기화하지 않는다.\n"
      writeFileSync(join(agentsSkillsDir, "my-deploy", "SKILL.md"), userSkillOriginal, "utf8")

      expect(detectAuthorEnvironment({ repoRoot }).isAuthor).toBe(true)
      const installed = scanInstalledSkills({ agentsSkillsDir, bundledSourceDir: bundledDir })
      expect(installed.find((s) => s.name === "agent-taskforce")?.ownership).toBe("bundled-source")
      expect(installed.find((s) => s.name === "keep-simple")?.ownership).toBe("bundled-managed")
      expect(installed.find((s) => s.name === "my-deploy")?.ownership).toBe("user")

      const passSession = join(sessionsDir, "s-pass.jsonl")
      const source = join(root, "deploy.sh")
      writeFileSync(source, "prepare\npublish\n")
      writeJsonlSession(passSession, {
        id: "sess-korean-pass",
        cwd: "/work/app",
        turns: [
          { user: "내 배포 스크립트 deploy.sh 검증하고 문제 없으면 정리해줘", assistant: "독립 검증자 PASS 판정 완료. 배포 전 마이그레이션 드라이런 확인이 핵심입니다." },
        ],
      })
      writeTeamVerifierRun(teamsDir, {
        teamRunId: "team-deploy-pass",
        leadSessionId: "sess-korean-pass",
        verdict: "PASS",
      })

      const calls: { model: string; message: string }[] = []
      const fakeSpawn: SpawnJob = async ({ args }) => {
        const modelIdx = args.indexOf("--model")
        const model = modelIdx >= 0 ? args[modelIdx + 1]! : "unknown"
        const message = args.at(-1) ?? ""
        calls.push({ model, message })

        // Stage 1 triage call
        if (calls.length === 1) {
          return {
            code: 0,
            stdout: JSON.stringify({
              candidates: [
                {
                  kind: "skill",
                  action: "update",
                  skillName: "agent-taskforce",
                  reason: "Bundled skill should be blocked for non-authors",
                  sessionIds: ["sess-korean-pass"],
                },
                {
                  kind: "skill",
                  action: "update",
                  skillName: "my-deploy",
                  reason: "Add verified dry-run check before deployment",
                  sessionIds: ["sess-korean-pass"],
                },
                {
                  kind: "structural",
                  action: "note",
                  target: "workspace",
                  skillName: "deploy-guard",
                  reason: "Missing CLI guard belongs in deploy script, not skill prose",
                  sessionIds: ["sess-korean-pass"],
                },
              ],
            }),
          }
        }
        // Stage 2 drafting for my-deploy
        if (message.includes("TARGET_SKILL_NAME: my-deploy")) {
          return {
            code: 0,
            stdout: JSON.stringify({
              kind: "skill",
              action: "update",
              skillName: "my-deploy",
              brief: { problem: "배포 도중 충돌을 뒤늦게 발견했어요.", action: "배포 전에 미리 확인해요.",
                effect: "배포 중단을 줄일 수 있어요.", scope: "자료를 옮기는 배포에만 적용해요." },
              checkSpec: "충돌하는 배포가 시작되지 않아요.",
              details: {
                change: "실제 배포 실행 전 마이그레이션 드라이런으로 스키마 충돌을 먼저 걸러냅니다.",
                guarantees: "승인 없이 운영 DB를 절대 초기화하지 않는 기존 금지 규칙을 그대로 유지합니다.",
                draft: [
                "---",
                "name: my-deploy",
                "description: Personal deploy helper with pre-flight dry-run verification",
                "---",
                "",
                "# 내 배포 절차",
                "- 승인 없이 운영 DB를 절대 초기화하지 않는다.",
                "- 스키마 변경이 포함된 배포는 실행 전 마이그레이션 드라이런 통과 여부를 확인한다.",
                ].join("\n"),
              },
            }),
          }
        }
        // Stage 2 structural note
        return {
          code: 0,
          stdout: JSON.stringify({
            kind: "structural",
            action: "note",
            skillName: "deploy-guard",
            brief: { problem: "배포 확인을 건너뛰기도 해요.", action: "확인을 마쳐야 배포할 수 있게 해요.",
              effect: "실수로 배포하는 일을 막을 수 있어요.", scope: "지금처럼 직접 확인할 수 있어요." },
            files: ["deploy.sh"], checkSpec: "확인 기록이 없으면 배포가 멈춰요.",
            details: {
              change: "실수 시 스크립트 레벨에서 즉시 중단되도록 구조를 개선합니다.",
              guarantees: "기존 수동 확인 절차를 해치지 않습니다.",
              draft: "deploy.sh 실행 시 --dry-run 통과 기록이 없으면 종료 코드 1로 차단하도록 구조 보강 필요.",
            },
          }),
        }
      }

      // Run as an ordinary (non-author) user: bundled skill update must be skipped/blocked.
      const res = await runSkillProposalPass({
        store: "app",
        memoryRoot,
        sessionPaths: [passSession],
        sinceMs: () => 0,
        launch: FAKE_LAUNCH,
        draftLadder: [{ model: "anthropic/claude-opus-5-5", thinking: "high" }],
        triageLadder: [{ model: "anthropic/claude-haiku-5-5", thinking: "medium" }],
        runDir: join(root, "run-1"),
        runId: "run-1",
        workspacePath: root,
        projectId: "project-1",
        home,
        repoRoot,
        agentsSkillsDir,
        teamsRuntimeDir: teamsDir,
        allowBundledProposals: false,
        spawnJob: fakeSpawn,
      })

      expect(res.verifiedSessions).toBe(1)
      expect(res.triaged).toBe(3)
      // Bundled skill was blocked before Stage 2; my-deploy + deploy-guard were staged.
      expect(res.created).toHaveLength(2)
      expect(res.structural).toBe(1)
      expect(res.rejectedByGate.some((r) => r.skillName === "agent-taskforce")).toBe(true)

      // Stage 1 used lightweight model; Stage 2 used high-capability model with prompting-lab & Korean user language.
      expect(calls[0]?.model).toContain("haiku")
      expect(calls[1]?.model).toContain("opus")
      expect(calls[1]?.message).toContain("Prompting Lab Sentinel Rule")
      expect(calls[1]?.message).toContain("USER_LANGUAGE: ko")
      expect(calls[1]?.message).toContain("## Current SKILL.md (my-deploy)")

      // Live skill files on disk MUST remain completely untouched!
      expect(readFileSync(join(agentsSkillsDir, "my-deploy", "SKILL.md"), "utf8")).toBe(userSkillOriginal)
      expect(readFileSync(join(bundledDir, "agent-taskforce", "SKILL.md"), "utf8")).toBe(bundledOriginal)

      const staged = readProposals(memoryRoot)
      expect(staged).toHaveLength(2)
      const myDeployProp = staged.find((p) => p.skillName === "my-deploy")!
      expect(myDeployProp.state).toBe("drafted")
      expect(myDeployProp.target.baseRevision).toBe(hashContent(userSkillOriginal))
      expect(myDeployProp.brief.locale).toBe("ko")
      expect(myDeployProp.origin.projectId).toBe("project-1")
      expect(myDeployProp.origin.runIds).toEqual(["run-1"])
      expect(myDeployProp.details.evidenceRefs).toEqual(["sess-korean-pass"])
      expect(staged.find(p => p.kind === "structural")?.target.relevantHashes).toEqual({ "deploy.sh": hashContent(readFileSync(source, "utf8")) })
      expect(existsSync(join(memoryRoot, "skill-proposals", `${myDeployProp.id}.json`))).toBe(true)

      // Re-running after rejection suppresses the same fingerprint.
      await recordRejectedFingerprint(memoryRoot, {
        fingerprint: proposalFingerprint({
          kind: myDeployProp.kind,
          skillName: myDeployProp.skillName,
          title: myDeployProp.brief.action,
          behaviorChange: myDeployProp.details.change,
        }),
        skillName: myDeployProp.skillName,
        rejectedAt: new Date().toISOString(),
        proposalId: myDeployProp.id,
      })
      const gateAfterReject = evaluateSkillProposalGate({
        proposal: { ...myDeployProp, action: myDeployProp.operation, targetScope: "user",
          title: myDeployProp.brief.action, summary: myDeployProp.brief.problem,
          behaviorChange: myDeployProp.details.change, preservedGuarantees: myDeployProp.details.guarantees,
          draftContent: myDeployProp.details.draft },
        existingContent: userSkillOriginal,
        isAuthor: false,
        bundledNames: new Set(["agent-taskforce"]),
        existingPending: [],
        rejectedFingerprints: [{
          fingerprint: myDeployProp.fingerprint,
          skillName: myDeployProp.skillName,
          rejectedAt: new Date().toISOString(),
          proposalId: myDeployProp.id,
        }],
      })
      expect(gateAfterReject.ok).toBe(false)
      expect(gateAfterReject.reasons.some((r) => r.includes("previously rejected"))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("does not inject Haiku ahead of user-configured models and resolves isolated AGY accounts", async () => {
    const root = makeTempDir("rubato-skill-agy-")
    try {
      expect(isAgyDreamModel("agy/main/gemini-4-neon")).toBe(true)
      expect(isAgyDreamModel("openai-codex/gpt-6.2-astra")).toBe(false)
      expect(parseAgyDreamModel("agy/sub/gemini-4-neon")).toEqual({ account: "sub", modelSlug: "gemini-4-neon" })
      expect(parseAgyDreamModel("agy/gemini-4-carbon")).toEqual({ modelSlug: "gemini-4-carbon" })

      // Verify isolated AGY account resolution picks the matching account label and token-isolation env.
      const t3State = join(root, "userdata")
      mkdirSync(t3State, { recursive: true })
      writeFileSync(join(t3State, "settings.json"), JSON.stringify({
        providerInstances: {
          "agy-main": {
            enabled: true,
            driver: "antigravity",
            displayName: "Antigravity [main]",
            config: { binaryPath: "/usr/local/bin/agy", authMethod: "oauth-personal" },
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
          },
          "agy-sub": {
            enabled: true,
            driver: "antigravity",
            displayName: "Antigravity [sub]",
            config: { binaryPath: "/usr/local/bin/agy", authMethod: "oauth-personal" },
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
          },
        },
      }), "utf8")

      const resolvedSub = resolveAgyDreamTarget("agy/sub/gemini-4-neon", { HOME: root, RUBATO_T3_STATE_DIR: t3State })
      expect(resolvedSub.modelSlug).toBe("gemini-4-neon")
      expect(resolvedSub.profileArgs).toContain("--gemini-dir")
      expect(resolvedSub.env.AGY_ACP_FORCE_FILE_STORAGE).toBe("1")
      expect(resolvedSub.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1")

      // When triageLadder is omitted, Stage 1 uses the user's draftLadder directly without prepending Haiku.
      const memoryRoot = join(root, "memory")
      const sessionsDir = join(root, "sessions")
      const teamsDir = join(root, "teams")
      const passSession = join(sessionsDir, "s.jsonl")
      writeJsonlSession(passSession, {
        id: "sess-no-haiku",
        cwd: "/work/app",
        turns: [{ user: "검증 완료해줘", assistant: "verifier verdict: PASS" }],
      })
      writeTeamVerifierRun(teamsDir, { teamRunId: "team-nh", leadSessionId: "sess-no-haiku", verdict: "PASS" })

      const seenModels: string[] = []
      const fakeSpawn: SpawnJob = async ({ args }) => {
        const idx = args.indexOf("--model")
        seenModels.push(idx >= 0 ? args[idx + 1]! : "")
        return { code: 0, stdout: JSON.stringify({ candidates: [] }) }
      }

      await runSkillProposalPass({
        store: "app",
        memoryRoot,
        sessionPaths: [passSession],
        sinceMs: () => 0,
        launch: FAKE_LAUNCH,
        draftLadder: [{ model: "openai-codex/gpt-6.2-sol", thinking: "low" }],
        runDir: join(root, "run-nh"),
        home: root,
        agentsSkillsDir: join(root, "skills"),
        teamsRuntimeDir: teamsDir,
        allowBundledProposals: false,
        spawnJob: fakeSpawn,
      })
      expect(seenModels).toEqual(["openai-codex/gpt-6.2-sol"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
