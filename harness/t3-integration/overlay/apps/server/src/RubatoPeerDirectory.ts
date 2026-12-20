import {
  EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestratorMcpEnvironmentLink,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { McpInvocationScope } from "./mcp/McpInvocationContext.ts";
import { OrchestratorToolkit } from "./mcp/toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./mcp/toolkits/project/tools.ts";
import type { PeerForwarding } from "./peer/PeerForwarding.ts";

const isWorkLocations = Schema.is(Schema.Struct({
  environments: Schema.Array(Schema.Struct({
    environmentId: Schema.String, label: Schema.String, phase: Schema.String,
    machineId: Schema.optional(Schema.String), machineLabel: Schema.optional(Schema.String),
  })),
  projects: Schema.Array(Schema.Struct({ environmentId: Schema.String, projectId: Schema.String })),
  workLocations: Schema.optional(Schema.Unknown),
}));

const invalid = (message: string) => new OrchestratorMcpFailure({ code: "invalid_request", message });
export const isProjectSelectionError = (message: string) =>
  /No project there has|Several projects there have|project has no repository|^The project (?:was )?not found/i.test(message);

// Only translate the bridge's diagnostics, never remote task output or chat text.
export function peerFailureMessage(message: string, environmentId?: string, code?: string) {
  const target = environmentId ? `environmentId: ${JSON.stringify(environmentId)}` : "environmentId";
  if (message.includes("This environment is not linked")) {
    return `${message.split(". t3_")[0]!.replace(/\.$/, "")}. Use a linked environmentId from peer_links, not a saved desktop connection. For a desktop-only work location, use peer_projects.`;
  }
  if (code === "parent_not_active" || message.includes("outside a thread")) {
    return "Delegation needs an active turn in the calling Rubato conversation. Resume that conversation and retry there, or start a conversation directly on the target machine.";
  }
  if (isProjectSelectionError(message)) {
    const reason = message.split(". Pass target.")[0]!.replace(/^Pass target\.projectId: /, "").replace(/\.$/, "");
    return `${reason}. Choose a projectId from peer_projects({${target}}) for peer_delegate. To register an existing folder without syncing memory, use peer_work_location({operation:"create_project", targetEnvironmentId:${environmentId ? JSON.stringify(environmentId) : "environmentId"}, targetWorkspaceRoot:"<absolute path on target>"}).`;
  }
  if (message.includes("already registered to a project")) {
    return `${message} Get its projectId from peer_projects({${target}}) instead of creating it again.`;
  }
  if (code === "provider_unavailable" || code === "model_unavailable" || /orchestrator_capabilities|there uses driver/.test(message)) {
    const reason = message.startsWith("Pass target.model") ? "The remote provider needs a model." : message.split(" orchestrator_capabilities")[0];
    return `${reason} Choose providerInstanceId and model from peer_links or use peer_capabilities({${target}, search:"<model>"}).`;
  }
  const reason = message.replace(/\btarget\.(?=\w)/g, "")
    .replaceAll("delegate_task", "peer_delegate")
    .replaceAll("orchestrator_capabilities", "peer_capabilities")
    .replaceAll("t3_environment_links", "peer_links")
    .replaceAll("t3_project_list", "peer_projects")
    .replaceAll("t3_project_create", 'peer_work_location with operation="create_project"')
    .replaceAll("t3_thread_read", "peer_thread_read")
    .replaceAll("t3_thread_send", "peer_thread_send")
    .replace(/\bt3_\w+\b/g, "the corresponding action in Rubato desktop");
  return code === "capability_denied"
    ? `${reason} Check access in peer_links. Choose a permitted machine or ask its owner to review the link.`
    : reason;
}

export function projectSummary(
  environmentId: EnvironmentId,
  project: { id: string; title: string; workspaceRoot: string; archivedAt?: string | null | undefined },
) {
  return {
    environmentId, projectId: project.id, title: project.title, workspaceRoot: project.workspaceRoot,
    ...(project.archivedAt ? { archived: true } : {}),
  };
}

export function peerDirectory(
  scope: McpInvocationScope,
  forwarding: PeerForwarding["Service"],
  readDesktop: () => Effect.Effect<unknown, OrchestratorMcpFailure>,
) {
  const desktop = Effect.gen(function* () {
    const view = yield* readDesktop();
    if (view !== undefined && !isWorkLocations(view)) {
      return yield* invalid("The desktop returned an invalid work-location list. Reopen the Rubato window and retry peer_projects.");
    }
    // "available" is a saved connection, not a usable server identity.
    const environments = view?.environments.filter((env) => env.phase === "connected") ?? [];
    const connected = new Set(environments.map((env) => env.environmentId));
    return {
      environments,
      projects: view?.projects.filter((p) => connected.has(p.environmentId)) ?? [],
      workLocations: view?.workLocations,
    };
  });

  const listProjects = (environmentId: EnvironmentId, cursor = 0, limit = 20) =>
    forwarding.call(scope, ProjectToolkit.tools.t3_project_list, environmentId, { cursor, limit }).pipe(
      Effect.map(({ projects, nextCursor }) => ({
        projects: projects.map((project) => projectSummary(environmentId, project)), nextCursor,
      })),
    );

  const describe = (link: OrchestratorMcpEnvironmentLink, search?: string) => Effect.gen(function* () {
    const { environmentId, status, access } = link;
    const base = {
      ...link, canDelegate: status === "reachable" && access !== "read-only",
      lastError: link.lastError && peerFailureMessage(link.lastError, environmentId),
    };
    if (status !== "reachable") {
      return {
        ...base, projects: [],
        recovery: status === "expired"
          ? "Pair the machines again in Rubato desktop, then refresh peer_links."
          : "Open Rubato on the target and check its network connection, or choose another reachable peer.",
      };
    }
    // A provider failure must not hide valid project IDs, or vice versa.
    const [page, models] = yield* Effect.all([
      listProjects(environmentId).pipe(Effect.catch((error) => Effect.succeed({
        projects: [], projectsError: peerFailureMessage(error.message, environmentId, error.code),
      }))),
      forwarding.call(scope, OrchestratorToolkit.tools.orchestrator_capabilities, environmentId,
        search ? { search } : {}).pipe(
        Effect.map(({ providers }) => ({
          providers: providers.filter((p) => p.canRunChildTask).map((p) => ({
            providerInstanceId: p.providerInstanceId, driverKind: p.driverKind,
            models: p.models.map((model) => model.id),
            ...(p.omittedModels ? { omittedModels: p.omittedModels } : {}),
          })),
        })),
        Effect.catch((error) => Effect.succeed({
          modelsError: peerFailureMessage(error.message, environmentId, error.code),
        })),
      ),
    ], { concurrency: 2 });
    return {
      ...base, ...page, ...models,
      canDelegate: base.canDelegate && (!("providers" in models) || models.providers.length > 0),
      ...(access === "read-only" ? { recovery: "This link is read-only. Select a writable peer for delegation." }
        : "providers" in models && !models.providers.length
          ? { recovery: `No runnable providers. Check constraints with peer_capabilities({environmentId:"${environmentId}"}).` }
          : {}),
    };
  });

  const links = (search?: string) => Effect.gen(function* () {
    const listed = yield* forwarding.links(scope);
    const links = yield* Effect.forEach(listed.links, (link) => describe(link, search), { concurrency: 3 });
    return {
      environmentId: listed.environmentId, links,
      ...(links.length ? {} : { notListed: "No linked machines. Pair the machines in Rubato desktop, or use peer_projects for connected work locations." }),
    };
  });

  // Both views use the server's ID for a linked peer. A display name is
  // never evidence that two connections should be merged.
  const projects = (local: Effect.Effect<readonly ReturnType<typeof projectSummary>[], unknown>) => Effect.gen(function* () {
    const [peers, view] = yield* Effect.all([links(), desktop.pipe(
      Effect.catch((error) => Effect.succeed({
        environments: [], projects: [], workLocations: undefined, workLocationsError: peerFailureMessage(error.message),
      })),
    )], { concurrency: 2 });
    const ids = new Set<string>(peers.links.map((link) => link.environmentId));
    const connected = new Map(view.environments.map((env) => [env.environmentId, env]));
    const localRows = connected.has(scope.environmentId) ? [] : yield* local;
    const rows = [...localRows, ...view.projects];
    for (const peer of peers.links) {
      for (const project of peer.projects) {
        const index = rows.findIndex((p) => p.environmentId === peer.environmentId && p.projectId === project.projectId);
        if (index === -1) rows.push(project);
        else rows[index] = { ...rows[index], ...project };
      }
    }
    return {
      primaryEnvironmentId: scope.environmentId,
      machines: [...new Set(view.environments.map(env => env.machineId ?? env.environmentId))].map(machineId => {
        const members = view.environments.filter(env => (env.machineId ?? env.environmentId) === machineId);
        return { machineId, label: members[0]?.machineLabel ?? members[0]?.label,
          environmentIds: members.map(env => env.environmentId) };
      }),
      environments: [
        ...(!connected.has(scope.environmentId) ? [{
          environmentId: scope.environmentId, isPrimary: true, canDelegate: false, workLocationConnected: false,
        }] : []),
        ...view.environments.filter((env) => !ids.has(env.environmentId)).map((env) => ({
          ...env, canDelegate: false, workLocationConnected: true,
        })),
        ...peers.links.map(({ projects: _, ...link }) => ({
          ...connected.get(link.environmentId), ...link, workLocationConnected: connected.has(link.environmentId),
        })),
      ],
      projects: rows,
      ...("workLocationsError" in view ? { workLocationsError: view.workLocationsError } : {}),
      ...(view.workLocations !== undefined ? { workLocations: view.workLocations } : {}),
    };
  });

  const select = (selector: string, requireDesktop = false, preferDesktop = false) => Effect.gen(function* () {
    const { links } = yield* forwarding.links(scope);
    const exact = links.find((link) => link.environmentId === selector);
    if (exact && !requireDesktop && !preferDesktop) return { environmentId: exact.environmentId, linked: true, view: undefined };
    const view = yield* desktop;
    const choices = [...links, ...view.environments];
    const byId = choices.find((env) => env.environmentId === selector);
    const matches = byId ? [byId] : choices.filter((env) => env.label.trim().toLowerCase() === selector.toLowerCase());
    const ids = [...new Set(matches.map((env) => {
      const connected = view.environments.find((item) => item.environmentId === env.environmentId);
      return !byId && (preferDesktop || requireDesktop) && connected?.machineId &&
        view.environments.some(item => item.environmentId === connected.machineId)
        ? connected.machineId : env.environmentId;
    }))];
    if (ids.length !== 1) {
      const reason = ids.length ? `Ambiguous machine label "${selector}"` : `No linked or connected machine matches "${selector}"`;
      return yield* invalid(`${reason}. Use an exact environmentId from peer_projects. Linked machines: ${links.map((l) => `${l.label}: ${l.environmentId}`).join(", ") || "none"}.`);
    }
    const id = EnvironmentId.make(ids[0]!);
    if (requireDesktop && !view.environments.some((env) => env.environmentId === id)) {
      return yield* invalid(`Machine ${id} is linked for tasks but not connected as a desktop work location. Connect it in Rubato desktop to sync memory. Without sync, use peer_work_location with operation="create_project" and targetEnvironmentId="${id}", or peer_delegate with an existing projectId from peer_links.`);
    }
    return { environmentId: id, linked: links.some((link) => link.environmentId === id), view };
  });
  return { links, projects, listProjects, select };
}
