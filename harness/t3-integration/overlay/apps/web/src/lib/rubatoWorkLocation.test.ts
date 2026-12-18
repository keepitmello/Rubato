import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, SourceControlProviderKind, ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { buildProjectGroups, deriveLogicalProjectKeyFromSettings, locationRef, saveWorkLocations, selectProjectGroupingSettings, workLocationTarget } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject, EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { selectHomeThreads } from "../components/sidebar/rubatoProjectRail.logic";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { m } from "../i18n/messages";

const project = (machine: string, id: string, git: boolean) => ({
  environmentId: EnvironmentId.make(machine), id: ProjectId.make(id), title: "Book",
  workspaceRoot: `/${machine}/${id}`, archivedAt: null, createdAt: "2026-10-10", updatedAt: "2026-10-11",
  repositoryIdentity: git ? {
    canonicalKey: "github.com/example/book", locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/example/book.git" },
    provider: SourceControlProviderKind.make("github"), owner: "example", name: "book", displayName: "Book",
  } : null,
}) as EnvironmentProject;

function thread(p: EnvironmentProject, id: string) {
  return { ...locationRef(p), id, createdAt: "2026-10-11", archivedAt: null,
    lineage: { relationshipToParent: null, parentThreadId: null }, runtime: null, latestRun: null,
    settledOverride: null, snoozedAt: null, snoozedUntil: null, pinnedAt: null,
  } as unknown as EnvironmentThreadShell;
}

describe.each([true, false])("work location links with Git detection: %s", (git) => {
  it("keeps old history after restart and loss of repository identity, not an unrelated namesake", () => {
    const source = project("mac", "same", git);
    const target = project("wsl", "same", git);
    const unrelated = project("wsl", "other", false);
    const key = deriveLogicalProjectKeyFromSettings(source, DEFAULT_CLIENT_SETTINGS);
    const raw = { rubatoWorkLocations: saveWorkLocations([], key, locationRef(source), locationRef(target)) };
    const client = Schema.decodeUnknownSync(ClientSettingsSchema)(JSON.parse(JSON.stringify(raw)));
    const settings = selectProjectGroupingSettings(client);
    const missing = { ...source, repositoryIdentity: null };
    const projects = [target, missing, unrelated];
    const groups = buildSidebarProjectSnapshots({ projects, primaryEnvironmentId: source.environmentId, settings,
      resolveEnvironmentLabel: () => "Same label", groupScratchProjects: true }, m);
    expect(groups).toHaveLength(2);
    const group = groups.find((g) => g.projectKey === key)!;
    expect(group.memberProjectRefs).toEqual([locationRef(target), locationRef(source)]);
    const threads = [thread(source, "original"), thread(target, "remote"), thread(unrelated, "other")];
    expect(selectHomeThreads({ threads, group }).map((t) => t.id).sort()).toEqual(["original", "remote"]);
    expect(workLocationTarget(settings.rubatoWorkLocations, missing, projects)).toBe(target);
    expect(workLocationTarget(settings.rubatoWorkLocations, missing, [unrelated, missing])).toBeNull();
    expect(buildProjectGroups({ projects: [missing], settings: DEFAULT_CLIENT_SETTINGS })).toHaveLength(1);
    expect(workLocationTarget([], missing, projects)).toBe(missing);
    const newer = { ...missing, id: ProjectId.make("replacement"), updatedAt: "2026-10-15" };
    const duplicateGroups = buildProjectGroups({ projects: [...projects, newer], settings });
    expect(duplicateGroups).toHaveLength(2);
    const duplicate = duplicateGroups.find((group) => group.key === key)!;
    expect(duplicate.memberProjectRefs).toEqual([locationRef(target), locationRef(source), locationRef(newer)]);
    expect(workLocationTarget(settings.rubatoWorkLocations, duplicate.representative, projects)).toBe(target);
  });
});
