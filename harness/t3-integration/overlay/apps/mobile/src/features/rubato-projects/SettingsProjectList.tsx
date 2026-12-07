// Settings > Projects before a project is chosen (project-list-edits.mjs). T3 showed one line
// asking to pick a project from the header filter, which read as an empty page. The page is the
// list now, as on the Mac: a row opens that project's settings, a swipe removes it, and Add
// project ends the list. The order is Choose project's, most recent work first.
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { StyleSheet, View } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useProjects, useServerConfigs, useThreadShells } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { buildHomeProjectScopes, sortHomeProjectScopes } from "../home/homeThreadList";
import { SettingsSection } from "../settings/components/SettingsSection";
import { listedProjectScopes } from "./projectListModel";
import { ProjectSwipeRow } from "./ProjectSwipeRow";
import { useRemoveProject } from "./useRemoveProject";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };

export function SettingsProjectList(props: {
  readonly environmentIds: ReadonlySet<EnvironmentId>;
  readonly onOpenProject: (projectKey: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const projects = useProjects();
  const threads = useThreadShells();
  const serverConfigs = useServerConfigs();
  const grouping = useMobileProjectGroupingSettings();
  const removeProject = useRemoveProject();
  const scopes = listedProjectScopes(
    sortHomeProjectScopes({
      scopes: buildHomeProjectScopes(
        {
          projects: projects.filter((project) => props.environmentIds.has(project.environmentId)),
          environmentId: null,
          projectGroupingMode: grouping.sidebarProjectGroupingMode,
        },
        messages,
      ),
      threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    }),
    (project) => serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot,
  );

  return (
    <SettingsSection title={gt`Projects`}>
      {scopes.length === 0 ? (
        <Text className="px-4 py-3 text-sm text-foreground-muted">{gt`No projects found`}</Text>
      ) : null}
      {scopes.map((scope, index) => {
        const representative = scope.representative;
        return (
          <View key={scope.key} className="border-border-subtle" style={index > 0 ? HAIRLINE_TOP : undefined}>
            <ProjectSwipeRow
              projectKey={scope.key}
              title={scope.title}
              onRemove={() => removeProject({ title: scope.title, projects: scope.projects })}
            >
              <ListActionRow
                label={scope.title}
                description={
                  scope.projects.length > 1
                    ? gt`${plural({ count: scope.projects.length }, { other: part`${{ count: scope.projects.length }} workspaces` })}`
                    : representative.workspaceRoot
                }
                leading={
                  <ProjectFavicon
                    environmentId={representative.environmentId}
                    faviconPath={representative.faviconPath}
                    projectIcon={representative.projectIcon}
                    size={20}
                    projectTitle={representative.title}
                    workspaceRoot={representative.workspaceRoot}
                    fallbackProjects={groupIconFallbacks(scope.projects, representative)}
                  />
                }
                onPress={() => props.onOpenProject(scope.key)}
              />
            </ProjectSwipeRow>
          </View>
        );
      })}
      <View className="border-border-subtle" style={HAIRLINE_TOP}>
        <ListActionRow icon="plus" label={gt`Add project`} onPress={() => navigation.navigate("AddProject")} />
      </View>
    </SettingsSection>
  );
}
