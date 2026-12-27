// Rubato: a companion's conversation is its room in the Companions tab, so the Threads tab
// leaves it out. The shell identifies rooms before the roster loads; the roster also covers
// older shells and the companion's newly selected conversation.
import { useMemo } from "react";

import { useCompanions } from "../companions/companionsStore";
import { useHomeRouteVisible } from "../home/home-route-visibility";
import { withoutThreads, type ThreadRef } from "./companionThreadFilter";

export function useWithoutCompanionThreads<T extends ThreadRef>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const { companions } = useCompanions(useHomeRouteVisible());
  return useMemo(() => withoutThreads(threads, companions), [threads, companions]);
}
