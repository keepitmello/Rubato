export interface ShareRoute {
  readonly mode: "client" | "host"
  readonly project?: string
  readonly projects: readonly { readonly cwd: string; readonly store: string }[]
}

export function shareRoute(memoryRoot: string, cwd: string): ShareRoute | undefined
export function requestSharedMemory(memoryRoot: string, cwd: string, operation: object): Promise<any>
export function canonicalFolder(cwd: string): string
export function mailbox(root: string, grant: string): string
export function writePrivate(file: string, value: unknown): void
interface Capability { readonly id: string; readonly key: string }
interface Packet { readonly grant: string; readonly id: string; readonly box: string }
type Direction = "request" | "response"
export function seal(grant: Capability, id: string, direction: Direction, value: unknown): Packet
export function unseal(grant: Capability, packet: Packet, direction: Direction): unknown
