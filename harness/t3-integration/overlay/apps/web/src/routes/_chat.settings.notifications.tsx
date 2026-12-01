import { createFileRoute } from "@tanstack/react-router";

import { RubatoNotificationsPage } from "../components/settings/RubatoCompositeSettingsPages";

export const Route = createFileRoute("/_chat/settings/notifications")({
  component: RubatoNotificationsPage,
});
