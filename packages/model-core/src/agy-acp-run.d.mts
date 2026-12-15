import type { ChildProcess, SpawnOptions } from "node:child_process";

export interface ResolvedAgyTarget {
  readonly binaryPath: string;
  readonly modelSlug: string;
  readonly profileArgs: readonly string[];
  readonly env: Record<string, string>;
  readonly isolated: boolean;
}

export interface RunAgyAcpTurnInput {
  readonly model: string;
  readonly thinking?: string;
  readonly systemPrompt?: string;
  readonly message: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
  readonly addDirs?: readonly string[];
  readonly tools?: boolean | "read-only";
  readonly logPath?: string;
  readonly timeoutMs?: number;
  readonly clientName?: string;
  readonly signal?: AbortSignal;
  readonly onSpawn?: (child: ChildProcess) => void;
  readonly spawnProcess?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  readonly stopGraceMs?: number;
  readonly stopDeadlineMs?: number;
}

export interface RunAgyAcpTurnResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: string | null;
}

export function isAgyModelId(model: string | undefined): model is string;
export function parseAgyModelId(model: string): { readonly account?: string; readonly modelSlug: string };
export function resolveAgyTarget(
  model: string,
  env?: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform,
): ResolvedAgyTarget;
export function runAgyAcpTurn(input: RunAgyAcpTurnInput): Promise<RunAgyAcpTurnResult>;
