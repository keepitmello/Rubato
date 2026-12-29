export type AgyInstance = {
  readonly driver?: string
  readonly displayName?: string
  readonly enabled?: boolean
  readonly environment?: ReadonlyArray<{ readonly name?: string; readonly value?: unknown }>
  readonly config?: { readonly authMethod?: string; readonly binaryPath?: string }
}
export type AgySettings = {
  readonly providerInstances?: Readonly<Record<string, AgyInstance>>
  readonly rubatoAccountNames?: Readonly<Record<string, string>>
}
export class AgyAccountConfigurationError extends Error {
  constructor(code: "no-eligible-account" | "invalid-settings" | "authentication-required")
  static publicMessage(error: unknown): string | undefined
}
export function parseAgySettings(raw: string): AgySettings
export function resolveManagedAgyBinary(options?: {
  readonly t3Home?: string
  readonly platform?: NodeJS.Platform
  readonly arch?: string
}): string | null
export function resolveAgyBinaryPath(
  instance: AgyInstance | undefined,
  options?: {
    readonly env?: NodeJS.ProcessEnv
    readonly stateDir?: string
    readonly t3Home?: string
    readonly platform?: NodeJS.Platform
    readonly arch?: string
  },
): string | null
export function eligibleAgyInstances(instances: AgySettings["providerInstances"]): Array<[string, AgyInstance]>
export function isIsolatedAgyInstance(instance: AgyInstance): boolean
export function agyBracketTag(instance: AgyInstance): string
export function agyAccountRawLabel(id: string, instance: AgyInstance, names?: AgySettings["rubatoAccountNames"]): string
export function isPrimaryAgySlotId(instanceId: string | undefined): boolean
export function primaryAgyInstance(settings: AgySettings): [string, AgyInstance] | undefined
export function agyInstanceProfile(id: string, instance: AgyInstance, stateDir: string, home: string): string
export function primaryAgyProfileArgs(settings: AgySettings, stateDir: string, home: string): readonly string[]

export function findLocalAgySync(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string | undefined
