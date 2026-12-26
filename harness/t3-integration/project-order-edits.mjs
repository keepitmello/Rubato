// One project order for every surface that lists projects, and one place that
// edits it (sidebar/rubatoProjectOrder.ts).
//
// The rail's Projects window and the home tabs already shared a list (the
// user's projects in their order, then the others; project-rail-edits.mjs),
// but T3 sorted its own pickers by its project sort setting and lifted the
// current project to the top, so the same projects showed in three orders.
// Now:
//
// - The command palette's "New thread in..." lists My projects in the shared
//   order, then Other projects, with mod+1..9 on the first nine; "No project"
//   closes My projects and keeps its own shortcut. Its last row, Edit project
//   list..., opens the list.
// - The headline's picker on the new-thread screen, the sidebar's project
//   groups (the phone filter, Pull Requests) and the project a new thread
//   starts in when nothing else decides follow the same order.
// - The legacy sidebar shows its projects in that order and its drag edits it;
//   its options menu drops "Sort projects" for Edit project list....
// - Settings > Projects, before a project is chosen, is the list itself
//   (settings/RubatoProjectListSettings.tsx): drag to reorder, − and + between
//   the sections, the trash removes a project from Rubato, Add project, a
//   name opens that project's settings. The rail's Projects window, the
//   sidebar's project filter and the headline's picker end in Edit projects,
//   which opens this list. T3's sort select on General shows nowhere: the list
//   is the order (settings/rubatoSettingsSurface.ts).
export const projectOrderOverlays = [
  'apps/web/src/components/sidebar/rubatoProjectOrder.ts',
  'apps/web/src/components/sidebar/rubatoProjectOrder.test.ts',
  'apps/web/src/components/settings/RubatoProjectListSettings.tsx',
  'apps/web/src/components/sidebar/rubatoRemoveProject.ts',
  'apps/web/src/components/sidebar/rubatoRemoveProject.test.ts',
];

export const projectOrderEdits = {
  'apps/web/src/hooks/useSidebarProjectGroups.ts': [
    ['import { orderItemsByPreferredIds } from "../components/Sidebar.logic";\n',
      'import { orderItemsByPreferredIds } from "../components/Sidebar.logic";\n'
        + 'import { useRubatoProjectOrder } from "../components/sidebar/rubatoProjectOrder";\n',
      'replace'],
    ['  const ranks = useProjectSortRanks(sortOrder, "visible");\n',
      '  // Rubato: the shared order reads the threads itself (project-order-edits.mjs).\n', 'replace'],
    [
      '  return sortLogicalProjectsByRanks(unsortedGroups, ranks);\n',
      '  // Rubato: the shared project order (project-order-edits.mjs).\n  return useRubatoProjectOrder(unsortedGroups).ordered;\n',
      'replace',
    ],
  ],
  'apps/web/src/components/CommandPalette.tsx': [
    ['} from "lucide-react";\n', '  ListOrderedIcon,\n'],
    ['  useSortedProjectGroups,\n} from "./CommandPaletteLookups";\n',
      '  useRubatoSortedProjectOrder,\n} from "./CommandPaletteLookups";\n'
        + 'import { inProjectOrder, rubatoEnumerateProjectGroups } from "./sidebar/rubatoProjectOrder";\n'
        + 'import { useOpenRubatoProjectList } from "./settings/RubatoProjectListSettings";\n',
      'replace'],
    [
      '  const projectGroups = useSortedProjectGroups(environmentLabelById);\n',
      [
        '  // Rubato: the shared project order (project-order-edits.mjs).',
        '  const rubatoProjectOrder = useRubatoSortedProjectOrder(environmentLabelById);',
        '  const projectGroups = rubatoProjectOrder.ordered;',
        '  const openRubatoProjectList = useOpenRubatoProjectList();',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '  const projectPickerEntries = buildSidebarProjectPickerEntries({\n    groups: pickableProjectGroups(projectGroups),\n',
      '  // Rubato: the shared order holds; neither a pin nor the current project lifts a row.\n'
        + '  const projectPickerEntries = inProjectOrder(\n'
        + '    buildSidebarProjectPickerEntries({\n    groups: pickableProjectGroups(projectGroups),\n',
      'replace',
    ],
    [
      '        id,\n      );\n    },\n  });\n',
      '        id,\n      );\n    },\n  }), projectGroups);\n',
      'replace',
    ],
    [
      '      const noProjectIndex = newThreadNoProjectIndex(\n',
      '      const _upstreamNoProjectIndex = newThreadNoProjectIndex(\n',
      'replace',
    ],
    [
      '      return [\n        ...projectItems.slice(0, noProjectIndex),\n',
      '      // Rubato: after the projects, so it closes My projects (project-order-edits.mjs).\n'
        + '      const noProjectIndex = projectItems.length;\n',
    ],
    ['  const {\n    threadItems: allThreadItems,\n',
      [
        '  // Rubato: My projects, Other projects, and the way to edit the list (project-order-edits.mjs).',
        '  const rubatoQuietValues = new Set(',
        '    rubatoProjectOrder.list.quiet.flatMap((group) =>',
        '      group.memberProjectRefs.map(',
        '        (projectRef) => `new-thread-in:${projectRef.environmentId}:${projectRef.projectId}`,',
      '      ),',
        '    ),',
        '  );',
        '  const rubatoQuietItems = projectThreadItems.filter((item) => rubatoQuietValues.has(item.value));',
        '  const rubatoEditProjectList: CommandPaletteActionItem = {',
        '    kind: "action",',
        '    value: "new-thread-in:edit-project-list",',
        '    searchTerms: ["edit project list", "reorder", "order", "remove", "hide", "manage projects"],',
        '    title: "Edit project list…",',
        '    icon: <ListOrderedIcon className={ITEM_ICON_CLASS} />,',
        '    run: async () => {',
        '      await openRubatoProjectList();',
        '    },',
        '  };',
        '  const rubatoProjectThreadGroups = [',
        '    {',
        '      value: NEW_THREAD_IN_GROUP,',
        '      label: "My projects",',
        '      items: projectThreadItems.filter((item) => !rubatoQuietValues.has(item.value)),',
        '    },',
        '    ...(rubatoQuietItems.length > 0',
        '      ? [{ value: RUBATO_OTHER_PROJECTS_GROUP, label: "Other projects", items: rubatoQuietItems }]',
        '      : []),',
        '    { value: "project-list", label: "", items: [rubatoEditProjectList] },',
        '  ];',
        '',
      ].join('\n')],
    ['const NEW_THREAD_IN_GROUP = "projects";\n',
      'const NEW_THREAD_IN_GROUP = "projects";\n'
        + '// Rubato: the shared order\'s other projects, after My projects (project-order-edits.mjs).\n'
        + 'const RUBATO_OTHER_PROJECTS_GROUP = "other-projects";\n',
      'replace'],
    [
      '      groups: [{ value: NEW_THREAD_IN_GROUP, label: gt`Projects`, items: projectThreadItems }],\n',
      '      groups: rubatoProjectThreadGroups,\n',
      'replace',
    ],
    [
      [
        '            ? [',
        '                {',
        '                  value: NEW_THREAD_IN_GROUP,',
        '                  label: gt`Projects`,',
        '                  // Every project archived and no "No project" home leaves only adding one.',
        '                  items: projectThreadItems.length > 0 ? projectThreadItems : [addProjectAction],',
        '                },',
        '              ]',
        '',
      ].join('\n'),
      [
        '            ? // Rubato: My projects, Other projects, Edit project list… (project-order-edits.mjs).',
        '              projectThreadItems.length > 0',
        '              ? rubatoProjectThreadGroups',
        '              : [',
        '                  {',
        '                    value: NEW_THREAD_IN_GROUP,',
        '                    label: gt`Projects`,',
        '                    // Every project archived and no "No project" home leaves only adding one.',
        '                    items: [addProjectAction],',
        '                  },',
        '                ]',
        '',
      ].join('\n'),
      'replace',
    ],
    // mod+1..9 number My projects and Other projects as one list, as shown.
    [
      '  const filteredGroups = searchedGroups.map((group) => {\n',
      '  const _upstreamFilteredGroups = searchedGroups.map((group) => {\n',
      'replace',
    ],
    [
      '    return { ...group, items: group.items.map((item) => jumpItems.get(item.value) ?? item) };\n  });\n',
      [
        '    return { ...group, items: group.items.map((item) => jumpItems.get(item.value) ?? item) };',
        '  });',
        '  // Rubato: My projects and Other projects number as one list (project-order-edits.mjs).',
        '  const filteredGroups = rubatoEnumerateProjectGroups(',
        '    searchedGroups,',
        '    new Set<string>([NEW_THREAD_IN_GROUP, RUBATO_OTHER_PROJECTS_GROUP]),',
        '    (item): item is CommandPaletteActionItem => item.kind === "action" && item.value !== NEW_THREAD_NO_PROJECT_VALUE && item.value !== addProjectAction.value,',
        '    enumerateCommandPaletteItems,',
        '  );',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  // The palette's and the headline's projects come from here (useSortedProjectGroups), so the
  // shared order replaces T3's project sort once for both.
  'apps/web/src/components/CommandPaletteLookups.ts': [
    ['import { sortLogicalProjectsByRanks, useProjectSortRanks } from "../hooks/useSidebarProjectGroups";\n',
      '', 'replace'],
    ['import { orderItemsByPreferredIds } from "./Sidebar.logic";\n',
      'import { orderItemsByPreferredIds } from "./Sidebar.logic";\n'
        + 'import { useRubatoProjectOrder } from "./sidebar/rubatoProjectOrder";\n',
      'replace'],
    [
      'export function useSortedProjectGroups(environmentLabelById: ReadonlyMap<EnvironmentId, string>) {\n'
        + '  const resolve = useMessages();\n'
        + '  const projects = useProjects();\n'
        + '  const projectOrder = useUiStateStore((store) => store.projectOrder);\n'
        + '  const clientSettings = useClientSettings(selectCommandPaletteClientSettings);\n'
        + '  const ranks = useProjectSortRanks(clientSettings.sidebarProjectSortOrder, "all");\n',
      '// Rubato: the projects in the shared order (project-order-edits.mjs).\n'
        + 'export function useSortedProjectGroups(environmentLabelById: ReadonlyMap<EnvironmentId, string>) {\n'
        + '  return useRubatoSortedProjectOrder(environmentLabelById).ordered;\n'
        + '}\n'
        + '\n'
        + '/** The shared order with its My/Other split, for lists that show both. */\n'
        + 'export function useRubatoSortedProjectOrder(\n'
        + '  environmentLabelById: ReadonlyMap<EnvironmentId, string>,\n'
        + ') {\n'
        + '  const resolve = useMessages();\n'
        + '  const projects = useProjects();\n'
        + '  const projectOrder = useUiStateStore((store) => store.projectOrder);\n'
        + '  const clientSettings = useClientSettings(selectCommandPaletteClientSettings);\n',
      'replace',
    ],
    ['  return sortLogicalProjectsByRanks(unsortedProjectGroups, ranks);\n',
      '  return useRubatoProjectOrder(unsortedProjectGroups);\n', 'replace'],
  ],
  'apps/web/src/components/chat/DraftHeroHeadline.tsx': [
    // The groups arrive in the shared order (useSortedProjectGroups, CommandPaletteLookups.ts above).
    ['import { useSortedProjectGroups } from "../CommandPaletteLookups";\n',
      'import { inProjectOrder } from "../sidebar/rubatoProjectOrder";\n'],
    [
      '  const projectPickerEntries = hasPopupContent\n    ? buildSidebarProjectPickerEntries({\n        groups: pickableGroups,\n        preferredProjectRef: activeProjectRef,\n      })\n    : [];\n',
      '  // Rubato: the shared order holds; neither a pin nor the current project lifts a row.\n'
        + '  const projectPickerEntries = hasPopupContent\n'
        + '    ? inProjectOrder(\n'
        + '        buildSidebarProjectPickerEntries({\n'
        + '          groups: pickableGroups,\n'
        + '          preferredProjectRef: activeProjectRef,\n'
        + '        }),\n'
        + '        pickableGroups,\n'
        + '      )\n'
        + '    : [];\n',
      'replace',
    ],
    // Edit projects trails Add project and opens Settings > Projects, where a
    // project is reordered or removed from Rubato.
    ['import { FolderPlusIcon, ListTreeIcon } from "lucide-react";\n',
      'import { FolderPlusIcon, ListTreeIcon, PencilIcon } from "lucide-react";\n', 'replace'],
    ['import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";\n',
      'import { useOpenRubatoProjectList } from "../settings/RubatoProjectListSettings";\n'],
    ['const ADD_PROJECT_VALUE = "add-project";\n',
      'const ADD_PROJECT_VALUE = "add-project";\n'
        + '// Rubato: the "Edit projects" row (project-order-edits.mjs).\n'
        + 'const EDIT_PROJECTS_VALUE = "rubato-edit-projects";\n', 'replace'],
    ['  const [pickerOpen, setPickerOpen] = useState(false);\n',
      '  const rubatoOpenProjectList = useOpenRubatoProjectList();\n'],
    ['    ? [...menuEntries.map(({ group }) => group.projectKey), ADD_PROJECT_VALUE]\n',
      '    ? [...menuEntries.map(({ group }) => group.projectKey), ADD_PROJECT_VALUE, EDIT_PROJECTS_VALUE]\n', 'replace'],
    ['          if (key === ADD_PROJECT_VALUE) return false;\n',
      '          if (key === ADD_PROJECT_VALUE || key === EDIT_PROJECTS_VALUE) return false;\n', 'replace'],
    ['    key === ADD_PROJECT_VALUE\n      ? gt`Add project`\n',
      '    key === ADD_PROJECT_VALUE\n      ? gt`Add project`\n      : key === EDIT_PROJECTS_VALUE\n        ? "Edit projects"\n', 'replace'],
    ['    if (key === ADD_PROJECT_VALUE) {\n      onOpenAddProject();\n      return;\n    }\n',
      '    if (key === ADD_PROJECT_VALUE) {\n      onOpenAddProject();\n      return;\n    }\n'
        + '    if (key === EDIT_PROJECTS_VALUE) {\n'
        + '      void rubatoOpenProjectList();\n'
        + '      return;\n'
        + '    }\n', 'replace'],
    ['                  <FolderPlusIcon className="size-4 shrink-0" />\n',
      '                  <FolderPlusIcon className="size-4 shrink-0" />\n'
        + '                ) : key === EDIT_PROJECTS_VALUE ? (\n'
        + '                  <PencilIcon className="size-4 shrink-0" />\n', 'replace'],
  ],
  'apps/web/src/hooks/useHandleNewThread.ts': [
    ['import { getClientSettings, useClientSettings } from "./useSettings";\n',
      'import { useSidebarProjectGroups } from "./useSidebarProjectGroups";\n'
        + 'import { defaultProjectOrderKeys } from "../components/sidebar/rubatoProjectOrder";\n'],
    // T3's project used last still decides first; when none, the shared order replaces T3's
    // manual order (the scratch home is not a project to start in).
    ['export function useHandleNewThread() {\n  const projectOrder = useUiStateStore((store) => store.projectOrder);\n',
      'export function useHandleNewThread() {\n  // Rubato: the shared project order picks the default project (project-order-edits.mjs).\n', 'replace'],
    ['import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../uiStateStore";\n',
      'import { legacyProjectCwdPreferenceKey } from "../uiStateStore";\n', 'replace'],
    [
      '  const defaultProjectRef = resolveDefaultProjectRef(\n    projects,\n    projectOrder,\n',
      '  // Rubato: after the project used last, the shared order picks (project-order-edits.mjs).\n'
        + '  const rubatoProjectGroups = useSidebarProjectGroups();\n'
        + '  const defaultProjectRef = resolveDefaultProjectRef(\n'
        + '    projects,\n'
        + '    defaultProjectOrderKeys(rubatoProjectGroups),\n',
      'replace',
    ],
  ],
  // The shared order's hook stands in for the store this test does not set up.
  'apps/web/src/hooks/useHandleNewThread.test.ts': [
    ['vi.mock("../components/Sidebar.logic", () => ({\n',
      'vi.mock("./useSidebarProjectGroups", () => ({ useSidebarProjectGroups: () => [] }));\n'],
  ],
  // Before a project is chosen, Settings > Projects is the project list
  // (settings/RubatoProjectListSettings.tsx), with the new-thread screen's project row.
  'apps/web/src/components/settings/ProjectsSettings.tsx': [
    ['import { SettingsScopeNotice } from "./SettingsScopeNotice";\n',
      'import { RubatoProjectListSettings } from "./RubatoProjectListSettings";\n'],
    [
      '  return (\n    <div className="flex min-h-0 flex-1 flex-col">\n',
      '  if (!(value.project && projectScope) && !unavailable) {\n    // Rubato: the project list and its order (project-order-edits.mjs).\n    return (\n      <div className="flex min-h-0 flex-1 flex-col">\n        <RubatoProjectListSettings />\n      </div>\n    );\n  }\n',
    ],
  ],
};
