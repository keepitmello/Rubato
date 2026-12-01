import { createFileRoute } from "@tanstack/react-router";

import { RubatoModelsPage } from "../components/settings/RubatoModelsPage";

export const Route = createFileRoute("/_chat/settings/models")({
  component: RubatoModelsPage,
});
