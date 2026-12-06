// Rubato: thread settings list each Antigravity login once, as the desktop's picker does. One T3
// Antigravity instance pairs one agy agent with one Google login, so the main login with Rubato and
// 헬레나 is two instances, and the sub login two more. A login is one section named for the login,
// its agents a choice above its models; only the chosen agent's models show. Search and the
// favorites filter list every agent's models instead, each under "login · agent". When the user
// dragged accounts into a custom order on desktop (`rubatoPickerOrder`), phone follows that order;
// otherwise Rubato's own models lead, with the Antigravity logins under them.
import type { ServerSettings } from "@t3tools/contracts";
import {
  agyPickerAccounts,
  isLocalAgyInstanceConfig,
  type AgyPickerAgent,
} from "@t3tools/shared/rubatoAgyAccounts";
import { orderPickerItems } from "@t3tools/shared/rubatoAccountPrefs";

import type { ProviderGroup } from "../../lib/modelOptions";

const RUBATO_DRIVER = "rubato-pi";

function hasUnifiedPiAgyModels(groups: ReadonlyArray<ProviderGroup>): boolean {
  return groups.some(
    (group) =>
      group.models[0]?.providerDriver === RUBATO_DRIVER &&
      group.models.some((model) => {
        const slug = model.selection?.model ?? "";
        return slug.startsWith("agy/") || model.key.includes(":agy/");
      }),
  );
}

type PickerInstances = Parameters<typeof agyPickerAccounts>[0];

function isLocalAgyInstance(
  instances: ServerSettings["providerInstances"] | undefined,
  instanceId: string,
): boolean {
  return isLocalAgyInstanceConfig((instances as PickerInstances | undefined)?.[instanceId]);
}

export interface AgyLoginChoice {
  /** The login's agents that have models here, the lead first. */
  readonly agents: ReadonlyArray<AgyPickerAgent>;
  /** The agent whose models the section shows. */
  readonly chosen: string;
}

export function agyLoginGroups(input: {
  readonly groups: ReadonlyArray<ProviderGroup>;
  readonly instances: ServerSettings["providerInstances"] | undefined;
  readonly accountNames?: Readonly<Record<string, string>> | undefined;
  readonly pickerOrder?: ReadonlyArray<string> | undefined;
  /** The agent picked on each login in this sheet, by the login's railId. */
  readonly picked: ReadonlyMap<string, string>;
  /** The instance of the model the sheet shows as selected: its login opens on that agent. */
  readonly displayedInstanceId: string | undefined;
  readonly narrowed: boolean;
}): {
  readonly groups: ReadonlyArray<ProviderGroup>;
  /** Each merged login's agent choice, by the section's providerKey (the login's railId). */
  readonly choices: ReadonlyMap<string, AgyLoginChoice>;
} {
  // Unconditionally omit duplicate local-AGY Antigravity sections whenever Rubato already exposes
  // unified `agy/*` models (across draft, Pi, and legacy Antigravity threads). Non-local
  // Antigravity instances (without RUBATO_LOCAL_AGY_AGENT) remain untouched.
  const activeGroups = hasUnifiedPiAgyModels(input.groups)
    ? input.groups.filter((group) => !isLocalAgyInstance(input.instances, group.providerKey))
    : input.groups;
  const byInstance = new Map(activeGroups.map((group) => [group.providerKey, group]));
  const allAccounts = agyPickerAccounts(
    input.instances as Parameters<typeof agyPickerAccounts>[0],
    activeGroups.map((group) => group.providerKey),
    input.accountNames,
  );
  const accountOf = new Map(
    allAccounts.flatMap((account) => account.agents.map((agent) => [agent.instanceId, account] as const)),
  );
  const choices = new Map<string, AgyLoginChoice>();
  const arrange = (groups: ReadonlyArray<ProviderGroup>) => {
    const base = [
      ...groups.filter((group) => group.models[0]?.providerDriver === RUBATO_DRIVER),
      ...groups.filter((group) => group.models[0]?.providerDriver !== RUBATO_DRIVER),
    ];
    return input.pickerOrder && input.pickerOrder.length > 0
      ? orderPickerItems(base, input.pickerOrder, (group) => group.providerKey)
      : base;
  };
  if (input.narrowed) {
    const groups = activeGroups.map((group) => {
      const account = accountOf.get(group.providerKey);
      const agent = account?.agents.find((candidate) => candidate.instanceId === group.providerKey);
      if (!account) return group;
      return account.agents.length > 1 && agent
        ? { ...group, providerLabel: `${account.label} · ${agent.label}` }
        : { ...group, providerLabel: account.label };
    });
    return { groups: arrange(groups), choices };
  }
  const seen = new Set<string>();
  const groups = activeGroups.flatMap((group): ReadonlyArray<ProviderGroup> => {
    const account = accountOf.get(group.providerKey);
    if (!account) return [group];
    if (seen.has(account.railId)) return [];
    seen.add(account.railId);
    const agents = account.agents.filter((agent) => byInstance.has(agent.instanceId));
    if (agents.length <= 1) {
      return [{ ...group, providerKey: account.railId, providerLabel: account.label }];
    }
    const has = (instanceId: string | undefined) => agents.some((agent) => agent.instanceId === instanceId);
    const picked = input.picked.get(account.railId);
    const chosen = has(picked)
      ? picked!
      : has(input.displayedInstanceId)
        ? input.displayedInstanceId!
        : agents[0]!.instanceId;
    choices.set(account.railId, { agents, chosen });
    return [{ ...byInstance.get(chosen)!, providerKey: account.railId, providerLabel: account.label }];
  });
  return { groups: arrange(groups), choices };
}
