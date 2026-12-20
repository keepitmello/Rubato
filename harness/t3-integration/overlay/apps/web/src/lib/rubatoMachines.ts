import { parseWslUncPath } from "../wslPaths";

// Presentation only. Project, thread and permission keys always use the original environmentId.
type MachineEnvironment = {
  readonly environmentId: string;
  readonly label: string;
  readonly connection?: { readonly phase: string };
  readonly entry?: { readonly target: { readonly _tag: string; readonly connectionId?: string } };
  readonly serverConfig?: {
    readonly environment?: {
      readonly desktopHostScope?: string;
      readonly wslDistro?: string;
      readonly platform?: { readonly os: string };
      readonly capabilities?: { readonly windowsDrivePaths?: boolean };
    };
  } | null;
};

const descriptor = (env: MachineEnvironment) => env.serverConfig?.environment;
const os = (env: MachineEnvironment) => descriptor(env)?.platform?.os;
const online = (env: MachineEnvironment) => env.connection?.phase === "connected";
const primary = (env: MachineEnvironment) => env.entry?.target?._tag === "PrimaryConnectionTarget";
function localWsl(env: MachineEnvironment) {
  const target = env.entry?.target;
  return target?._tag === "BearerConnectionTarget" && target.connectionId?.startsWith("local:wsl:")
    ? target.connectionId.slice("local:wsl:".length) : undefined;
}
function wsl(env: MachineEnvironment) {
  return !!localWsl(env) || (os(env) === "linux" &&
    !!(descriptor(env)?.wslDistro || descriptor(env)?.capabilities?.windowsDrivePaths));
}

// A managed secondary belongs to the desktop's primary. Across the network only the
// shared per-install desktop host scope is evidence; never infer kinship from names or IPs.
function host<T extends MachineEnvironment>(env: T, all: readonly T[]): T {
  if (!wsl(env)) return env;
  const scope = descriptor(env)?.desktopHostScope;
  const candidates = all.filter((other) => {
    const otherScope = descriptor(other)?.desktopHostScope;
    if (localWsl(env)) return primary(other) && (!os(other) || os(other) === "windows") &&
      (!scope || !otherScope || scope === otherScope);
    return os(other) === "windows" && !!scope && scope === otherScope;
  });
  return candidates.length === 1 ? candidates[0]! : env;
}

export function machineId(env: MachineEnvironment, all: readonly MachineEnvironment[]): string {
  return host(env, all).environmentId;
}

export function machineLabel(env: MachineEnvironment, all: readonly MachineEnvironment[]): string {
  const owner = host(env, all);
  const duplicate = all.some((other) => other.label === owner.label &&
    machineId(other, all) !== owner.environmentId && host(other, all) === other);
  return duplicate ? `${owner.label} · ${owner.environmentId.slice(-6)}` : owner.label;
}

// The selected checkout wins even when offline. Otherwise prefer the reachable Windows
// endpoint for a mixed desktop; retain the actual ID and permissions of the chosen endpoint.
export function visibleMachines<T extends MachineEnvironment>(
  candidates: readonly T[], all: readonly T[] = candidates, selected?: string | null,
): T[] {
  const result = new Map<string, T>();
  const rank = (env: T) => (selected === env.environmentId ? 4 : 0) + (online(env) ? 2 : 0) + (wsl(env) ? 0 : 1);
  for (const env of candidates) {
    const id = machineId(env, all);
    const previous = result.get(id);
    if (!previous || rank(env) > rank(previous)) result.set(id, env);
  }
  return [...result.values()];
}

export function routeMachine<T extends MachineEnvironment>(
  env: T, all: readonly T[], path?: string,
): T | undefined {
  const source = all.find((candidate) => candidate.environmentId === env.environmentId);
  if (!source) return undefined;
  const id = machineId(source, all);
  const members = all.filter((other) => machineId(other, all) === id);
  const raw = path?.trimStart() ?? "";
  const unc = parseWslUncPath(raw);
  const windows = /^[a-z]:(?:[\\/]|$)|^[\\/]{2}/i.test(raw);
  if (unc) {
    const matches = members.filter((candidate) => {
      const distro = descriptor(candidate)?.wslDistro ?? localWsl(candidate);
      return wsl(candidate) && distro && distro !== "default" &&
        distro.toLowerCase() === unc.distro.toLowerCase();
    });
    return matches.length === 1 && online(matches[0]!) ? matches[0] : undefined;
  }
  if (/^[\\/]{2}wsl(?:\$|\.localhost)(?:[\\/]|$)/i.test(raw)) return undefined;
  if (windows) {
    const win = members.find((candidate) => os(candidate) === "windows" ||
      (primary(candidate) && !os(candidate) && members.some(localWsl)));
    if (win) return online(win) ? win : undefined;
    // Standalone WSL can resolve drive paths itself, but not arbitrary network shares.
    if (os(source) && !(wsl(source) && /^[a-z]:/i.test(raw) && descriptor(source)?.capabilities?.windowsDrivePaths)) return undefined;
  } else if (raw.startsWith("/") && (os(source) === "windows" || (!wsl(source) && members.some(localWsl)))) {
    const linux = members.filter(wsl);
    return linux.length === 1 && online(linux[0]!) ? linux[0] : undefined;
  }
  return online(source) ? source : undefined;
}

// Only use this projection for choices. The complete catalog is still needed to resolve
// concrete project references, settings writes, credentials, and existing links.
export function machineOptions<T extends MachineEnvironment>(
  candidates: readonly T[], all: readonly T[] = candidates, selected?: string | null,
): T[] {
  return visibleMachines(candidates, all, selected).map((env) => {
    const label = machineLabel(env, all);
    return label === env.label ? env : { ...env, label };
  });
}
