// Settings > Providers: how hard new conversations think. One level for every model at the top of
// the page, and a model's own level beside it in "Models in the picker". Both are Pi's settings
// (src/auth/effort.mjs); the conversation picker starts at the same level because the catalogue
// reads them too (pi-server host.mjs withStartThinkingLevels). A level picked in a conversation
// stays in that conversation.
import { Undo2Icon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { rubatoAuth, type EffortChange, type EffortLevel, type EffortSettings } from "../../state/rubatoAuth";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  DEFAULT_CHOICES,
  EFFORT_LABEL,
  isEffortLevel,
  modelEffortView,
  offeredLevels,
} from "./RubatoEffortSettings.logic";

type EnvironmentId = Parameters<typeof rubatoAuth.effort>[0];

export interface EffortState {
  readonly settings: EffortSettings | null;
  readonly saving: boolean;
  readonly change: (change: EffortChange) => void;
}

/**
 * The page's effort settings. `onSaved` runs after each change: the catalogue the pickers read
 * carries the levels, so it is read again.
 */
export function useEffortSettings(environmentId: EnvironmentId, onSaved: () => void): EffortState {
  const [settings, setSettings] = useState<EffortSettings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (environmentId === null) return;
    let live = true;
    rubatoAuth.effort(environmentId).then(
      (next) => live && setSettings(next),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [environmentId]);

  const change = useCallback(
    (next: EffortChange) => {
      if (environmentId === null) return;
      setSaving(true);
      rubatoAuth
        .setEffort(environmentId, next)
        .then((saved) => {
          setSettings(saved);
          onSaved();
        })
        .catch((error: unknown) => {
          console.error("Could not change thinking effort", error);
          toastManager.add({
            type: "error",
            title: "Could not change thinking effort",
            description: "Check your connection and try again.",
          });
        })
        .finally(() => setSaving(false));
    },
    [environmentId, onSaved],
  );

  return { settings, saving, change };
}

/** The top of the page: the level every model starts at unless it has its own. */
export function EffortDefaultSection({ effort }: { effort: EffortState }) {
  return (
    <SettingsSection id="rubato-thinking-effort" title="Thinking effort">
      <EffortDefaultRow effort={effort} />
    </SettingsSection>
  );
}

/** The level new conversations start at, as a row for a section that groups it with other new-conversation settings. */
export function EffortDefaultRow({
  effort,
  description = "Used for every model unless that model has its own level below. A level a model doesn't offer moves to its nearest one. A level picked in a conversation stays in that conversation.",
}: {
  effort: EffortState;
  description?: string;
}) {
  const current = effort.settings?.defaultLevel ?? null;
  return (
    <SettingsRow
      title="Default thinking level"
      description={description}
      control={
        <ToggleGroup
          aria-label="Default thinking level"
          variant="segmented"
          className="max-w-full overflow-x-auto"
          disabled={effort.settings === null || effort.saving}
          value={current ? [current] : []}
          onValueChange={(next) => {
            const level = (next as string[]).find((value) => value !== current);
            if (isEffortLevel(level)) effort.change({ defaultLevel: level });
          }}
        >
          {DEFAULT_CHOICES.map((level) => (
            <Toggle key={level} value={level} className="px-2 sm:px-3">
              {EFFORT_LABEL[level]}
            </Toggle>
          ))}
        </ToggleGroup>
      }
    />
  );
}

const FOLLOW = "default";

/**
 * A model row's level: muted "Default · High" while it follows the level for every model, the
 * model's own level in the accent color with a way back otherwise.
 */
export function ModelEffortControl({
  slug,
  name,
  capabilities,
  effort,
}: {
  slug: string;
  name: string;
  capabilities: unknown;
  effort: EffortState;
}) {
  const offered = offeredLevels(capabilities);
  if (offered.length === 0) return null;
  const labelOf = (level: string | null) =>
    offered.find((option) => option.id === level)?.label ?? (isEffortLevel(level) ? EFFORT_LABEL[level] : null);
  const { own, followed } = modelEffortView(
    slug,
    offered.map((option) => option.id),
    effort.settings,
  );
  const followedLabel = labelOf(followed);
  const disabled = effort.settings === null || effort.saving;
  return (
    <div className="flex items-center gap-1">
      {own ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={disabled}
                className="text-muted-foreground hover:text-foreground"
                aria-label={`Back to the default for ${name}`}
                onClick={() => effort.change({ model: slug, level: null })}
              />
            }
          >
            <Undo2Icon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup>Back to the default</TooltipPopup>
        </Tooltip>
      ) : null}
      <Select
        value={own ?? FOLLOW}
        disabled={disabled}
        onValueChange={(next) => {
          if (next === FOLLOW) effort.change({ model: slug, level: null });
          else if (isEffortLevel(next) && next !== own) effort.change({ model: slug, level: next });
        }}
      >
        <SelectTrigger
          size="compact"
          variant="ghost"
          aria-label={`${name} thinking effort`}
          className={cn(
            "px-2.5 font-normal",
            own
              ? "border-primary/35 bg-primary/10 font-medium text-primary hover:bg-primary/15 hover:text-primary"
              : "text-muted-foreground",
          )}
        >
          <SelectValue>
            {own ? labelOf(own) : followedLabel ? `Default · ${followedLabel}` : "Default"}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          <SelectItem value={FOLLOW}>
            <span className="flex w-full items-center justify-between gap-4">
              <span>Default</span>
              {followedLabel ? <span className="text-muted-foreground text-xs">{followedLabel} now</span> : null}
            </span>
          </SelectItem>
          {offered.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

