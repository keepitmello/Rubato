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
  constructor(code: "no-eligible-account" | "invalid-settings")
  static publicMessage(error: unknown): string | undefined
}
export function parseAgySettings(raw: string): AgySettings
export function eligibleAgyInstances(instances: AgySettings["providerInstances"]): Array<[string, AgyInstance]>
export function isIsolatedAgyInstance(instance: AgyInstance): boolean
export function agyBracketTag(instance: AgyInstance): string
export function agyAccountRawLabel(id: string, instance: AgyInstance, names?: AgySettings["rubatoAccountNames"]): string
export function isPrimaryAgySlotId(instanceId: string | undefined): boolean
export function primaryAgyInstance(settings: AgySettings): [string, AgyInstance] | undefined
export function agyInstanceProfile(id: string, instance: AgyInstance, stateDir: string, home: string): string
export function primaryAgyProfileArgs(settings: AgySettings, stateDir: string, home: string): readonly string[]
