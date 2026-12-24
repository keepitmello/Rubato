import { createFileRoute, redirect } from "@tanstack/react-router";

import { memorySearch } from "../components/settings/RubatoMemoryPage.logic";

// Memory is its own page on the rail (routes/memory.tsx). The old address stays
// so settings search and older links still land there.
export const Route = createFileRoute("/_chat/settings/memory")({
  validateSearch: memorySearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/memory", search, replace: true });
  },
});
