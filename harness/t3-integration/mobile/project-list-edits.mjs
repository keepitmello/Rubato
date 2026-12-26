// Managing projects on the phone as on the Mac (features/rubato-projects/).
//
// - Choose project: a project row slides left to remove the project from Rubato, with the same
//   confirmation Settings gives (threads it deletes, files on disk stay). The list's rule, open
//   projects without the No project home, is shared with Settings (projectListModel.ts).
// - Settings > Projects: before a project is chosen the page is the project list itself
//   (SettingsProjectList.tsx), where T3 showed only a line asking to use the header filter. A row
//   opens that project's page, which gets All projects to go back.
export const mobileProjectListOverlays = [
  'apps/mobile/src/features/rubato-projects/projectListModel.ts',
  'apps/mobile/src/features/rubato-projects/projectListModel.test.ts',
  'apps/mobile/src/features/rubato-projects/useRemoveProject.ts',
  'apps/mobile/src/features/rubato-projects/ProjectSwipeRow.tsx',
  'apps/mobile/src/features/rubato-projects/SettingsProjectList.tsx',
];

const androidRow = [
  '                    <NavigationRow',
  '                      className="bg-grouped-card"',
  '                      key={scope.key}',
].join('\n');
const androidRowEnd = [
  '                      }',
  '                    />',
  '                  );',
  '                }',
  '                return (',
].join('\n');
const iosRowStart = [
  '                    className={cn(scopeIndex > 0 && "border-t border-border-subtle")}',
  '                  >',
  '                    <Pressable',
].join('\n');
const iosRowEnd = [
  '                    </Pressable>',
  '                  </View>',
  '                );',
  '              })}',
].join('\n');

export const mobileProjectListEdits = {
  'apps/mobile/src/features/threads/NewTaskRouteScreen.tsx': [
    ['  groupIconFallbacks,\n  pickableProjectGroups,\n} from "@t3tools/client-runtime/state/project-grouping";\n',
      '  groupIconFallbacks,\n} from "@t3tools/client-runtime/state/project-grouping";\n', 'replace'],
    ['import { isScratchProject } from "@t3tools/client-runtime/state/projects";\n',
      'import { listedProjectScopes } from "../rubato-projects/projectListModel";\n'
        + 'import { ProjectSwipeRow } from "../rubato-projects/ProjectSwipeRow";\n'
        + 'import { useRemoveProject } from "../rubato-projects/useRemoveProject";\n',
      'replace'],
    [
      [
        '  const listScopes = pickableProjectGroups(projectScopes).filter(',
        '    (scope) =>',
        '      !scope.projects.every((project) =>',
        '        isScratchProject(project, serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot),',
        '      ),',
        '  );',
        '',
      ].join('\n'),
      [
        '  // Rubato: the list Settings > Projects shows too (project-list-edits.mjs).',
        '  const listScopes = listedProjectScopes(',
        '    projectScopes,',
        '    (project) => serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot,',
        '  );',
        '  const removeProject = useRemoveProject();',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      androidRow,
      [
        '                    // Rubato: slide left to remove the project (project-list-edits.mjs).',
        '                    <ProjectSwipeRow',
        '                      key={scope.key}',
        '                      projectKey={scope.key}',
        '                      title={scope.title}',
        '                      enabled={reservedDestinationProject === null}',
        '                      onRemove={() => removeProject({ title: scope.title, projects: scope.projects })}',
        '                    >',
        '                    <NavigationRow',
        '                      className="bg-grouped-card"',
      ].join('\n'),
      'replace',
    ],
    [
      androidRowEnd,
      [
        '                      }',
        '                    />',
        '                    </ProjectSwipeRow>',
        '                  );',
        '                }',
        '                return (',
      ].join('\n'),
      'replace',
    ],
    [
      iosRowStart,
      [
        '                    className={cn(scopeIndex > 0 && "border-t border-border-subtle")}',
        '                  >',
        '                    {/* Rubato: slide left to remove the project (project-list-edits.mjs). */}',
        '                    <ProjectSwipeRow',
        '                      projectKey={scope.key}',
        '                      title={scope.title}',
        '                      enabled={reservedDestinationProject === null}',
        '                      onRemove={() => removeProject({ title: scope.title, projects: scope.projects })}',
        '                    >',
        '                    <Pressable',
      ].join('\n'),
      'replace',
    ],
    [
      iosRowEnd,
      [
        '                    </Pressable>',
        '                    </ProjectSwipeRow>',
        '                  </View>',
        '                );',
        '              })}',
      ].join('\n'),
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/SettingsProjectOverviewRouteScreen.tsx': [
    ['import { projectEnvironment } from "../../state/projects";\n',
      'import { projectEnvironment } from "../../state/projects";\n'
        + 'import { SettingsProjectList } from "../rubato-projects/SettingsProjectList";\n',
      'replace'],
    [
      [
        '        {selectedProjectKey === null ? (',
        '          <Text className="px-2 text-base text-foreground-muted">',
        '            <T>Choose a project with the filter above to manage its name, checkouts and removal.</T>',
        '          </Text>',
        '        ) : !group || members.length === 0 ? (',
      ].join('\n'),
      [
        '        {/* Rubato: the page is the project list until one is chosen (project-list-edits.mjs). */}',
        '        {selectedProjectKey !== null ? (',
        '          <SettingsSection>',
        '            <SettingsActionRow icon="chevron.left" label={gt`All projects`} onPress={() => selectProject(null)} />',
        '          </SettingsSection>',
        '        ) : null}',
        '        {selectedProjectKey === null ? (',
        '          <SettingsProjectList environmentIds={selectedEnvironmentIds} onOpenProject={selectProject} />',
        '        ) : !group || members.length === 0 ? (',
      ].join('\n'),
      'replace',
    ],
  ],
};
