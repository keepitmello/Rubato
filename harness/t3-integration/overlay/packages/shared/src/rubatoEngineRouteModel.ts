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
 * The composer's Rubato instance therefore gets that one model for this thread: named as in the Rubato
 * picker, with a tag only for a secondary account, and offering only the effort the route runs at (the engine
 * keeps a route's model and effort for the session; another pick would be refused or ignored).
 */
import type { ModelSelection, ServerProvider, ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities, formatModelSlugName, rubatoAgyModelLabels } from "./model.ts";

const ROUTE = /^(agy|rubato-agy-(?:cli|profile))\/([\w.:-]+)\/(gemini-(?:\d[\w.-]*|helium(?:[.-][\w.-]*)?)|claude-(?:opus|sonnet)-5-5(?:-(?:minimal|low|medium|high|xhigh|max))?)$/;
const EFFORT_OPTION = "thought_level";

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
  // Locked routes keep their original slug and options. Only borrow the picker row's name:
  // it carries the current account label even after the user renames the login.
  const catalogName = host.models.find((model) => model.slug === `agy/${route.account}/${baseSlug}`)?.name;
  const baseName = rubatoAgyModelLabels[baseSlug] ?? listed?.name ?? formatModelSlugName(route.slug);
  const display = own[0]?.displayName?.trim();
  const tag = route.provider === "agy" ? route.account : (display?.match(/\[([^\]]+)\]$/)?.[1] ?? display ?? route.account);
  const primary = route.provider === "rubato-agy-cli" || /^(?:main|default|antigravity)$/i.test(tag);
  const name = catalogName ?? (primary ? baseName : `${baseName} [${tag}]`);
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
