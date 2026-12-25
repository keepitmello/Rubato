/**
 * Rubato: a conversation the engine runs on an Antigravity route (a Neon lead Segno, Roo or an Agent
 * opened with `agy/main/gemini-4-neon`, a scheduled run) stays a Rubato thread, so its turns continue
 * that session, slash commands and skills stay Rubato's. Its selection names the route as its model
 * (`agy/<account>/<gemini>`, `rubato-agy-cli|profile/<instance>/<gemini>`) and the route's effort as
 * `thought_level` (server RubatoPiInventory.ts, bridge engine-route.mjs). Rubato's catalog lists no
 * such model (or lists the unified route under `reasoningEffort`, whose default is high), so without
 * this override the composer fell back to Rubato's default or showed `High` instead of the route's
 * locked effort.
 *
 * The composer's Rubato instance therefore gets that one model for this thread: named as Antigravity
 * names it, with the account it runs on, and offering only the effort the route runs at (the engine
 * keeps a route's model and effort for the session; another pick would be refused or ignored).
 */
import type { ModelSelection, ServerProvider, ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities, formatModelSlugName } from "./model.ts";

const ROUTE = /^(agy|rubato-agy-(?:cli|profile))\/([\w.:-]+)\/(gemini-(?:\d[\w.-]*|helium(?:[.-][\w.-]*)?)|claude-(?:opus|sonnet)-5-5(?:-(?:minimal|low|medium|high|xhigh|max))?)$/;
const ROUTE_CLAUDE_LABELS: Readonly<Record<string, string>> = {
  "claude-opus-5-5": "Opus 5.5 (Antigravity)",
  "claude-sonnet-5-5": "Sonnet 5.5 (Antigravity)",
};
const EFFORT_OPTION = "thought_level";
/** What the pickers call the account the engine resolves `agy/default/...` to. */
const DEFAULT_ACCOUNT_LABEL = "Antigravity";

export function engineRouteOf(model: string | null | undefined) {
  const match = typeof model === "string" ? ROUTE.exec(model) : null;
  if (!match) return null;
  return { provider: match[1]!, account: match[2]!, slug: match[3]! };
}

const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The composer's model for a routed thread's selection, or null for any other selection. */
export function engineRouteModel(
  providers: ReadonlyArray<ServerProvider>,
  selection: Pick<ModelSelection, "instanceId" | "model" | "options"> | null | undefined,
): ServerProviderModel | null {
  const route = engineRouteOf(selection?.model);
  if (!route || !selection) return null;
  const host = providers.find((provider) => provider.instanceId === selection.instanceId);
  if (host?.driver !== "rubato-pi") return null;
  // Ordinary unified Pi-AGY threads already exist in Rubato's real catalog with full selectable
  // reasoningEffort descriptors; leave them untouched unless the thread carries a locked
  // scheduled/Segno `thought_level` option or the route is absent from the catalog.
  const hasLockedRouteEffort = selection.options?.some((option) => option.id === EFFORT_OPTION) === true;
  if (!hasLockedRouteEffort && host.models.some((model) => model.slug === selection.model)) {
    return null;
  }
  const antigravity = providers.filter((provider) => provider.driver === "antigravity");
  // An alias (`main`, `sub`) is the account's own short name; an instance id is named as its settings name it.
  const account =
    route.provider === "agy"
      ? route.account === "default"
        ? DEFAULT_ACCOUNT_LABEL
        : route.account
      : (antigravity.find((provider) => provider.instanceId === route.account)?.displayName ?? route.account);
  // Every account lists the same Gemini names; the route's own instance first when it names one.
  const own = antigravity.filter((provider) => provider.instanceId === route.account);
  const listed = [...own, ...antigravity]
    .flatMap((provider) => provider.models)
    .find((model) => model.slug === route.slug);
  const effort = selection.options?.find((option) => option.id === EFFORT_OPTION)?.value;
  const listedEffort = listed?.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.type === "select" && (descriptor.id === EFFORT_OPTION || descriptor.role === "reasoning"),
  );
  const effortLabel =
    typeof effort === "string" && listedEffort?.type === "select"
      ? (listedEffort.options.find((option) => option.id === effort)?.label ?? capitalized(effort))
      : typeof effort === "string"
        ? capitalized(effort)
        : null;
  const baseSlug = route.slug.toLowerCase().replace(/-(?:minimal|low|medium|high|xhigh|max)$/, "");
  const baseName = listed?.name ?? ROUTE_CLAUDE_LABELS[baseSlug] ?? formatModelSlugName(route.slug);
  const name = baseName.endsWith(`(${account})`) ? baseName : `${baseName} (${account})`;
  return {
    slug: selection.model,
    name,
    subProvider: "Antigravity",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors:
        typeof effort === "string" && effortLabel
          ? [{
              id: EFFORT_OPTION,
              label: listedEffort?.label ?? "Thinking",
              type: "select",
              role: "reasoning",
              options: [{ id: effort, label: effortLabel, isDefault: true }],
              currentValue: effort,
            }]
          : [],
    }),
  };
}

/** `providers` with the routed thread's model on its Rubato instance; the same list for any other thread. */
export function withEngineRouteModel(
  providers: ReadonlyArray<ServerProvider>,
  selection: Pick<ModelSelection, "instanceId" | "model" | "options"> | null | undefined,
): ReadonlyArray<ServerProvider> {
  const model = engineRouteModel(providers, selection);
  if (!model) return providers;
  return providers.map((provider) =>
    provider.instanceId !== selection!.instanceId
      ? provider
      : { ...provider, models: [...provider.models.filter((item) => item.slug !== model.slug), model] },
  );
}
