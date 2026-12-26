// Links live in the desktop client settings, beside the automatic Git grouping rules.
// The server still owns each physical project, thread, launch and credential.
export const workLocationOverlays = [
  'packages/client-runtime/src/state/rubatoWorkLocations.ts',
  'apps/web/src/lib/rubatoWorkLocation.ts',
  'apps/web/src/lib/rubatoWorkLocation.test.ts',
  'apps/web/src/components/RubatoProjectPresence.tsx',
  'apps/web/src/components/RubatoWorkLocations.tsx',
  'apps/web/src/components/RubatoWorkLocations.browser.test.tsx',
];

export const workLocationEdits = {
  'packages/contracts/src/settings.ts': [
    ['export const ClientSettingsSchema = Schema.Struct({',
      'const WorkLocationRef = Schema.Struct({ environmentId: EnvironmentId, projectId: ProjectId });\n\n'],
    ['  sidebarProjectGroupingMode: SidebarProjectGroupingMode.pipe(', `  rubatoWorkLocations: Schema.Array(Schema.Struct({
    key: TrimmedNonEmptyString,
    members: Schema.Array(WorkLocationRef),
    preferred: WorkLocationRef,
    syncFiles: Schema.optionalKey(Schema.Boolean),
  })).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  rubatoPausedWorkSync: Schema.Array(TrimmedNonEmptyString).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
`],
  ],
  'packages/client-runtime/src/state/projectGrouping.ts': [
    ['import type { EnvironmentProject } from "./models.ts";', `import { linkedLocations, locationRef } from "./rubatoWorkLocations.ts";
export * from "./rubatoWorkLocations.ts";
`],
    ['  readonly sidebarProjectGroupingMode: SidebarProjectGroupingMode;',
      '  readonly rubatoWorkLocations?: ClientSettings["rubatoWorkLocations"];\n'],
    ['    sidebarProjectGroupingMode: settings.sidebarProjectGroupingMode,',
      '    rubatoWorkLocations: settings.rubatoWorkLocations,\n'],
    ['  return deriveLogicalProjectKey(project, {', `  const link = !project.isScratch && linkedLocations(settings.rubatoWorkLocations, locationRef(project));
  if (link) return link.key;
`],
    ['    const winner = physicalProjects.reduce((current, candidate) =>', `    // A refreshed projection may contain another record for the same physical
    // checkout. Keep the linked record addressable, retaining every thread ref.
    const linked = settings.rubatoWorkLocations?.length ? physicalProjects.filter((project) =>
      !project.isScratch && linkedLocations(settings.rubatoWorkLocations, locationRef(project))) : [];
    const winner = (linked.length ? linked : physicalProjects).reduce((current, candidate) =>`, 'replace'],
    ['    const logicalKey = deriveLogicalProjectKey(identitySource, {',
      '    const logicalKey = (linked.length ? linkedLocations(settings.rubatoWorkLocations, locationRef(winner))?.key : undefined) ?? deriveLogicalProjectKey(identitySource, {', 'replace'],
  ],
  'apps/web/src/hooks/useHandleNewThread.ts': [
    ['import { newDraftId, newThreadId }', 'import { newWorkProject } from "../lib/rubatoWorkLocation";\n'],
    ['      replace?: boolean;', '      exactLocation?: boolean;\n'],
    ['          currentRouteTarget.draftId === emptyStoredDraftThread.draftId;',
      `          currentRouteTarget.draftId === emptyStoredDraftThread.draftId &&
          emptyStoredDraftThread.environmentId === projectRef.environmentId;`, 'replace'],
    ['    const projectGroupingSettings = selectProjectGroupingSettings(getClientSettings());', `    const clientSettings = getClientSettings();
    const projectGroupingSettings = selectProjectGroupingSettings(clientSettings);
    const requested = clientSettings.rubatoWorkLocations?.length && projects.find(
      (item) => item.id === projectRef.projectId && item.environmentId === projectRef.environmentId,
    );
    // Branch/worktree requests already address a concrete machine. A project-level request
    // must choose the location before reading models, workspace defaults or sticky state.
    const useDefaultLocation = requested && !options?.exactLocation && !options?.group &&
      options?.branch === undefined && options?.worktreePath === undefined &&
      options?.envMode === undefined && options?.startFromOrigin === undefined;
    if (useDefaultLocation) {
      const target = newWorkProject(clientSettings, requested, projects);
      if (!target) return Promise.resolve(null);
      projectRef = scopeProjectRef(target.environmentId, target.id);
    }`, 'replace'],
  ],
  'apps/web/src/routes/_chat.index.tsx': [
    ['import { useNewThreadHandler }', 'import { useClientSettingsHydrationStatus } from "../hooks/useSettings";\n'],
    ['  const handleNewThread = useNewThreadHandler();', '  const hydration = useClientSettingsHydrationStatus();\n'],
    ['    if (mostRecentProject === null || startedAttemptRef.current === attempt || !isStillOnIndex()) {',
      '    if (hydration !== "ready") return;\n'],
    ['          setStartState((state) => ({ ...state, retryRequest: state.retryRequest + 1 }));',
      '          setStartState((state) => ({ ...state, failed: true }));', 'replace'],
    ['  }, [attempt, handleNewThread, mostRecentProject]);', '  }, [attempt, handleNewThread, mostRecentProject, hydration]);', 'replace'],
    ['    return startState.failed ? (', '    return startState.failed || hydration === "failed" ? (', 'replace'],
  ],
  'apps/web/src/hooks/useOpenLocalWorkspace.ts': [
    ['        return openThread(projectRef);', '        return openThread(projectRef, { exactLocation: true });', 'replace'],
  ],
  'apps/web/src/hooks/useHandleNewThread.test.ts': [
    ['const testState = vi.hoisted(() => {', `const workLink = vi.hoisted(() => ({
  enabled: false, missing: false,
  mac: { environmentId: "environment-primary", projectId: "project-local" },
  wsl: { environmentId: "environment-ssh", projectId: "project-remote" },
}));
`],
    ['vi.mock("@t3tools/client-runtime/state/project-grouping", () => ({',
      `vi.mock(import("@t3tools/client-runtime/state/project-grouping"), async (original) => ({
  ...(await original()),`, 'replace'],
    ['vi.mock("../state/presentation", () => ({', `vi.mock("../state/environments", () => ({
  readEnvironment: (id: string) => ({ connection: {
    phase: testState.connectedEnvironmentIds.includes(id) ? "connected" : "disconnected",
  } }),
}));
`],
    ['  selectProjectGroupingSettings: () => ({}),',
      '  selectProjectGroupingSettings: () => ({ sidebarProjectGroupingMode: "repository" as const, sidebarProjectGroupingOverrides: {} }),', 'replace'],
    ['    readProjects: () => [project],', `    readProjects: () => !workLink.enabled ? [project] : [
      { ...project, id: workLink.mac.projectId, environmentId: workLink.mac.environmentId },
      ...(workLink.missing ? [] : [project]),
    ],`, 'replace'],
    ['vi.mock("./useSettings", () => ({ getClientSettings: () => ({}) }));', `vi.mock("./useSettings", () => ({ getClientSettings: () => ({
  rubatoWorkLocations: workLink.enabled
    ? [{ key: "remote-project", members: [workLink.mac, workLink.wsl], preferred: workLink.wsl }] : [],
}) }));`, 'replace'],
    ['describe("useNewThreadHandler with an invested draft", () => {', `it("routes the new draft to its linked default, honors exact opens, and refuses a missing target", async () => {
  workLink.enabled = true;
  try {
    const start = useNewThreadHandler();
    const write = testState.draftStore.setLogicalProjectDraftThreadId;
    testState.reset(null);
    await start(workLink.mac as never);
    expect(write).toHaveBeenCalledWith("remote-project", workLink.wsl, expect.anything(), expect.anything());
    testState.reset({ draftId: "empty", environmentId: workLink.mac.environmentId, threadId: "thread-empty", promotedTo: null },
      { envMode: "worktree", startFromOrigin: true });
    testState.openEmptyDraft("empty");
    testState.pickModelInDraft();
    await start(workLink.mac as never);
    expect(write).toHaveBeenCalledWith("remote-project", workLink.wsl, "empty", expect.objectContaining({
      envMode: "worktree", runtimeMode: testState.targetSettings.defaultRuntimeMode,
    }));
    expect(testState.draftStore.applyStickyState).toHaveBeenCalledWith("empty");
    testState.reset(null);
    await start(workLink.mac as never, { exactLocation: true });
    expect(write).toHaveBeenCalledWith("remote-project", workLink.mac, expect.anything(), expect.anything());
    testState.reset(null);
    testState.disconnect(workLink.wsl.environmentId);
    expect(await start(workLink.mac as never)).toBeNull();
    expect(write).not.toHaveBeenCalled();
    testState.reset(null);
    workLink.missing = true;
    expect(await start(workLink.mac as never)).toBeNull();
    expect(write).not.toHaveBeenCalled();
  } finally {
    workLink.enabled = false;
    workLink.missing = false;
  }
});

`],
  ],
  'apps/web/src/routes/__root.tsx': [
    ['import { AddProjectToMachineDialogHost }', 'import { RubatoWorkLocationsHost, RubatoWorkLocationCommandRelay } from "../components/RubatoWorkLocations";\n'],
    ['      <AddProjectToMachineDialogHost />', '      <RubatoWorkLocationsHost />\n      <RubatoWorkLocationCommandRelay />\n'],
  ],
  'apps/web/src/components/AddProjectToMachineDialog.tsx': [
    ['    void handleNewThread(targetRef);', '    void handleNewThread(targetRef, { exactLocation: true });', 'replace'],
  ],
  'apps/web/src/components/AddProjectToMachineDialog.browser.test.tsx': [
    // Loading the real hook here waits on the mocked environments and project
    // stores, which also import this dialog. Only the callback is used.
    ['vi.mock(import("../hooks/useHandleNewThread"), async (original) => ({\n  ...(await original()),',
      'vi.mock("../hooks/useHandleNewThread", () => ({', 'replace'],
  ],
  'apps/web/src/lib/moveDraftToProject.ts': [
    ['import { carryFanoutSelections }', `import { newWorkProject } from "./rubatoWorkLocation";
import { readProjects } from "../state/entities";
`],
    ['  const projectRef = scopeProjectRef(project.environmentId, project.id);', `  const target = newWorkProject(getClientSettings(), project, readProjects());
  if (!target) return true; // handled; do not let the caller start a different draft
  project = target;
`],
  ],
  'apps/web/src/components/ChatView.tsx': [
    ['import { MissingWorkspaceWarning }', 'import { hasWorkLocation } from "../lib/rubatoWorkLocation";\n'],
    ['  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch;',
      `  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch &&
    (!activeProjectRef || !hasWorkLocation(settings, activeProjectRef));`, 'replace'],
  ],
  'apps/web/src/components/settings/ProjectSettingsPanel.tsx': [
    ['import { thrownErrorMessage } from "@t3tools/client-runtime/errors";',
      'import { scopeProjectRef } from "@t3tools/client-runtime/environment";\n'],
    ['import { useEnvironmentsWithScope }', 'import { machineId } from "../../lib/rubatoMachines";\n'],
    ['  const selected = groups.find((group) => group.projectKey === projectKey) ?? null;', `  const catalog = useEnvironments().environments;
  const physicalId = (id: EnvironmentId) => {
    const env = catalog.find(entry => entry.environmentId === id);
    return env ? machineId(env, catalog) : id;
  };
`],
    ['        (environmentId === null || member.environmentId === environmentId) &&',
      '        (environmentId === null || physicalId(member.environmentId) === physicalId(environmentId)) &&', 'replace'],
    ['import { useEnvironmentsWithScope }', 'import { hasWorkLocation, openWorkLocations } from "../../lib/rubatoWorkLocation";\n'],
    ['  const { environments } = useEnvironments();', '  const hasLink = useClientSettings((settings) => hasWorkLocation(settings, scopeProjectRef(group.environmentId, group.id)));\n'],
    ['        <SettingsSection id="project-overview" title={gt`Project`} hideTitle>', `        {!group.isScratch && (environments.length > 1 || group.memberProjects.length > 1 || hasLink) && (
          <SettingsSection title="Work location">
            <SettingsRow title="Default for new chats" control={
              <Button variant="outline" size="sm" onClick={() => openWorkLocations(scopeProjectRef(group.environmentId, group.id))}>
                Manage work locations…
              </Button>
            } />
          </SettingsSection>
        )}
`],
  ],
  'apps/web/src/components/settings/useSettingsProjectGroups.ts': [
    ['import { useClientSettings }', 'import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";\n'],
    [`  // Avoid object selector identities that rebuild groups and every settings row on each write.
  const sidebarProjectGroupingMode = useClientSettings(
    (settings) => settings.sidebarProjectGroupingMode,
  );
  const sidebarProjectGroupingOverrides = useClientSettings(
    (settings) => settings.sidebarProjectGroupingOverrides,
  );`, '  const settings = useClientSettings(selectProjectGroupingSettings);', 'replace'],
    ['    settings: { sidebarProjectGroupingMode, sidebarProjectGroupingOverrides },', '    settings,', 'replace'],
  ],
  'apps/web/src/components/CommandPaletteLookups.ts': [
    ['  sidebarProjectGroupingOverrides: settings.sidebarProjectGroupingOverrides,',
      '  rubatoWorkLocations: settings.rubatoWorkLocations,\n'],
    ['    sidebarProjectGroupingOverrides: clientSettings.sidebarProjectGroupingOverrides,',
      '    rubatoWorkLocations: clientSettings.rubatoWorkLocations,\n'],
  ],
  'apps/web/src/hooks/useLogicalProjectEnvironments.ts': [
    ['import { useProjects }', 'import { workLocationLabel } from "../lib/rubatoWorkLocation";\n'],
    ['      label: environment?.label ?? environmentId,',
      '      label: environment ? workLocationLabel(environment, environments) : environmentId,', 'replace'],
    ['    for (const p of allProjects) {', `    // The active checkout and the chosen default beat another checkout of the same repository.
    const preferred = projectGroupingSettings.rubatoWorkLocations?.find((link) => link.key === logicalKey)?.preferred;
    const target = preferred && allProjects.find((p) => p.environmentId === preferred.environmentId && p.id === preferred.projectId);
    for (const p of [activeProject, ...(target ? [target] : []), ...allProjects]) {
      if (p !== activeProject && p.archivedAt != null) continue;`, 'replace'],
  ],
  'apps/web/src/components/BranchToolbar.tsx': [
    ['import { contextMenuSourceOf }', `import { hasWorkLocation, openWorkLocations } from "../lib/rubatoWorkLocation";
import { useClientSettings } from "../hooks/useSettings";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { composerDraftHasUserContent } from "../composerDraftStore";
import { useEnvironments } from "../state/environments";
`],
    ['  onAddToMachine: (environmentId: EnvironmentId) => void;', '  manageLocations: (() => void) | undefined;\n'],
    ['  onAddToMachine,\n}: RunContextSelectorProps)', '  manageLocations,\n'],
    ['(showEnvironmentPicker || addTargets.length > 0);', '(showEnvironmentPicker || addTargets.length > 0 || !!manageLocations);', 'replace'],
    ['              {addTargets.length > 0 ? (', `              {manageLocations && <MenuItem onClick={manageLocations}>Manage work locations…</MenuItem>}
`],
    ['  const cloneTargets = useAddProjectTargets(activeProject, availableEnvironments);', `  const { environments } = useEnvironments();
  const hasLink = useClientSettings((settings) => hasWorkLocation(settings, activeProjectRef));
  const openDraft = useNewThreadHandler();
  const manageLocations = !isServerThread && !envLocked && !activeProject?.isScratch && (environments.length > 1 || hasLink)
    ? () => openWorkLocations(activeProjectRef, (target) => {
        if (!draftId) return;
        const store = useComposerDraftStore.getState();
        const draft = store.getDraftSession(draftId);
        if (!draft || draft.promotedTo || draft.group || composerDraftHasUserContent(store.getComposerDraft(draftId))) return;
        if (draft.environmentId !== environmentId || draft.projectId !== projectId) return;
        if (draft.environmentId !== target.environmentId || draft.projectId !== target.projectId) void openDraft(target);
      }) : undefined;
`],
    ['(availableEnvironments?.length ?? 0) > 1 || addTargets.length > 0;', '(availableEnvironments?.length ?? 0) > 1 || addTargets.length > 0 || !!manageLocations;', 'replace'],
    ['    onAddToMachine,\n  } satisfies RunContextSelectorProps;', '    manageLocations,\n'],
    ['                {...(addTargets.length > 0 ? { onAddToMachine:', '                manageLocations={manageLocations}\n'],
  ],
  'apps/web/src/components/BranchToolbarEnvironmentSelector.browser.test.tsx': [
    ['vi.mock(import("~/state/server"), async () => {', 'vi.mock("~/state/server", async (original) => {', 'replace'],
    ['    primaryServerKeybindingsAtom: Atom.make([', '    ...(await original<Record<string, unknown>>()),\n'],
    [`vi.mock(
  import("~/connection/catalog"),
  () =>
    ({
      environmentCatalog: { setPinned: {} },
    }) as never,
);
`, '', 'replace'],
  ],
  'apps/web/src/components/BranchToolbarEnvironmentSelector.tsx': [
    ['  onAddToMachine?: (() => void) | undefined;', '  manageLocations?: (() => void) | undefined;\n'],
    ['  onAddToMachine,\n}: BranchToolbarEnvironmentSelectorProps)', '  manageLocations,\n'],
    ['const ADD_MACHINE_VALUE =', 'const MANAGE_LOCATIONS = "action:work-locations";\n'],
    ['    ...(onAddToMachine ? [', '    ...(manageLocations ? [{ value: MANAGE_LOCATIONS, label: "Manage work locations…" }] : []),\n'],
    ['(onEnvironmentChange === undefined && onAddToMachine === undefined)',
      '(!manageLocations && onEnvironmentChange === undefined && onAddToMachine === undefined)', 'replace'],
    ['        if (value === ADD_MACHINE_VALUE) {', '        if (value === MANAGE_LOCATIONS) return manageLocations?.();\n'],
    ['          {onAddToMachine ? (', `          {manageLocations && <SelectItem value={MANAGE_LOCATIONS}>Manage work locations…</SelectItem>}
`],
  ],
};
