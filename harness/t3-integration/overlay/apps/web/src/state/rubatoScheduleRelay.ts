import { EnvironmentId, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { agenda, moveSchedule, type SchedulePost } from "@t3tools/shared/rubatoAgenda";
import type { WorkLocationRelayDeps } from "../components/RubatoWorkLocations";
import { callSchedule, type TaskList } from "./rubatoSchedule";
import { readEnvironmentScope } from "./session";

const operations = new Set([
  "list",
  "get",
  "runs",
  "create",
  "update",
  "set-enabled",
  "run-now",
  "delete",
  "preview",
  "list-prompts",
  "start-scheduler",
  "test-condition",
  "move-preview",
  "move",
]);

/** Called only by the local authenticated agent bridge. Never accept a URL or credentials from a tool. */
export async function relaySchedule(body: Record<string, unknown>, deps: WorkLocationRelayDeps) {
  const machines = deps.environments();
  const primary = deps.primaryEnvironmentId();
  const post: SchedulePost<EnvironmentId> = (id, action, input) => {
    const machine = machines.find((m) => m.environmentId === id);
    if (machine?.connection.phase !== "connected" || !readEnvironmentScope(id, AuthOrchestrationOperateScope)) {
      throw new Error("The selected environment is offline or does not allow scheduling.");
    }
    return callSchedule(id, action, input);
  };
  const operation = String(body.operation);
  if (operation === "environments")
    return Promise.all(
      machines.map(async ({ environmentId, label }) => {
        const info = { environmentId, label, primary: environmentId === primary };
        try {
          const list = await post<TaskList>(EnvironmentId.make(environmentId), "list", {});
          return {
            ...info,
            available: true,
            timeZone: list.timeZone,
            now: list.now,
            targets: list.targets,
            active: list.tasks.filter((task) => task.enabled).length,
          };
        } catch {
          return { ...info, available: false };
        }
      }),
    );
  if (!operations.has(operation)) throw new Error("Unknown schedule operation.");
  const resolve = (selector: unknown) => {
    if (typeof selector !== "string" || !selector.trim()) throw new Error("Choose an environment.");
    const exact = machines.find((m) => m.environmentId === selector);
    const matches = exact
      ? [exact]
      : machines.filter((m) => m.label.toLowerCase() === selector.trim().toLowerCase());
    if (matches.length !== 1) throw new Error("Unknown or ambiguous environment. Use an exact environmentId.");
    return EnvironmentId.make(matches[0]!.environmentId);
  };
  if (operation === "list" && (Array.isArray(body.environment) || body.environment === "*")) {
    const ids = [
      ...new Set(
        (body.environment === "*" ? machines.map((m) => m.environmentId) : body.environment).map(resolve),
      ),
    ];
    if (!ids.length) throw new Error("Choose at least one environment.");
    const lists = await Promise.all(
      ids.map(async (environmentId) => {
        try {
          return { ...(await post<TaskList>(environmentId, "list", {})), environmentId };
        } catch {
          return { environmentId, unavailable: true };
        }
      }),
    );
    return {
      unavailable: lists.filter((x) => "unavailable" in x).map((x) => x.environmentId),
      tasks: agenda(lists.flatMap((x) => ("tasks" in x ? [x] : []))).map(({ task, environmentId }) => ({
        ...task,
        environmentId,
      })),
    };
  }
  const id = resolve(body.environment === undefined ? primary : body.environment);
  if (
    ["create", "preview", "list", "start-scheduler", "list-prompts"].includes(operation) ||
    (operation === "test-condition" && !body.taskId)
  )
    return post(id, operation, body);
  const { tasks } = await post<TaskList>(id, "list", {});
  const query = String(body.taskId ?? "");
  const matches = tasks.filter((t) => t.id === query || t.name.toLowerCase() === query.toLowerCase());
  if (matches.length !== 1) throw new Error("Unknown or ambiguous task. Use an exact task id.");
  const task = matches[0]!;
  if (operation === "get") return task;
  if (operation === "move-preview" || operation === "move") {
    const destination = resolve(body.destination);
    const patch = (body.patch ?? {}) as Record<string, unknown>;
    if (!task.movedTo && !task.sendTo && !patch.cwd) throw new Error("Provide the destination project folder.");
    if (operation === "move" && !task.movedTo && body.updatedAt !== task.updatedAt)
      throw new Error("Preview this task version first.");
    const result = await moveSchedule(
      post,
      id,
      destination,
      task,
      { ...task, ...patch },
      operation === "move-preview",
    );
    return { source: id, destination, updatedAt: task.updatedAt, result };
  }
  return post(id, operation, { ...body, taskId: task.id });
}
