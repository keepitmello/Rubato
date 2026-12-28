/**
 * Rubato: shared account preferences kept in ServerSettings so desktop and phone stay in sync.
 *
 * - `rubatoUsageWeights`: manual capacity multipliers (default 1x) per account for pooled usage bars.
 * - `rubatoPickerOrder`: user-arranged order of provider/account entries in model pickers.
 * - `rubatoAccountNames`: user-authored display names for Antigravity and Rubato auth accounts.
 */
import {
  elapsedShare,
  type LimitAccount,
  type LimitPace,
  type LimitPool,
  type LimitPoolWindow,
} from "./usageLimits.ts";
import { AGY_CLI_ACCOUNT_KEY, agyLoginOwner, isIsolatedAgy, type AgyInstanceInput } from "./rubatoAgyAccounts.ts";

export const USAGE_WEIGHT_PRESETS = [1, 5, 10, 20] as const;
export const RUBATO_ACCOUNT_NAME_MAX = 48;

const MIN_WEIGHT = 0.1;
const MAX_WEIGHT = 1000;

/** Normalize a manual multiplier; non-positive or non-finite values are rejected. */
export function normalizeUsageWeight(value: unknown): number | null {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < MIN_WEIGHT || numeric > MAX_WEIGHT) return null;
  return Math.round(numeric * 100) / 100;
}

/** Format a weight for compact badges and controls (`1x`, `5x`, `20x`, `2.5x`). */
export function formatUsageWeight(weight: number): string {
  const normalized = normalizeUsageWeight(weight) ?? 1;
  return `${Number.isInteger(normalized) ? normalized : normalized.toString()}x`;
}

/** Stable key for storing an account's manual multiplier across desktop and phone. */
export function usageWeightKey(account: Pick<LimitAccount, "driver" | "email" | "key">): string {
  const email = account.email?.trim().toLowerCase();
  return email ? `${account.driver}:${email}` : account.key;
}

/** Resolve an account's manual multiplier (defaults to 1 when unset or invalid). */
export function resolveUsageWeight(
  account: Pick<LimitAccount, "driver" | "email" | "key">,
  weights: Readonly<Record<string, number>> | undefined,
): number {
  if (!weights) return 1;
  const raw = weights[usageWeightKey(account)] ?? weights[account.key];
  return normalizeUsageWeight(raw) ?? 1;
}

function paceOfShares(usedPercent: number, elapsed: number): LimitPace {
  const gap = usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

function applyWindowWeights(
  window: LimitPoolWindow,
  weights: Readonly<Record<string, number>> | undefined,
  now: number,
): LimitPoolWindow {
  if (window.members.length === 0) return window;
  const memberWeights = window.members.map((member) => resolveUsageWeight(member.account, weights));
  const totalWeight = memberWeights.reduce((sum, weight) => sum + weight, 0);
  if (totalWeight <= 0) return window;

  const weightByMember = new Map(window.members.map((member, index) => [member, memberWeights[index]!]));
  const usedPercent =
    window.members.reduce((sum, member) => sum + member.window.usedPercent * weightByMember.get(member)!, 0) /
    totalWeight;

  const timed = window.members.flatMap((member) => {
    const share = elapsedShare(member.window, now);
    return share === null
      ? []
      : [{ used: member.window.usedPercent, elapsed: share, weight: weightByMember.get(member)! }];
  });
  const timedWeight = timed.reduce((sum, item) => sum + item.weight, 0);
  const timedUsed =
    timedWeight > 0 ? timed.reduce((sum, item) => sum + item.used * item.weight, 0) / timedWeight : 0;
  const meanElapsed =
    timedWeight > 0 ? timed.reduce((sum, item) => sum + item.elapsed * item.weight, 0) / timedWeight : null;

  const resets = window.resets.map((reset) => ({
    ...reset,
    restoresPercent: Math.round(
      (reset.member.refillPercent * (weightByMember.get(reset.member) ?? 1)) / totalWeight,
    ),
  }));

  return {
    ...window,
    usedPercent: Math.round(usedPercent),
    remainingPercent: Math.round(100 - usedPercent),
    pace: meanElapsed === null ? null : paceOfShares(timedUsed, meanElapsed),
    resets,
  };
}

/**
 * Recompute pooled remaining %, pace, and reset restore % strictly from manual weights (default 1x).
 * Account order inside each pool is preserved as given (soonest-reset order).
 */
export function applyUsageWeights(
  pools: readonly LimitPool[],
  weights: Readonly<Record<string, number>> | undefined,
  now: number,
): readonly LimitPool[] {
  return pools.map((pool) => ({
    ...pool,
    windows: pool.windows.map((window) => applyWindowWeights(window, weights, now)),
  }));
}

/**
 * CSS Grid template for desktop pooled bar columns (Choice A: proportional with minimum width).
 * Equal weights stay `repeat(N, minmax(0, 1fr))`; unequal weights guarantee each segment at least
 * `min(7.5rem, floor(100/N)%)` so 1x labels stay legible beside a 20x account without overflowing.
 */
export function poolColumnGridTemplate(
  columns: ReadonlyArray<{ readonly account: Pick<LimitAccount, "driver" | "email" | "key"> }>,
  weights: Readonly<Record<string, number>> | undefined,
): string {
  const count = columns.length;
  if (count <= 1) return `repeat(${Math.max(count, 1)}, minmax(0, 1fr))`;
  const resolved = columns.map((column) => resolveUsageWeight(column.account, weights));
  const allEqual = resolved.every((weight) => weight === resolved[0]);
  if (allEqual) return `repeat(${count}, minmax(0, 1fr))`;
  const maxPercentFloor = Math.floor(100 / count);
  return resolved.map((weight) => `minmax(min(7.5rem, ${maxPercentFloor}%), ${weight}fr)`).join(" ");
}

/**
 * Proportional flex shares for mobile pooled bar columns (Choice A: proportional with minimum share).
 * Uses water-filling clamping so every column gets at least `min(minShare, 1/N)` of the row while
 * larger weights take the remaining space proportionally.
 */
export function poolColumnFlexWeights(
  columns: ReadonlyArray<{ readonly account: Pick<LimitAccount, "driver" | "email" | "key"> }>,
  weights: Readonly<Record<string, number>> | undefined,
  minShare = 0.14,
): readonly number[] {
  const count = columns.length;
  if (count === 0) return [];
  if (count === 1) return [1];
  const resolved = columns.map((column) => resolveUsageWeight(column.account, weights));
  if (resolved.every((weight) => weight === resolved[0])) {
    return resolved.map(() => 1 / count);
  }
  const floor = Math.min(minShare, 1 / count);
  const clamped = new Array<boolean>(count).fill(false);
  const shares = new Array<number>(count).fill(0);

  // Iteratively pin any column whose proportional share falls below the floor.
  let remainingShare = 1;
  let changed = true;
  while (changed) {
    changed = false;
    const freeWeight = resolved.reduce((sum, weight, index) => (clamped[index] ? sum : sum + weight), 0);
    if (freeWeight <= 0) break;
    for (let index = 0; index < count; index += 1) {
      if (clamped[index]) continue;
      const share = (resolved[index]! / freeWeight) * remainingShare;
      if (share < floor) {
        clamped[index] = true;
        shares[index] = floor;
        remainingShare -= floor;
        changed = true;
      }
    }
  }

  const freeWeight = resolved.reduce((sum, weight, index) => (clamped[index] ? sum : sum + weight), 0);
  for (let index = 0; index < count; index += 1) {
    if (!clamped[index]) {
      shares[index] = freeWeight > 0 ? (resolved[index]! / freeWeight) * remainingShare : floor;
    }
  }
  return shares;
}

/** Yoga distributes the space left after gaps. Both mobile rows use these same flex shares. */
export function mobilePoolLayout(shares: readonly number[], barWidth: number, wide: boolean) {
  const gap = 4;
  const available = Math.max(0, barWidth - gap * Math.max(0, shares.length - 1));
  const columns = shares.map((flex) => {
    const width = available * flex;
    return {
      flex,
      width,
      inlineLabels: wide && width >= 96,
      inlineReset: wide && width >= 150,
      inlineName: wide && width >= 220,
    };
  });
  return { gap, columns };
}

/** Order picker items by saved id list; unseen ids keep their original relative order at the end. */
export function orderPickerItems<T>(
  items: ReadonlyArray<T>,
  order: ReadonlyArray<string> | undefined,
  idOf: (item: T) => string,
): T[] {
  if (!order || order.length === 0) return [...items];
  const rank = new Map(order.map((id, index) => [id, index]));
  return items
    .map((item, index) => ({ item, index, rank: rank.get(idOf(item)) ?? order.length }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ item }) => item);
}

/** Move `fromId` to `toId`'s position within `currentIds`. */
export function reorderPickerIds(
  currentIds: ReadonlyArray<string>,
  fromId: string,
  toId: string,
): string[] {
  if (fromId === toId) return [...currentIds];
  const fromIndex = currentIds.indexOf(fromId);
  const toIndex = currentIds.indexOf(toId);
  if (fromIndex < 0 || toIndex < 0) return [...currentIds];
  const next = [...currentIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

/** Normalize an account display name; blank clears the custom name back to default. */
export function normalizeAccountName(raw: string): string | null {
  const trimmed = raw.trim().slice(0, RUBATO_ACCOUNT_NAME_MAX).trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Stable key for a Rubato auth account's custom display name. */
export function rubatoAuthAccountNameKey(providerId: string, accountName: string): string {
  return `${providerId}:${accountName}`;
}

export interface AccountNameSettingsSlice {
  readonly providerInstances?: Readonly<Record<string, (AgyInstanceInput & { readonly driver?: unknown }) | undefined>>;
  readonly rubatoAccountNames?: Readonly<Record<string, string>>;
}

/** Resolve the ServerSettings `rubatoAccountNames` key for a usage limit account. */
export function resolveAccountNameKey(
  account: Pick<LimitAccount, "driver" | "key" | "redeem">,
  settingsByEnv: ReadonlyMap<string, AccountNameSettingsSlice | null | undefined>,
): string {
  const redeemInput = account.redeem?.input;
  if (account.driver === "antigravity" && redeemInput && "instanceId" in redeemInput) {
    const envId = String(account.redeem!.environmentId);
    const settings = settingsByEnv.get(envId);
    const instanceId = String(redeemInput.instanceId);
    const instance = settings?.providerInstances?.[instanceId];
    return instance && !isIsolatedAgy(instance.environment)
      ? AGY_CLI_ACCOUNT_KEY
      : agyLoginOwner(instanceId, instance?.environment);
  }
  return account.key;
}

/**
 * Apply user-edited account names from server settings onto collected usage limit accounts, so
 * renaming an Antigravity CLI login, isolated login, or Rubato account updates usage bars immediately
 * on desktop and phone.
 */
export function applyAccountNamesToLimits(
  accounts: readonly LimitAccount[],
  settingsByEnv: ReadonlyMap<string, AccountNameSettingsSlice | null | undefined>,
): readonly LimitAccount[] {
  const mergedNames: Record<string, string> = {};
  for (const settings of settingsByEnv.values()) {
    const names = settings?.rubatoAccountNames;
    if (!names) continue;
    for (const [key, value] of Object.entries(names)) {
      const trimmed = value.trim();
      if (trimmed) mergedNames[key] = trimmed;
    }
  }
  return accounts.map((account) => {
    const key = resolveAccountNameKey(account, settingsByEnv);
    const custom = mergedNames[key] ?? mergedNames[account.key];
    return custom ? { ...account, displayName: custom } : account;
  });
}
