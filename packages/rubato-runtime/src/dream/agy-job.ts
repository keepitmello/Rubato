import {
  isAgyModelId,
  parseAgyModelId,
  resolveAgyTarget,
  runAgyAcpTurn,
  type ResolvedAgyTarget,
} from "@rubato/model-core"

export type ResolvedAgyDreamTarget = ResolvedAgyTarget
export const isAgyDreamModel = isAgyModelId
export const parseAgyDreamModel = parseAgyModelId
export const resolveAgyDreamTarget = resolveAgyTarget

/** Runs a single tool-free dream turn over `agy acp` stdio JSON-RPC. */
export async function runAgyDreamJob(input: {
  readonly model: string
  readonly thinking?: string
  readonly systemPrompt: string
  readonly message: string
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly logPath: string
  readonly timeoutMs: number
}): Promise<{ readonly code: number | null; readonly stdout: string }> {
  const result = await runAgyAcpTurn({ ...input, tools: false, clientName: "rubato-dream" })
  return { code: result.code, stdout: result.stdout }
}
