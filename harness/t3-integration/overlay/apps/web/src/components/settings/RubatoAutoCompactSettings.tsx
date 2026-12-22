import * as Option from "effect/Option";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  getAutoCompactSettings,
  setAutoCompactSettings,
  type RubatoAutoCompactSettings as AutoCompactSettingsValue,
} from "../../state/rubatoCacheWarming";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const DEFAULT_SETTINGS: AutoCompactSettingsValue = {
  enabled: true,
  nudgePercent: 90,
  preExpiryMinTokens: 250_000,
};
const MIN_PERCENT = 40;
const MAX_PERCENT = 90;
const PERCENT_STEP = 5;
const MIN_TOKENS = 50_000;
const MAX_TOKENS = 1_000_000;
const TOKENS_STEP = 50_000;

export function RubatoAutoCompactSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(environmentId);
  const readyEnvId = Option.isSome(prepared) ? environmentId : null;

  const [settings, setSettings] = useState<AutoCompactSettingsValue>(DEFAULT_SETTINGS);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    if (readyEnvId === null) return;
    let cancelled = false;
    void getAutoCompactSettings(readyEnvId)
      .then((loaded) => {
        if (!cancelled) {
          setSettings({ ...DEFAULT_SETTINGS, ...loaded });
          setLoaded(true);
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load auto-compact settings.");
      });
    return () => {
      cancelled = true;
    };
  }, [readyEnvId]);

  const save = (patch: Partial<AutoCompactSettingsValue>) => {
    if (readyEnvId === null || saving) return;
    setSettings({ ...settings, ...patch });
    setSaving(true);
    setError(null);
    void setAutoCompactSettings(readyEnvId, patch)
      .then((saved) => setSettings(saved))
      .catch((cause: unknown) => {
        setSettings(settings);
        setError(cause instanceof Error ? cause.message : "Could not save auto-compact settings.");
      })
      .finally(() => setSaving(false));
  };

  const disabled = readyEnvId === null || !loaded || saving;
  const tokensK = Math.round(settings.preExpiryMinTokens / 1_000);

  return (
    <>
      <SettingsRow
        {...searchableSetting("rubato-auto-compact-enabled")}
        description="Applies to ordinary threads unless you change Auto-compact in that thread."
        control={
          <Switch
            aria-label="Auto-compact by default"
            checked={settings.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) => save({ enabled })}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("rubato-auto-compact-threshold")}
        description="Used for summary mode and models without a built-in rollover line."
        control={
          <div className="flex items-center gap-1 rounded-md bg-muted/50 px-1 py-0.5">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Decrease auto-compact threshold"
              disabled={disabled || settings.nudgePercent <= MIN_PERCENT}
              onClick={() => save({ nudgePercent: Math.max(MIN_PERCENT, settings.nudgePercent - PERCENT_STEP) })}
            >
              <MinusIcon aria-hidden="true" />
            </Button>
            <span className="w-11 text-center font-medium text-xs tabular-nums">
              {settings.nudgePercent}%
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Increase auto-compact threshold"
              disabled={disabled || settings.nudgePercent >= MAX_PERCENT}
              onClick={() => save({ nudgePercent: Math.min(MAX_PERCENT, settings.nudgePercent + PERCENT_STEP) })}
            >
              <PlusIcon aria-hidden="true" />
            </Button>
          </div>
        }
      />
      <SettingsRow
        {...searchableSetting("rubato-auto-compact-pre-expiry")}
        description="At this size, save notes before the cache expires. Summary mode compacts immediately instead."
        control={
          <div className="flex items-center gap-1 rounded-md bg-muted/50 px-1 py-0.5">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Decrease pre-expiry minimum context"
              disabled={disabled || settings.preExpiryMinTokens <= MIN_TOKENS}
              onClick={() =>
                save({ preExpiryMinTokens: Math.max(MIN_TOKENS, settings.preExpiryMinTokens - TOKENS_STEP) })
              }
            >
              <MinusIcon aria-hidden="true" />
            </Button>
            <span className="w-14 text-center font-medium text-xs tabular-nums">
              {tokensK}k
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Increase pre-expiry minimum context"
              disabled={disabled || settings.preExpiryMinTokens >= MAX_TOKENS}
              onClick={() =>
                save({ preExpiryMinTokens: Math.min(MAX_TOKENS, settings.preExpiryMinTokens + TOKENS_STEP) })
              }
            >
              <PlusIcon aria-hidden="true" />
            </Button>
          </div>
        }
      >
        {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
      </SettingsRow>
    </>
  );
}
