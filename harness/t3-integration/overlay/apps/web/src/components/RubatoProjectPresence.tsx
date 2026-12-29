import { ArrowRightToLineIcon, CircleAlertIcon, CloudOffIcon, MonitorIcon, MonitorCheckIcon, MonitorSmartphoneIcon, RefreshCwIcon } from "lucide-react";
import { useClientSettings } from "../hooks/useSettings";
import { machineId, machineLabel, machineOptions, visibleMachines } from "../lib/rubatoMachines";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { SettingsGroup } from "./settings/SettingsGroup";
import { openWorkLocations, projectPresence, useWorkActivity, visibleWorkActivity } from "../lib/rubatoWorkLocation";
import { uiText } from "../rubatoI18n";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useEnvironments } from "../state/environments";

const states = {
  single: [MonitorIcon, "One device"],
  multiple: [MonitorSmartphoneIcon, "On both devices"],
  synced: [MonitorCheckIcon, "Synced"],
  moving: [ArrowRightToLineIcon, "Moving…"],
  syncing: [RefreshCwIcon, "Syncing…"],
  offline: [CloudOffIcon, "Offline"],
  blocked: [CircleAlertIcon, "Sync paused"],
} as const;

export function ConnectedProjectMachines() {
  const { environments } = useEnvironments();
  const devices = machineOptions(environments.filter(env => env.connection.phase === "connected"), environments);
  if (devices.length < 2) return null;
  return (
    <section className="space-y-2">
      <h2 className="px-4 text-sm font-medium">Connected devices</h2>
      <SettingsGroup>{devices.map(env => (
        <div key={env.environmentId} className="flex items-center gap-2.5 px-4 py-2.5 text-sm">
          <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(env.serverConfig)} className="size-4 shrink-0" />
          <span className="truncate" translate="no">{env.label}</span>
        </div>
      ))}</SettingsGroup>
    </section>
  );
}

export function ProjectPresenceIcon({ state, devices, detailed = false, linked = false }: {
  state: ReturnType<typeof projectPresence>; devices: readonly string[]; detailed?: boolean; linked?: boolean;
}) {
  const [Icon, caption] = !linked && state === "blocked" && devices.length > 1 ? states.multiple : states[state];
  const label = uiText(caption);
  const names = devices.join(" · ");
  const title = `${label}${names ? ` · ${names}` : ""}`;
  return (
    <span role="img" title={title} aria-label={title} data-rubato-presence={state}
      className="inline-flex min-w-0 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className={`size-4 shrink-0 ${
        linked && state === "blocked" ? "text-warning" : state === "synced" ? "text-success" :
        state === "syncing" ? "text-primary motion-safe:animate-spin" : state === "moving" ? "text-primary" : ""
      }`} />
      {detailed && <span className="hidden max-w-32 truncate sm:block" translate="no">
        {state === "single" && names ? names : label}
      </span>}
    </span>
  );
}

export function RubatoProjectPresence({ group, manage = false }: {
  group: SidebarProjectSnapshot; manage?: boolean;
}) {
  const { environments } = useEnvironments();
  const link = useClientSettings(s => s.rubatoWorkLocations.find(item => item.key === group.projectKey));
  const paused = useClientSettings(s => s.rubatoPausedWorkSync.includes(group.projectKey));
  const activity = useWorkActivity(s => visibleWorkActivity(s[group.projectKey], !!link?.syncFiles && !paused));
  if (!link && !activity && visibleMachines(environments).length < 2) return null;
  const refs = link?.members ?? group.memberProjectRefs;
  const devices = new Map<string, string>();
  let online = true;
  for (const ref of refs) {
    const env = environments.find(e => e.environmentId === ref.environmentId);
    if (env?.connection.phase !== "connected") online = false;
    if (env) devices.set(machineId(env, environments), machineLabel(env, environments));
  }
  const icon = <ProjectPresenceIcon devices={[...devices.values()]} detailed={manage} linked={!!link}
    state={projectPresence([...devices.keys()], online, activity)} />;
  return manage ? (
    <button type="button" className="flex h-6 shrink-0 items-center rounded-md px-1.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${uiText("Work location")} · ${group.displayName}`}
      onClick={() => openWorkLocations({ environmentId: group.environmentId, projectId: group.id })}>{icon}</button>
  ) : icon;
}
