export const machineOverlays = ['apps/web/src/lib/rubatoMachines.ts', 'apps/web/src/lib/rubatoMachines.test.ts'];
const use = (names) => `import { ${names} } from "~/lib/rubatoMachines";\n`;
const rep = (before, after) => [before, after, 'replace'];
export const machineEdits = {
  // Both children already receive this non-secret random install id for usage accounting.
  // Advertise it only on managed Windows/WSL, not on unrelated servers inheriting the shell.
  'packages/contracts/src/environment.ts': [
    ['  serverVersion: TrimmedNonEmptyString,', `  desktopHostScope: Schema.optionalKey(TrimmedNonEmptyString),
  wslDistro: Schema.optionalKey(TrimmedNonEmptyString),
`],
  ],
  'apps/server/src/environment/ServerEnvironment.ts': [
    ['export class ServerEnvironmentIdPersistenceError', `export function desktopMachineIdentity(
  mode: string, platform: string, env: Readonly<Record<string, string | undefined>>, windowsDrivePaths: boolean,
) {
  const scope = env.T3CODE_DESKTOP_HOST_SCOPE?.trim();
  if (mode !== "desktop" || !scope || !/^[0-9a-f]{32}$/.test(scope)) return {};
  const distro = platform === "linux" ? env.WSL_DISTRO_NAME?.trim() : undefined;
  if (platform !== "win32" && !(platform === "linux" && (distro || windowsDrivePaths))) return {};
  return { desktopHostScope: scope, ...(distro ? { wslDistro: distro } : {}) };
}

`],
    ['    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,', '    ...desktopMachineIdentity(serverConfig.mode, hostPlatform, yield* HostProcess.Environment, windowsDrivePaths),\n'],
  ],
  'apps/server/src/environment/ServerEnvironment.test.ts': [
    ['const layerServerEnvironment = ', `it("pairs only managed Windows and WSL servers by their non-secret desktop host scope", () => {
  const scope = "ab".repeat(16);
  const env = { T3CODE_DESKTOP_HOST_SCOPE: scope, WSL_DISTRO_NAME: "Ubuntu" };
  const identity = ServerEnvironment.desktopMachineIdentity;
  expect(identity("desktop", "win32", env, true)).toEqual({ desktopHostScope: scope });
  expect(identity("desktop", "linux", env, false)).toEqual({ desktopHostScope: scope, wslDistro: "Ubuntu" });
  expect(identity("web", "linux", env, true)).toEqual({});
  expect(identity("desktop", "darwin", env, false)).toEqual({});
  expect(identity("desktop", "win32", { T3CODE_DESKTOP_HOST_SCOPE: "invalid" }, true)).toEqual({});
  expect(identity("desktop", "linux", { T3CODE_DESKTOP_HOST_SCOPE: scope }, false)).toEqual({});
});

`],
  ],
  'packages/client-runtime/src/environmentsMap.test.ts': [
    ['const connectMachine = ', `it("draws links to WSL on the Windows node but keeps the actual linked endpoint", () => {
  const graph = buildFleetGraph({ clientLabel: "Client", now,
    environments: [environment("mac", [link("wsl")]), environment("win")],
    displayedEndpoint: new Map([[id("wsl"), id("win")]]),
  });
  expect(graph.nodes.map((entry) => entry.id)).not.toContain(node("wsl"));
  expect(graph.edges.find((edge) => edge.kind === "link")).toMatchObject({
    from: node("mac"), to: node("win"), link: { environmentId: id("wsl") },
  });
});

`],
  ],
  'apps/web/src/state/environments.ts': [
    ['import { useAtomValue }', use('machineLabel')],
    rep('  return useAtomValue(environmentSummaries.identitiesAtom);', `  const identities = useAtomValue(environmentSummaries.identitiesAtom);
  const { environments } = useEnvironments();
  return identities.map((identity) => {
    const env = environments.find((item) => item.environmentId === identity.environmentId);
    return env ? { ...identity, label: machineLabel(env, environments) } : identity;
  });`),
  ],
  'packages/client-runtime/src/connection/onboarding.ts': [
    rep(
      'const preparePairingRegistration = Effect.fn(\n',
      'export const preparePairingRegistration = Effect.fn(\n',
    ),
  ],
  'apps/web/src/components/CommandPaletteLookups.ts': [
    ['import { isDesktopLocalConnectionTarget }', use('machineLabel')],
    rep('import { usePrimaryEnvironmentId } from "../state/environments";', 'import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";'),
    rep(
      '  const sources = useAtomValue(environmentLocationSourcesAtom);\n',
      `  const { environments } = useEnvironments();
  const sources = useAtomValue(environmentLocationSourcesAtom).map((source) => {
    const env = environments.find((item) => item.environmentId === source.environmentId);
    return env ? { ...source, label: machineLabel(env, environments), isPrimary: source.isLocal } : source;
  });
`,
    ),
  ],
  'apps/web/src/hooks/useLogicalProjectEnvironments.ts': [
    ['import { workLocationLabel }', use('machineId')],
    ['  const pushEnvironment = ', '  const seenMachines = new Set<string>();\n'],
    ['    envs.push({', `    const key = environment ? machineId(environment, environments) : environmentId;
    if (seenMachines.has(key)) return;
    seenMachines.add(key);
`],
    rep('    for (const environment of environments) {', `    for (const environment of environments.toSorted((a, b) =>
      Number(b.environmentId === activeProject.environmentId) - Number(a.environmentId === activeProject.environmentId))) {`),
  ],
  'apps/web/src/hooks/useAddProjectTargets.ts': [
    ['import { canCreateProjectInEnvironment }', use('machineId, machineLabel, visibleMachines')],
    rep('  return environments\n    .filter(', `  const occupied = new Set(environments.filter((env) => hasProject.has(env.environmentId))
    .map((env) => machineId(env, environments)));
  return visibleMachines(environments.filter(`),
    rep('!hasProject.has(environment.environmentId)', '!occupied.has(machineId(environment, environments))'),
    rep('    )\n    .map((environment)', '    ), environments)\n    .map((environment)'),
    rep('label: environment.label,', 'label: machineLabel(environment, environments),'),
  ],
  'apps/web/src/components/CommandPalette.tsx': [
    ['import { desktopLocalBackendId }', use('machineLabel, routeMachine, visibleMachines')],
    rep('  const addProjectEnvironmentOptions = (() => {', '  const backendOptions = (() => {'),
    rep('              runtimeLabel: environment.label,', '              runtimeLabel: machineLabel(environment, environments),'),
    ['  const defaultAddProjectEnvironmentId =', `  const machineIds = new Set(visibleMachines(environments).map((env) => env.environmentId));
  const addProjectEnvironmentOptions = backendOptions.filter((option) => machineIds.has(option.environmentId));
`],
    rep('  const wslAddProjectEnvironmentOption =\n    addProjectEnvironmentOptions', '  const wslAddProjectEnvironmentOption =\n    backendOptions'),
    rep('  const browseEnvironmentId =\n    workspaceFolder?.thread.environmentId ??\n    addProjectEnvironmentId ??\n    defaultAddProjectEnvironmentId;', `  const selectedId = workspaceFolder?.thread.environmentId ?? addProjectEnvironmentId ?? defaultAddProjectEnvironmentId;
  const selectedMachine = environments.find((env) => env.environmentId === selectedId);
  const routeFolder = selectedMachine && !workspaceFolder && !addProjectCloneFlow && !newProjectFlow;
  const routed = routeFolder ? routeMachine(selectedMachine, environments, query) : selectedMachine;
  const browseEnvironmentId = routed?.environmentId ?? selectedId;
  const routedQuery = routeFolder && routed ? parseWslUncPath(query)?.linuxPath ?? query : query;`),
    rep('getFilesystemBrowsePath(query, browseEnvironmentPlatform, canBrowsePaths)', 'getFilesystemBrowsePath(routedQuery, browseEnvironmentPlatform, canBrowsePaths)'),
    rep('    browseAccess.canReadFiles && hasBrowseTarget', '    routed && browseAccess.canReadFiles && hasBrowseTarget'),
    ['    hasBrowseTarget && !browseAccess.isPending && !browseAccess.canReadFiles', '    routeFolder && !routed ? gt`Environment unavailable` :\n'],
    ['    // The trimmed path would name the folder', `    const requested = environments.find((env) => env.environmentId === input.environmentId);
    const target = requested && routeMachine(requested, environments, input.rawCwd);
    if (!target) {
      toastManager.add(stackedThreadToast({ type: "error", title: gt\`Environment unavailable\` }));
      return;
    }
    input = {
      ...input, environmentId: target.environmentId,
      rawCwd: parseWslUncPath(input.rawCwd)?.linuxPath ?? input.rawCwd,
      ...(target.environmentId === input.environmentId ? {} : {
        platform: getEnvironmentBrowsePlatform(target.serverConfig?.environment.platform.os),
        currentProjectCwd: getBrowseCwdForEnvironment(target.environmentId),
      }),
    };
`],
    rep('    return group ? handleNewThread(projectRef, { group }) : handleNewThread(projectRef);', '    return handleNewThread(projectRef, { ...(group ? { group } : {}), exactLocation: true });'),
    rep('  const canSubmitBrowsePath =\n    isBrowsing &&', '  const canSubmitBrowsePath =\n    !!routed && isBrowsing &&'),
  ],
  'apps/web/src/hooks/useOpenLocalWorkspace.ts': [
    rep('import { readEnvironment, useEnvironmentConnectedWithConfig } from "../state/environments";', `import { readEnvironment, useEnvironmentConnectedWithConfig, useEnvironments } from "../state/environments";
import { routeMachine } from "../lib/rubatoMachines";
import { parseWslUncPath } from "../wslPaths";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentShell } from "../state/shell";`),
    ['  const localEnvironmentId = ', '  const { environments } = useEnvironments();\n'],
    rep(`  const open = (request: DesktopAppActivationRequest) =>
    handleDesktopAppActivationRequest(request, {`, `  const open = (request: DesktopAppActivationRequest) => {
    const localEnvironment = localEnvironmentId !== null ? readEnvironment(localEnvironmentId) : null;
    const target = localEnvironment && routeMachine(localEnvironment, environments, request.workspaceRoot);
    const unc = parseWslUncPath(request.workspaceRoot);
    return handleDesktopAppActivationRequest(unc && target ? {
      ...request, platform: "linux", workspaceRoot: unc.linuxPath,
    } : request, {`),
    rep('        if (localEnvironmentId === null) return null;\n        const localEnvironment = readEnvironment(localEnvironmentId);\n', ''),
    rep(`          localEnvironment?.connection.phase !== "connected" ||
          localEnvironment.serverConfig === null`, `          !target?.serverConfig || !appAtomRegistry.get(environmentShell.hasSnapshotAtom(target.environmentId))`),
    rep('environmentId: localEnvironment.environmentId,\n          platform: localEnvironment.serverConfig.environment.platform.os,', 'environmentId: target.environmentId,\n          platform: target.serverConfig.environment.platform.os,'),
    ['\n  return { ready, open };', '  };\n'],
  ],

  'apps/web/src/components/settings/ConnectionsSettings.tsx': [
    ['import { orderPinnedEnvironmentsFirst }', use('machineOptions')],
    rep('  const listedEnvironments = savedEnvironments.filter(\n    (environment) => !isDesktopLocalConnectionTarget(environment.entry.target),\n  );', `  const listedEnvironments = machineOptions(savedEnvironments.filter(
    (environment) => !isDesktopLocalConnectionTarget(environment.entry.target),
  ), environments);`),
    rep('  const loadBalancingEnvironments = orderPinnedEnvironmentsFirst(\n    [', '  const loadBalancingEnvironments = orderPinnedEnvironmentsFirst(\n    machineOptions(['),
    rep('    ].filter((environment) => environment.connection.phase !== "unsupported"),', '    ].filter((environment) => environment.connection.phase !== "unsupported"), environments),'),
  ],
  'apps/web/src/components/settings/EnvironmentsMap.tsx': [
    ['import { preparedConnectionsAtom,', use('machineId, machineOptions')],
    ['    environments: inputs,', `    displayedEndpoint: new Map(catalog.map((entry) => {
      const key = machineId(entry, catalog);
      const shown = environments.find((env) => machineId(env, catalog) === key);
      return [entry.environmentId, shown?.environmentId ?? entry.environmentId] as const;
    })),
`],
    rep('  const { environments } = useEnvironments();', `  const { environments: catalog } = useEnvironments();
  const environments = machineOptions(catalog);`),
    rep('    connect,\n  });\n  const machineById', `    connect,
  }).filter((item) => !catalog.some((env) => env.environmentId === item.environmentId) ||
    environments.some((env) => env.environmentId === item.environmentId));
  const machineById`),
  ],
  'apps/web/src/state/peerLinks.ts': [
    ['import { useEnvironmentIdentities, useEnvironmentLabel, useEnvironments }', use('machineOptions')],
    rep('  return supported.filter((environment) => readable.has(environment.environmentId));', '  return machineOptions(supported.filter((environment) => readable.has(environment.environmentId)), environments);'),
    rep('  return linkableMachines({\n    environments,', `  const choices = machineOptions(environments, environments, environmentId);
  return linkableMachines({
    environments: choices,`),
    rep('    connect: discovery.environments,\n  });\n}', `    connect: discovery.environments,
  }).filter((item) => !environments.some((env) => env.environmentId === item.environmentId) ||
    choices.some((env) => env.environmentId === item.environmentId));
}`),
  ],
  'apps/web/src/components/settings/LinkedEnvironmentsSettings.tsx': [
    ['import { useEnvironments }', use('visibleMachines')],
    rep('useEnvironments().environments.length - 1', 'visibleMachines(useEnvironments().environments).length - 1'),
  ],
  'apps/web/src/components/settings/useAccessEnvironment.ts': [
    ['import { useEnvironments,', use('machineOptions')],
    rep('  const candidates = environments.filter(', '  const candidates = machineOptions(environments.filter('),
    rep('      environment.entry.enabled,\n  );', '      environment.entry.enabled,\n  ), environments, requested);'),
  ],
  'apps/web/src/components/settings/settingsScopeAxis.ts': [
    ['import { fileDisplayName }', use('machineId')],
    ['export function settingsScopeEnvironmentAddress', `function displayedEnvironment(env: ScopeEnvironment, all: readonly ScopeEnvironment[]) {
  const id = machineId(env, all);
  return all.find((other) => other.environmentId === id) ?? env;
}

`],
    ['  const duplicates = environments.filter(', '  environment = displayedEnvironment(environment, environments);\n'],
    rep('      other.environmentId !== environment.environmentId && other.label === environment.label,', '      machineId(other, environments) !== environment.environmentId && other.label === environment.label,'),
    rep('    const environment = environments.find((entry) => entry.environmentId === member.environmentId);', '    const endpoint = environments.find((entry) => entry.environmentId === member.environmentId);\n    const environment = endpoint && displayedEnvironment(endpoint, environments);'),
  ],
  'apps/web/src/components/settings/SettingsScopeSentence.tsx': [
    ['import { useEnvironments,', use('machineOptions')],
    rep('  const options = memberEnvironmentIds', '  const options = machineOptions(memberEnvironmentIds'),
    rep('    : environments;\n  return (\n    <ScopeMenu', '    : environments, environments, environmentValue);\n  return (\n    <ScopeMenu'),
    rep('settingsScopeEnvironmentLabel(selected, environments)', 'settingsScopeEnvironmentLabel(options.find((env) => env.environmentId === selected.environmentId) ?? selected, options)'),
    rep('settingsScopeEnvironmentLabels(environment, environments)', 'settingsScopeEnvironmentLabels(environment, options)'),
    rep('              environments.length <= 1', '              options.length <= 1'),
  ],
  'apps/web/src/components/settings/SettingsScopeNotice.tsx': [
    ['import { useEnvironments,', use('machineOptions')],
    rep('          ? environments\n              .filter(', '          ? machineOptions(environments\n              .filter('),
    rep('              )\n              .map((entry) => {', '              ), environments, search.machine)\n              .map((entry) => {'),
  ],
  'apps/web/src/components/settings/useSettingsProjectGroups.ts': [
    ['import { useEnvironments,', use('machineLabel')],
    rep('[entry.environmentId, entry.label]', '[entry.environmentId, machineLabel(entry, environments)]'),
  ],
  'apps/web/src/components/BranchToolbar.tsx': [
    ['import { hasWorkLocation, openWorkLocations }', use('visibleMachines')],
    rep('(environments.length > 1 || hasLink)', '(visibleMachines(environments).length > 1 || hasLink)'),
  ],
  'apps/web/src/components/settings/ProjectSettingsPanel.tsx': [
    ['import { useEnvironmentsWithScope }', use('visibleMachines')],
    rep('(environments.length > 1 || group.memberProjects.length > 1 || hasLink)', '(visibleMachines(environments).length > 1 || hasLink)'),
  ],
  'apps/web/src/components/CommandPalettePortForwardItems.tsx': [
    rep('  const sources = tunnelled.filter((_, index) => localities[index] === "remote");', `  const sources = machineOptions(tunnelled.filter((_, index) => localities[index] === "remote"), environments, input.activeThread?.environmentId);`),
    ['import { useEnvironments }', use('machineOptions')],
  ],
  'apps/web/src/components/workflows/WorkflowsPage.tsx': [
    ['import { useWorkflowEnvironmentIds, useWorkflowsStarting }', use('machineOptions')],
    rep('  const connected = environments.filter((environment) =>\n    workflowIds.includes(environment.environmentId),\n  );', `  const connected = machineOptions(environments.filter((environment) =>
    workflowIds.includes(environment.environmentId),
  ), environments, search.env);`),
  ],
  'apps/web/src/components/chat/useComposerMenuItems.ts': [
    rep('import { useEnvironmentIdentities, useEnvironmentMachines }', use('machineOptions') + 'import { useEnvironments, useEnvironmentMachines }'),
    rep('  const environmentIdentities = useEnvironmentIdentities();', `  const { environments } = useEnvironments();
  const environmentIdentities = machineOptions(environments, environments, environmentId);`),
    rep('    ...identity,\n    machine: environmentMachines.', '    environmentId: identity.environmentId, label: identity.label,\n    machine: environmentMachines.'),
  ],
  'packages/client-runtime/src/environmentsMap.ts': [
    ['  readonly connectMachines?: ReadonlyArray<FleetConnectMachineInput>;', '  readonly displayedEndpoint?: ReadonlyMap<EnvironmentId, EnvironmentId>;\n'],
    rep('      const to = fleetEnvironmentNodeId(link.environmentId);', '      const to = fleetEnvironmentNodeId(input.displayedEndpoint?.get(link.environmentId) ?? link.environmentId);'),
  ],
  'apps/web/src/components/ThreadStatusIndicators.tsx': [
    rep(`import {
  useEnvironmentLabel,
  useEnvironmentMachineKind,
  usePrimaryEnvironmentId,
} from "../state/environments";`, use('machineId, machineLabel') + `import {
  useEnvironment,
  useEnvironmentMachineKind,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";`),
    rep('  const isRemoteThread = thread.environmentId !== primaryEnvironmentId;\n  const remoteEnvLabel = useEnvironmentLabel(isRemoteThread ? thread.environmentId : null);', `  const { environments } = useEnvironments();
  const environment = useEnvironment(thread.environmentId);
  const isRemoteThread = (environment ? machineId(environment, environments) : thread.environmentId) !== primaryEnvironmentId;
  const remoteEnvLabel = environment ? machineLabel(environment, environments) : null;`),
  ],
};
