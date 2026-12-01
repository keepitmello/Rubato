import { createFileRoute } from "@tanstack/react-router";

import { RubatoOnboardingPage } from "../components/settings/RubatoOnboardingPage";

export const Route = createFileRoute("/_chat/settings/onboarding")({
  component: RubatoOnboardingPage,
});
