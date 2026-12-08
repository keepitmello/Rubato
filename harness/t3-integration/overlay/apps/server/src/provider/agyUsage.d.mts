export interface AgyUsageWindow {
  id: string;
  label: string;
  kind: "session" | "weekly" | "other";
  usedPercent: number;
  resetsAt?: string;
  windowDurationMins?: number;
}
export interface AgyUsage {
  checkedAt: string;
  windows: AgyUsageWindow[];
  unavailable?: { reason: "unsupported" | "probeFailed"; message: string };
}
export interface AgyRunResult {
  code: number;
  stdout: string;
  stderr: string;
  error?: unknown;
}
export const AGY_USAGE_MAX_AGE_MS: number;
export const AGY_USAGE_FAILURE_MAX_AGE_MS: number;
export function agyUsagePaths(input?: { profileDirectory?: string; home?: string }): {
  home: string | undefined;
  token?: string;
  usageToken?: string;
  cache: string;
};
export function agyUsageAccountKey(profileDirectory?: string): string;
export function agyUsageWindows(stdout: string): AgyUsageWindow[];
export function readAgyUsage(input?: {
  executable?: string;
  profileDirectory?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  home?: string;
  run?: (executable: string, args: string[], env: NodeJS.ProcessEnv) => Promise<AgyRunResult>;
}): Promise<AgyUsage>;
export function forgetAgyUsage(input?: { profileDirectory?: string; home?: string }): Promise<void>;
