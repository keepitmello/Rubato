// Non-invasive section visibility & nesting scope for composing upstream T3 mobile
// settings route screens into Rubato's reorganized screens without duplicating upstream UI.
import type { ServerSettingsPatch } from "@t3tools/contracts";
import { Children, createContext, isValidElement, use, useMemo, type ReactNode } from "react";

export interface RubatoSharedServerSettingsWriter {
  readonly pending: boolean;
  readonly write: (patch: ServerSettingsPatch) => void;
}

export interface RubatoMobileSectionFilter {
  readonly onlyTitles?: ReadonlySet<string>;
  readonly excludeTitles?: ReadonlySet<string>;
  readonly excludeRowTargets?: ReadonlySet<string>;
}

interface RubatoMobileSettingsScopeValue {
  readonly nested: boolean;
  readonly filter: RubatoMobileSectionFilter | null;
  readonly hideProjectOverrides: boolean;
  readonly suppressChromeNotice: boolean;
  readonly serverSettingsWriter: RubatoSharedServerSettingsWriter | null;
}

const DEFAULT_SCOPE: RubatoMobileSettingsScopeValue = {
  nested: false,
  filter: null,
  hideProjectOverrides: false,
  suppressChromeNotice: false,
  serverSettingsWriter: null,
};

const RubatoMobileSettingsScopeContext =
  createContext<RubatoMobileSettingsScopeValue>(DEFAULT_SCOPE);

export function useRubatoNestedSettingsPage(): boolean {
  return use(RubatoMobileSettingsScopeContext).nested;
}

export function useRubatoMobileSectionFilter(): RubatoMobileSectionFilter | null {
  return use(RubatoMobileSettingsScopeContext).filter;
}

export function useRubatoHideProjectOverrides(): boolean {
  return use(RubatoMobileSettingsScopeContext).hideProjectOverrides;
}

export function useRubatoSuppressChromeNotice(): boolean {
  return use(RubatoMobileSettingsScopeContext).suppressChromeNotice;
}

export function useRubatoSharedServerSettingsWriter(): RubatoSharedServerSettingsWriter | null {
  return use(RubatoMobileSettingsScopeContext).serverSettingsWriter;
}

function isExcludedRowElement(
  node: ReactNode,
  excludeRowTargets: ReadonlySet<string>,
): boolean {
  if (!isValidElement(node)) return false;
  const target = (node.props as { readonly target?: unknown } | null)?.target;
  return typeof target === "string" && excludeRowTargets.has(target);
}

/**
 * Decides whether a SettingsSection should render inside the active filter scope.
 * - `onlyTitles`: allow-list of rendered section titles.
 * - `excludeTitles`: block-list of hidden section titles.
 * - `excludeRowTargets`: hides a section when every rendered child is an excluded row
 *   (e.g. untitled single-row wrappers like LanguageSettingsSection).
 */
export function matchesRubatoMobileSectionFilter(
  title: string | undefined,
  children: ReactNode,
  filter: RubatoMobileSectionFilter | null,
): boolean {
  if (!filter) return true;
  if (filter.onlyTitles) {
    return title !== undefined && filter.onlyTitles.has(title);
  }
  if (filter.excludeTitles && title !== undefined && filter.excludeTitles.has(title)) {
    return false;
  }
  if (filter.excludeRowTargets && filter.excludeRowTargets.size > 0) {
    const items = Children.toArray(children);
    if (
      items.length > 0 &&
      items.every((item) => isExcludedRowElement(item, filter.excludeRowTargets!))
    ) {
      return false;
    }
  }
  return true;
}

/** Whether a SettingsRow renders inside the active filter scope. */
export function matchesRubatoMobileRowFilter(
  target: string | undefined,
  filter: RubatoMobileSectionFilter | null,
): boolean {
  return !(target !== undefined && filter?.excludeRowTargets?.has(target));
}

/**
 * Wraps an upstream T3 mobile settings route screen inside a Rubato composite screen:
 * - suppresses inner SettingsScreen AppBar/chrome and ScreenScrollView wrapper (`nested = true`)
 * - optionally filters sections by title or rows by navigation target
 * - optionally suppresses duplicate project-override cards or managed-policy notices when
 *   composing multiple server-settings pages onto one screen.
 */
export function RubatoMobileSettingsScope({
  onlyTitles,
  excludeTitles,
  excludeRowTargets,
  hideProjectOverrides = false,
  suppressChromeNotice = false,
  serverSettingsWriter = null,
  children,
}: {
  readonly onlyTitles?: ReadonlyArray<string>;
  readonly excludeTitles?: ReadonlyArray<string>;
  readonly excludeRowTargets?: ReadonlyArray<string>;
  readonly hideProjectOverrides?: boolean;
  readonly suppressChromeNotice?: boolean;
  readonly serverSettingsWriter?: RubatoSharedServerSettingsWriter | null;
  readonly children: ReactNode;
}) {
  const hasOnly = onlyTitles !== undefined;
  const onlyKey = onlyTitles?.join("\0") ?? "";
  const excludeKey = excludeTitles?.join("\0") ?? "";
  const excludeRowKey = excludeRowTargets?.join("\0") ?? "";

  const value = useMemo<RubatoMobileSettingsScopeValue>(() => {
    const filter: RubatoMobileSectionFilter | null =
      hasOnly || excludeKey || excludeRowKey
        ? {
            ...(hasOnly ? { onlyTitles: new Set(onlyKey ? onlyKey.split("\0") : []) } : {}),
            ...(excludeKey ? { excludeTitles: new Set(excludeKey.split("\0")) } : {}),
            ...(excludeRowKey ? { excludeRowTargets: new Set(excludeRowKey.split("\0")) } : {}),
          }
        : null;
    return {
      nested: true,
      filter,
      hideProjectOverrides,
      suppressChromeNotice,
      serverSettingsWriter,
    };
  }, [
    hasOnly,
    onlyKey,
    excludeKey,
    excludeRowKey,
    hideProjectOverrides,
    suppressChromeNotice,
    serverSettingsWriter,
  ]);

  return (
    <RubatoMobileSettingsScopeContext value={value}>{children}</RubatoMobileSettingsScopeContext>
  );
}
