// Rubato's 4-group cognitive settings sidebar layout (15 tabs), built on top of
// upstream T3's nav list via composite pages and section filters so upstream pin
// bumps require minimal edits:
// - Paths absorbed into Rubato composite pages are omitted from the sidebar
//   (their routes stay alive for deep links, and search redirects to the new tab).
// - Any brand-new page T3 adds in a future pin automatically lands in the last
//   group so nothing silently disappears.
import { msg } from "gt-react";

import type { SettingsPath } from "./settingsSearch";

export interface SettingsNavGroup {
  readonly heading: string;
  readonly headingHidden?: true;
  readonly paths: ReadonlyArray<SettingsPath>;
}

/** Upstream T3 pages absorbed into Rubato's composite pages. */
export const RUBATO_MERGED_UPSTREAM_PATHS: ReadonlySet<string> = new Set([
  "/settings/general",
  "/settings/diffs",
  "/settings/worktrees",
  "/settings/devices",
  "/settings/phone",
  "/settings/access",
  "/settings/secrets",
  "/settings/snap-shot",
  "/settings/labs",
  "/settings/archived",
  "/settings/stats",
]);

/** Sidebar label overrides for Rubato's reorganized tabs. */
export const RUBATO_NAV_LABEL_OVERRIDES: Readonly<Partial<Record<SettingsPath, string>>> = {
  "/settings/companion": msg("Companion"),
  "/settings/threads": msg("Sessions & Threads"),
  "/settings/permissions": msg("Permissions & Computer Use"),
  "/settings/connections": msg("Connections & Devices"),
  "/settings/appearance": msg("Display"),
  "/settings/sidebar": msg("Sidebar"),
  "/settings/notifications": msg("Notifications & Confirmations"),
  "/settings/source-control": msg("Git & Worktrees"),
  "/settings/maintenance": msg("Advanced"),
};

const RUBATO_GROUPS: ReadonlyArray<{
  readonly heading: string;
  readonly headingHidden?: true;
  readonly paths: ReadonlyArray<string>;
}> = [
  {
    heading: msg("Getting started"),
    headingHidden: true,
    paths: ["/settings/onboarding"],
  },
  {
    heading: msg("AI"),
    paths: [
      "/settings/providers",
      "/settings/models",
      "/settings/companion",
      "/settings/prompts",
      "/settings/chat",
      "/settings/threads",
    ],
  },
  {
    heading: msg("Tools & Permissions"),
    paths: [
      "/settings/tools",
      "/settings/browser",
      "/settings/permissions",
      "/settings/voice",
      "/settings/connections",
    ],
  },
  {
    heading: msg("Appearance & Alerts"),
    paths: [
      "/settings/appearance",
      "/settings/sidebar",
      "/settings/notifications",
      "/settings/keybindings",
    ],
  },
  {
    heading: msg("Dev & System"),
    paths: [
      "/settings/projects",
      "/settings/source-control",
      "/settings/maintenance",
      "/settings/about",
    ],
  },
];

/** T3's menu pages in Rubato's 4-group cognitive layout. */
export function rubatoSettingsNavGroups(upstream: ReadonlyArray<SettingsNavGroup>): ReadonlyArray<SettingsNavGroup> {
  const present = upstream.flatMap((group) => group.paths);
  const placed = new Set<string>();
  const groups = RUBATO_GROUPS.map((group) => {
    const paths = present.filter((path) => group.paths.includes(path));
    paths.sort((a, b) => group.paths.indexOf(a) - group.paths.indexOf(b));
    for (const path of paths) placed.add(path);
    return { ...group, paths };
  });
  const unplaced = present.filter(
    (path) => !placed.has(path) && !RUBATO_MERGED_UPSTREAM_PATHS.has(path),
  );
  const last = groups.length - 1;
  groups[last] = { ...groups[last]!, paths: [...groups[last]!.paths, ...unplaced] };
  return groups.filter((group) => group.paths.length > 0);
}
