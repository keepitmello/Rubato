// Non-invasive section visibility & nesting scope for composing upstream T3
// settings panels into Rubato's reorganized tabs without splitting upstream code.
import { createContext, useContext, useMemo, type ReactNode } from "react";

export interface RubatoSectionFilter {
  readonly only?: ReadonlySet<string>;
  readonly exclude?: ReadonlySet<string>;
  /** Rows (by id) another tab shows instead, inside sections this one keeps. */
  readonly excludeRows?: ReadonlySet<string>;
}

const RubatoSectionFilterContext = createContext<RubatoSectionFilter | null>(null);
const RubatoNestedSettingsContext = createContext<boolean>(false);

export function useRubatoSectionFilter(): RubatoSectionFilter | null {
  return useContext(RubatoSectionFilterContext);
}

export function useRubatoNestedSettingsPage(): boolean {
  return useContext(RubatoNestedSettingsContext);
}

/**
 * Decides whether a SettingsSection should render inside the active filter scope.
 * Sections without an `id` pass unless `only` is active (explicit allow-list).
 */
export function matchesRubatoSectionFilter(
  id: string | undefined,
  filter: RubatoSectionFilter | null,
): boolean {
  if (!filter) return true;
  if (filter.only) {
    return id !== undefined && filter.only.has(id);
  }
  if (filter.exclude && id !== undefined && filter.exclude.has(id)) {
    return false;
  }
  return true;
}

/** Whether a SettingsRow renders inside the active filter scope. */
export function matchesRubatoRowFilter(id: string | undefined, filter: RubatoSectionFilter | null): boolean {
  return !(id !== undefined && filter?.excludeRows?.has(id));
}

/**
 * Wraps an upstream T3 settings panel inside a Rubato composite page:
 * - suppresses the inner SettingsPageContainer chrome (nested = true)
 * - optionally filters which SettingsSection cards render by section `id`.
 */
export function RubatoSectionScope({
  only,
  exclude,
  excludeRows,
  children,
}: {
  readonly only?: ReadonlyArray<string>;
  readonly exclude?: ReadonlyArray<string>;
  readonly excludeRows?: ReadonlyArray<string>;
  readonly children: ReactNode;
}) {
  const onlyKey = only?.join("\0") ?? "";
  const excludeKey = exclude?.join("\0") ?? "";
  const excludeRowsKey = excludeRows?.join("\0") ?? "";
  const filter = useMemo<RubatoSectionFilter | null>(() => {
    if (!only && !exclude && !excludeRows) return null;
    return {
      ...(only ? { only: new Set(only) } : {}),
      ...(exclude ? { exclude: new Set(exclude) } : {}),
      ...(excludeRows ? { excludeRows: new Set(excludeRows) } : {}),
    };
  }, [onlyKey, excludeKey, excludeRowsKey]);

  return (
    <RubatoNestedSettingsContext value={true}>
      <RubatoSectionFilterContext value={filter}>{children}</RubatoSectionFilterContext>
    </RubatoNestedSettingsContext>
  );
}
