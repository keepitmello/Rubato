// The sidebar's sections in the user's order.
//
// The thread list is five sections: Recent (all projects, project-rail-edits.mjs),
// the narrowed project's threads under its title, Working, Snoozed and Settled.
// Dragging a section's header moves the section, and the order is a device
// setting (client setting rubatoSidebarBlocks); Settings > Threads
// puts it back. Until moved, Recent heads the list and the project's title
// follows it: what spans every project first, then this project.
//
// - sidebar/rubatoSidebarBlocks.ts: the order, the list T3 builds laid out in
//   it, and how a slot in that list maps to a section.
// - sidebar/RubatoSidebarBlockDrag.tsx: the header drag. It is not dnd-kit's:
//   threads keep their sortable list, and a thread dropped on a header still
//   moves into that section.
// - Recent, the title and Settled's "Show more" become list markers, so the
//   thread drag's preview measures them and moves them with the rest.
// - T3's drag code read the sections top-down in one fixed order (the slot's
//   section, the pinned and inbox order, the preview, where the inbox ends,
//   the drag's top limit). Each now reads the order off the markers. The free
//   space goes above the first section after the project's threads, so
//   sections above them sit at the top and the rest at the bottom, as T3's
//   shelves do.
// The two upstream components are wired together in sidebar-integration-edits.mjs.
import { sidebarIntegrationEdits } from './sidebar-integration-edits.mjs';

export const sidebarBlocksOverlays = [
  'apps/web/src/components/sidebar/RubatoSidebarSections.tsx',
  'apps/web/src/components/sidebar/useRubatoSidebarScope.ts',
  'apps/web/src/components/sidebar/useRubatoThreadRow.tsx',
  'apps/web/src/components/sidebar/rubatoSidebarActions.ts',
  'apps/web/src/components/sidebar/rubatoSidebarBlocks.ts',
  'apps/web/src/components/sidebar/rubatoSidebarBlocks.test.ts',
  'apps/web/src/components/sidebar/RubatoSidebarBlockDrag.tsx',
  'apps/web/src/components/sidebar/RubatoWorkingDock.tsx',
  'apps/web/src/components/sidebar/RubatoWorkingDock.browser.test.tsx',
  'apps/web/src/components/settings/RubatoSidebarSectionsSetting.tsx',
];

const SEARCH_ITEMS = [
  '  {',
  '    // Rubato: the sidebar sections (sidebar-blocks-edits.mjs).',
  '    id: "rubato-recent-limit",',
  '    title: "Threads in Recent",',
  '    to: "/settings/general",',
  '    searchTerms: ["recent count number rows sidebar all projects 최근 개수"],',
  '  },',
  '  {',
  '    id: "rubato-sidebar-blocks",',
  '    title: "Sidebar section order",',
  '    to: "/settings/general",',
  '    searchTerms: ["sidebar section order drag move reorder recent working settled snoozed reset 순서 섹션"],',
  '  },',
  '',
].join('\n');

export const sidebarBlocksEdits = {
  ...sidebarIntegrationEdits,
  'packages/contracts/src/settings.ts': [
    ['  sidebarProjectGroupingMode: SidebarProjectGroupingMode.pipe(\n',
      [
        '  // Rubato: the sidebar sections in the user\'s order; empty is the first order (sidebar-blocks-edits.mjs).',
        '  rubatoSidebarBlocks: Schema.Array(Schema.String).pipe(',
        '    Schema.withDecodingDefault(Effect.succeed([] as string[])),',
        '  ),',
        '',
      ].join('\n')],
  ],
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['  {\n    id: "working-shelf",\n', SEARCH_ITEMS],
  ],
  'apps/web/src/components/Sidebar.logic.ts': [
    ['import {\n  resolveThreadConnectionStatus,\n  resolveThreadWorkingStartedAt,\n} from "@t3tools/client-runtime/state/models";\n',
      'import { collectSidebarInboxOrders, sectionAtSidebarBlockSlot } from "./sidebar/rubatoSidebarBlocks";\n'],
    ['  | "settled-header";\n',
      [
        '  | "settled-header"',
        '  // Rubato: the sections that hold no rows of this list (sidebar-blocks-edits.mjs).',
        '  | "rubato-recent"',
        '  | "rubato-title"',
        '  | "rubato-settled-more";',
        '',
      ].join('\n'),
      'replace'],
    [
      [
        'function sectionAtSidebarSlot(items: readonly SidebarListItem[], index: number): SidebarSection {',
        '  let section: SidebarSection = "pinned";',
        '  for (let i = 0; i < index && i < items.length; i += 1) {',
        '    const item = items[i]!;',
        '    if (item.kind !== "marker") continue;',
        '    if (item.marker === "pinned-divider") section = "active";',
        '    else if (item.marker === "working-header") section = "working";',
        '    else if (item.marker === "snoozed-header") section = "snoozed";',
        '    else if (item.marker === "settled-header") section = "settled";',
        '  }',
        '  return section;',
        '}',
        '',
      ].join('\n'),
      [
        'function sectionAtSidebarSlot(',
        '  items: readonly SidebarListItem[],',
        '  index: number,',
        '): SidebarSection | null {',
        '  // Rubato: the sections can come in any order; null inside Recent (sidebar-blocks-edits.mjs).',
        '  return sectionAtSidebarBlockSlot(items, index);',
        '}',
        '',
      ].join('\n'),
      'replace'],
    ['  const section = sectionAtSidebarSlot(moved, at);\n  if (section === "working" || section === "snoozed") return null;\n',
      '  const section = sectionAtSidebarSlot(moved, at);\n  if (section === null || section === "working" || section === "snoozed") return null;\n',
      'replace'],
    [
      [
        '  const pinnedOrder: string[] = [];',
        '  const activeOrder: string[] = [];',
        '  const pinnedRows: string[] = [];',
        '  const activeRows: string[] = [];',
        '  let listsGroup = active.kind === "group" || active.group !== undefined;',
        '  let currentSection: SidebarSection = "pinned";',
        '  for (const item of moved) {',
        '    if (item.kind === "marker") {',
        '      if (item.marker === "pinned-divider") currentSection = "active";',
        '      else if (',
        '        item.marker === "working-header" ||',
        '        item.marker === "snoozed-header" ||',
        '        item.marker === "settled-header"',
        '      )',
        '        break;',
        '      continue;',
        '    }',
        '    (currentSection === "pinned" ? pinnedRows : activeRows).push(item.key);',
        '    if (item.kind === "thread")',
        '      (currentSection === "pinned" ? pinnedOrder : activeOrder).push(item.key);',
        '    else if (currentSection === section) listsGroup = true;',
        '  }',
        '',
      ].join('\n'),
      '  // Rubato: wherever the project\'s section sits (sidebar-blocks-edits.mjs).\n  const { pinnedOrder, activeOrder, pinnedRows, activeRows, hasGroupInSection } = collectSidebarInboxOrders(moved, section);\n  let listsGroup = active.kind === "group" || active.group !== undefined || hasGroupInSection;\n',
      'replace'],
  ],
  'apps/web/src/components/Sidebar.drag.ts': [
    ['const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };\n',
      [
        'import {',
        '  createSidebarSpacerTest,',
        '  emitSidebarBlocks,',
        '  sidebarSpacerMarker,',
        '  sidebarThreadsHead,',
        '} from "./sidebar/rubatoSidebarBlocks";',
        '',
      ].join('\n')],
    // The inbox ends at the first section after it, whichever that is; with
    // nothing after it, it runs to the end. Above the project's section the
    // pins/inbox boundary has no say; the nearest slot decides.
    ['  const shelf = items?.findIndex(isShelfHeader) ?? -1;\n',
      '  const shelf = items && divider >= 0 ? items.findIndex((item, index) => index > divider && isShelfHeader(item)) : -1;\n'
        + '  const pinnedStart = Math.max(0, items?.findIndex((item) => item.kind === "marker" && item.marker === "pinned-header") ?? 0);\n',
      'replace'],
    [
      [
        '      const from = section === "pinned" ? 0 : firstActive;',
        '      const fromShelf = source.section === "settled" || source.section === "snoozed";',
        '      const to = section === "pinned" ? firstActive : shelf + (fromShelf ? 1 : 0);',
        '      if (section === "pinned" || (shelfTop !== undefined && pointer.y < shelfTop)) {',
        '',
      ].join('\n'),
      [
        '      const rubatoThreadsTop = args.droppableContainers',
        '        .find((container) => container.id === sidebarMarkerId(sidebarThreadsHead(items) ?? "pinned-header"))',
        '        ?.node.current?.getBoundingClientRect().top;',
        '      const from = section === "pinned" ? pinnedStart : firstActive;',
        '      const fromShelf = source.section === "settled" || source.section === "snoozed";',
        '      const to = section === "pinned" ? firstActive : shelf >= 0 ? shelf + (fromShelf ? 1 : 0) : items.length;',
        '      if (',
        '        (rubatoThreadsTop === undefined || pointer.y >= rubatoThreadsTop) &&',
        '        (section === "pinned" || shelfTop === undefined || pointer.y < shelfTop)',
        '      ) {',
        '',
      ].join('\n'),
      'replace'],
    [
      [
        '    marker("pinned-header");',
        '    projected.push(...groups.pinned);',
        '    marker("pinned-divider");',
        '    section("active");',
        '    if (items.some((item) => item.kind === "marker" && item.marker === "working-header")) {',
        '      marker("working-header");',
        '      projected.push(...groups.working);',
        '    }',
        '    if (',
        '      groups.snoozed.length > 0 ||',
        '      ((active.section !== "snoozed" || (input.snoozedThreadCount ?? 0) > 1) &&',
        '        items.some((item) => item.kind === "marker" && item.marker === "snoozed-header"))',
        '    ) {',
        '      marker("snoozed-header");',
        '      projected.push(...groups.snoozed);',
        '    }',
        '    marker("settled-header");',
        '    section("settled");',
        '',
      ].join('\n'),
      [
        '    // Rubato: the sections in the list\'s own order (sidebar-blocks-edits.mjs).',
        '    emitSidebarBlocks(items, {',
        '      marker,',
        '      threads: () => {',
        '        marker("pinned-header");',
        '        projected.push(...groups.pinned);',
        '        marker("pinned-divider");',
        '        section("active");',
        '      },',
        '      working: () => {',
        '        marker("working-header");',
        '        projected.push(...groups.working);',
        '      },',
        '      snoozed: () => {',
        '        if (',
        '          groups.snoozed.length > 0 ||',
        '          active.section !== "snoozed" ||',
        '          (input.snoozedThreadCount ?? 0) > 1',
        '        ) {',
        '          marker("snoozed-header");',
        '          projected.push(...groups.snoozed);',
        '        }',
        '      },',
        '      settled: () => {',
        '        marker("settled-header");',
        '        section("settled");',
        '      },',
        '    });',
        '',
      ].join('\n'),
      'replace'],
    ['    const firstShelf = items.findIndex(isShelfHeader);\n',
      [
        '    const rubatoSpacer = sidebarSpacerMarker(items);',
        '    const firstShelf =',
        '      rubatoSpacer === null',
        '        ? -1',
        '        : items.findIndex((item) => item.kind === "marker" && item.marker === rubatoSpacer);',
        '    const rubatoIsSpacer = createSidebarSpacerTest();',
        '',
      ].join('\n'),
      'replace'],
    ['      if (isShelfHeader(item)) {\n        top += shelfSpace;\n',
      '      if (rubatoIsSpacer(item)) {\n        top += shelfSpace;\n',
      'replace'],
  ],
  // v0.1.11 renders the shelf headers from their own file; the header stays the
  // handle for moving its section.
  'apps/web/src/components/sidebar/SidebarListMarkers.tsx': [
    ['        data-testid={`sidebar-${shelf}-shelf-toggle`}\n',
      '        data-rubato-block-handle={shelf}\n'],
    // The sections without rows of their own are markers too (rubato-recent,
    // rubato-title, rubato-settled-more).
    ['function SortableSidebarMarker(props: {\n',
      'export function SortableSidebarMarker(props: {\n',
      'replace'],
  ],
};
