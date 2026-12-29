const projects = 'apps/mobile/src/features/rubato-projects';
export const linkedEnvironmentOverlays = [
  'RubatoLinkedEnvironmentsHost.tsx', 'linkedPairing.ts', 'linkedPairing.test.ts', 'mobilePairing.ts',
  'confirmWorkLocation.ts', 'mobileWorkLocations.ts', 'mobileWorkLocations.test.ts', 'useDesktopWorkLocations.ts',
].map(file => `${projects}/${file}`);

export const linkedEnvironmentEdits = {
  'apps/mobile/src/state/new-thread-project.ts': [
    ['import { appAtomRegistry } from "./atom-registry";\n', 'import { mobileWorkTarget, workLocationsAtom } from "../features/rubato-projects/mobileWorkLocations";\n'],
    ['  return resolveNewThreadProject({', `  const preferred = mobileWorkTarget(appAtomRegistry.get(workLocationsAtom), project, appAtomRegistry.get(environmentProjects.projectsAtom), connectedIds);
  if (preferred !== undefined) return preferred ?? project;
`],
  ],
  'apps/mobile/src/features/threads/new-task-flow-provider.tsx': [
    ['import { useNewTaskProjectDefaults } from "./use-new-task-project-defaults";\n',
      'import { mobileWorkTarget, workLocationsAtom } from "../rubato-projects/mobileWorkLocations";\n'],
    ['  readonly setProject: (project: EnvironmentProject, group?: ThreadGroup) => void;',
      '  readonly setProject: (project: EnvironmentProject, group?: ThreadGroup, exact?: boolean) => void;', 'replace'],
    ['  const setProject = (project: EnvironmentProject, group?: ThreadGroup) => {',
      `  const setProject = (source: EnvironmentProject, group?: ThreadGroup, exact = false) => {
    const connected = connectedEnvironments.filter(e => e.connectionState === "connected").map(e => e.environmentId);
    const project = exact ? source : mobileWorkTarget(appAtomRegistry.get(workLocationsAtom), source, projects, connected) ?? source;`, 'replace'],
  ],
  'apps/mobile/src/features/threads/NewTaskDraftScreen.tsx': [
    ['            setProject(directProject, props.group);', '            setProject(directProject, props.group, true);', 'replace'],
    // A share is reserved to its route project; importing into a different checkout stays blocked.
    ['if (showsDirectProject) return;\n        setProject(directProject, props.group);',
      'if (showsDirectProject) return;\n        setProject(directProject, props.group, Boolean(props.incomingShareId));', 'replace'],
    ['import { readNewThreadProject } from "../../state/new-thread-project";\n',
      'import { useConfirmWorkLocation } from "../rubato-projects/confirmWorkLocation";\n'],
    ['  const lastInitialProjectRefRef = useRef(props.initialProjectRef);',
      '  const confirmWorkLocation = useConfirmWorkLocation();\n'],
    ['    const message = flow.buildPendingTaskMessage(creationMetadata, {',
      '    if (!props.draftId && !props.initialProjectRef?.branch && !await confirmWorkLocation(selectedProject, selectedEnvironmentLabel)) return null;\n'],
  ],
  'apps/mobile/src/state/linkedThread.ts': [
    ['import { buildPairingUrl } from "../features/connection/pairing";\n',
      'import { mobilePairing } from "../features/rubato-projects/mobilePairing";\n'],
    // A thread handoff can also call this hook automatically. After removal
    // require a manual code there; the Settings Connect action is explicit.
    ['        if (!mayPair) return null;',
      '        if (!mayPair || (mode === "thread" && mobilePairing.isRemoved(target.environmentId))) return null;', 'replace'],
    ['useConnectLinkedEnvironment(target: LinkedThreadTarget)',
      'useConnectLinkedEnvironment<T extends Pick<LinkedThreadTarget, "viaEnvironmentId" | "environmentId" | "label">>(target: T, mode: "thread" | "discovery" = "thread")', 'replace'],
    ['if (outcome.type === "manual")', 'if (mode === "thread" && outcome.type === "manual")', 'replace'],
  ],
  'apps/mobile/src/features/connection/useConnectionController.ts': [
    ['import { useMemo } from "react";\n', 'import { mobilePairing } from "../rubato-projects/mobilePairing";\n'],
    ['    removeEnvironmentMutation(environmentId);', '    { mobilePairing.removed(environmentId); return removeEnvironmentMutation(environmentId); }', 'replace'],
  ],
  'apps/mobile/src/features/settings/SettingsEnvironmentsRouteScreen.tsx': [
    ['import { LocalEnvironmentList } from "../connection/LocalEnvironmentList";\n',
      'import { LinkedEnvironmentsSection } from "../connection/LinkedEnvironmentsSection";\n'],
    ['        <PullRequestRoutingSettings />', `        {connectedEnvironments.map((env) => env.connectionState === "connected" &&
          <LinkedEnvironmentsSection key={env.environmentId} environmentId={env.environmentId} environmentLabel={env.environmentLabel} unpairedOnly />)}
        <PullRequestRoutingSettings />`, 'replace'],
  ],
  'apps/mobile/src/features/connection/LinkedEnvironmentsSection.tsx': [
    ['import { RegistryContext } from "@effect/atom-react";\n',
      'import { ConnectLinkedPeer } from "../rubato-projects/RubatoLinkedEnvironmentsHost";\nimport { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";\n'],
    ['  readonly environmentLabel: string;\n', '  readonly unpairedOnly?: boolean;\n'],
    ['  const gt = useGT();\n', '  const paired = useSavedEnvironmentLabels();\n'],
    ['  const now = DateTime.makeUnsafe(nowMs);\n',
      '  const visible = links.data.links.filter((link) => !props.unpairedOnly || !paired.has(link.environmentId));\n  if (!visible.length) return null;\n'],
    ['{links.data.links.map((link)', '{visible.map((link)', 'replace'],
    ['            </View>\n          );',
      '              {!paired.has(link.environmentId) && <ConnectLinkedPeer via={props.environmentId} link={link} />}\n'],
  ],
};
