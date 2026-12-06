import { createFileRoute } from "@tanstack/react-router";

import { RubatoSidebarSettingsPage } from "../components/settings/RubatoCompositeSettingsPages";

export const Route = createFileRoute("/_chat/settings/sidebar")({
  component: RubatoSidebarSettingsPage,
});
