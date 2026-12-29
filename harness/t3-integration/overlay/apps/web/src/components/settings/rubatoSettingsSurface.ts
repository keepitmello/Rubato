// What Rubato changes about T3's settings pages, beyond the pages and sections
// it adds (settings-layout-edits.mjs): rows that configure something Rubato does
// not run show nowhere, and search results land on Rubato's reorganized tabs.
import type { SettingsPath, SettingsSearchItem } from "./settingsSearch";

/**
 * Rows and sections no page shows (settingsLayout.tsx's SettingsRow and
 * SettingsSection return nothing for these ids).
 */
export const RUBATO_HIDDEN_SETTINGS: ReadonlySet<string> = new Set([
  "source-control-text-generation",
  "text-generation-model",
  "source-control-writer-model",
  "source-control-writing-style",
  "follow-change-request-templates",
  "review-guides",
  "review-guide-model",
  "review-guide-instructions",
  "project-order",
  "agent-browser-access",
  "cli-command",
  "keep-running-in-tray",
]);

/** Section id of the project list (RubatoProjectListSettings.tsx). */
export const RUBATO_PROJECT_LIST_ANCHOR = "rubato-project-list";

/**
 * Search results left out though their row still shows: T3's own Scheduled
 * tasks page keeps its route, but the sidebar and search offer only Rubato's
 * Scheduled Tasks (schedule-edits.mjs).
 */
const RUBATO_UNLISTED_SEARCH_RESULTS: ReadonlySet<string> = new Set(["scheduled-tasks"]);

/**
 * Search results whose row Rubato draws on a specific target, kept in search
 * even when T3's original row is hidden.
 */
const RUBATO_SEARCH_TARGETS: Readonly<
  Record<string, Pick<SettingsSearchItem, "to" | "targetId">>
> = {
  "project-order": { to: "/settings/projects", targetId: RUBATO_PROJECT_LIST_ANCHOR },
  "app-version": { to: "/settings/about", targetId: "rubato-about" },
  "update-track": { to: "/settings/about", targetId: "rubato-about" },
};

/** General-page items that belong to Notifications & Confirmations. */
const NOTIFICATION_AND_CONFIRMATION_IDS: ReadonlySet<string> = new Set([
  "notifications",
  "in-app-notifications",
  "desktop-notifications",
  "notification-sound",
  "rubato-companion-thread-notifications",
  "rubato-mute-mobile-when-desktop-focused",
  "confirmations",
  "confirm-thread-delete",
  "confirm-thread-archive",
]);

/** Items the Sidebar tab shows (RubatoSidebarSettingsPage), whichever page T3 files them under. */
const SIDEBAR_IDS: ReadonlySet<string> = new Set([
  "project-grouping",
  "working-shelf",
  "rubato-working-agents",
  "rubato-working-density",
  "rubato-companion-density",
  "rubato-show-companion-leads",
  "rubato-recent-limit",
  "rubato-sidebar-blocks",
  "sidebar-row-layout",
  "sidebar-material",
  "section-sizes",
]);

/** Absorbed upstream page paths -> the composite tab where their sections live. */
const RUBATO_PAGE_REDIRECTS: Readonly<Partial<Record<SettingsPath, SettingsPath>>> = {
  "/settings/diffs": "/settings/source-control",
  "/settings/worktrees": "/settings/source-control",
  "/settings/phone": "/settings/connections",
  "/settings/access": "/settings/connections",
  "/settings/devices": "/settings/connections",
  "/settings/labs": "/settings/maintenance",
  "/settings/secrets": "/settings/maintenance",
  "/settings/snap-shot": "/settings/maintenance",
  "/settings/archived": "/settings/maintenance",
};

function rubatoSearchItem<Item extends SettingsSearchItem>(item: Item): Item {
  const target = RUBATO_SEARCH_TARGETS[item.id];
  if (target) return { ...item, ...target };
  if (SIDEBAR_IDS.has(item.id)) return { ...item, to: "/settings/sidebar" };
  if (item.to === "/settings/general") {
    const isNotificationOrConfirmation =
      NOTIFICATION_AND_CONFIRMATION_IDS.has(item.id) ||
      (item.targetId !== undefined && NOTIFICATION_AND_CONFIRMATION_IDS.has(item.targetId)) ||
      item.id.includes("notification") ||
      item.id.includes("confirm");
    return {
      ...item,
      to: isNotificationOrConfirmation ? "/settings/notifications" : "/settings/appearance",
    };
  }
  const redirected = RUBATO_PAGE_REDIRECTS[item.to];
  return redirected ? { ...item, to: redirected } : item;
}

const cache = new WeakMap<ReadonlyArray<SettingsSearchItem>, ReadonlyArray<SettingsSearchItem>>();

/**
 * Search without the hidden rows, sent to where Rubato keeps a setting. T3
 * caches the filtered list, so the result is cached per list to keep its identity.
 */
export function rubatoSettingsSearchItems(
  items: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  const cached = cache.get(items);
  if (cached) return cached;
  const result = items
    .filter(
      (item) =>
        item.id in RUBATO_SEARCH_TARGETS ||
        (!RUBATO_HIDDEN_SETTINGS.has(item.id) &&
          !RUBATO_HIDDEN_SETTINGS.has(item.targetId ?? item.id) &&
          !RUBATO_UNLISTED_SEARCH_RESULTS.has(item.id)),
    )
    .map(rubatoSearchItem);
  cache.set(items, result);
  return result;
}

/** Results that live on the project list page: the order and the new-thread screen's project row. */
const PROJECT_LIST_RESULTS: ReadonlySet<string> = new Set(["project-order", "rubato-home-projects"]);

/**
 * A result that lands on the project list. The list shows only while no
 * project is chosen, so the navigation leaves the chosen project behind.
 */
export function rubatoOpensProjectList(item: SettingsSearchItem): boolean {
  return item.to === "/settings/projects" && PROJECT_LIST_RESULTS.has(item.id);
}
