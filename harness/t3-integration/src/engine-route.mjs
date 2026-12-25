/**
 * Conversations the engine runs on an Antigravity route (session_create with `agy/main/gemini-4-neon`,
 * a scheduled run, a task child): Pi names the route as its model, `<route provider>/<account>/<gemini>`
 * (pi-server hosted-runtime configureSessionModel), and the route keeps the effort the session was
 * created with (the session's scheduled-agy entry). Their thread stays on the Rubato provider, so a
 * turn continues that same session; it carries the route as its model and the effort as
 * `thought_level`, the option id the composer shows an Antigravity effort under.
 */
import { isSupportedAgyModel } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { scheduledAgy } from '../../pi-server/src/scheduled-agy.mjs';

export const ROUTE_EFFORT_OPTION = 'thought_level';

const ROUTE_PREFIX = /^(?:agy|rubato-agy-(?:cli|profile))\/([\w.:-]+)\/([^/]+)$/;

/** Whether a Pi model ("provider/id") is an engine-hosted Antigravity route. */
export const isEngineRouteModel = (model) => {
  if (typeof model !== 'string') return false;
  const match = ROUTE_PREFIX.exec(model);
  return match !== null && isSupportedAgyModel(match[2]);
};

/**
 * The thread selection of a session list row (pi-server session-metadata `agyModel`, `agyThinking`):
 * the Pi model its route runs as, and its effort. Null for a session on no route.
 */
export function engineRouteSelection(entry) {
  let route;
  try { route = scheduledAgy(entry?.agyModel, entry?.agyThinking ?? null); } catch { return null; }
  if (!route) return null;
  const model = `${route.provider}/${route.instanceId}/${route.model}`;
  if (!isEngineRouteModel(model)) return null;
  return { model, options: route.thinking ? [{ id: ROUTE_EFFORT_OPTION, value: route.thinking }] : [] };
}

/** The options Pi takes for `model`: a route's effort is the route's own, never a Pi thinking level. */
export const piSelectionOptions = (model, options) =>
  isEngineRouteModel(model) ? (options ?? []).filter((option) => option.id !== ROUTE_EFFORT_OPTION) : options;
