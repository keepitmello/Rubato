import { useNavigate } from "@tanstack/react-router";
import type { DocsCadence } from "../../state/rubatoCompanion";
import { resolveDreamCatalogueSlug } from "./RubatoMemorySettings.logic";
import { Button } from "../ui/button";

export const DOCS_CADENCE_LABELS: Record<DocsCadence, string> = {
  off: "Off",
  daily: "Every day",
  weekly: "Every week",
  monthly: "Every month",
};

export function DreamLink({ onOpen }: { onOpen?: () => void }) {
  const navigate = useNavigate();
  return (
    <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => {
      onOpen?.();
      void navigate({ to: "/memory", search: { view: "dream" } });
    }}>Open Memory (Dream)</Button>
  );
}

export function upkeepModelName(catalogue: ReadonlyArray<{ slug: string; name: string }>, slug: string) {
  const resolved = resolveDreamCatalogueSlug(slug, catalogue);
  return catalogue.find((item) => item.slug === resolved)?.name ?? slug;
}
