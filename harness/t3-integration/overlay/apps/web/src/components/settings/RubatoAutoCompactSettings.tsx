import * as Option from "effect/Option";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  getAutoCompactSettings,
  setAutoCompactSettings,
  type RubatoAutoCompactSettings as AutoCompactSettingsValue,
} from "../../state/rubatoCacheWarming";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const DEFAULT_SETTINGS: AutoCompactSettingsValue = {
  nudgePercent: 75,
  preExpiryMinTokens: 250_000,
};
const MIN_PERCENT = 40;
const MAX_PERCENT = 90;
const PERCENT_STEP = 5;
const MIN_TOKENS = 50_000;
const MAX_TOKENS = 1_000_000;
const TOKENS_STEP = 50_000;
const SAVE_DELAY_MS = 400;

export function RubatoAutoCompactSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(environmentId);
  const readyEnvId = Option.isSome(prepared) ? environmentId : null;

  const [settings, setSettings] = useState<AutoCompactSettingsValue>(DEFAULT_SETTINGS);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (readyEnvId === null) return;
    let cancelled = false;
    void getAutoCompactSettings(readyEnvId)
      .then((loaded) => {
        if (!cancelled) {
          setSettings(loaded);
          setError(null);
        }
      })
      .catch(() => {
        /* keep defaults if engine is not ready */
      });
    return () => {
      cancelled = true;
    };
  }, [readyEnvId]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const save = (patch: Partial<AutoCompactSettingsValue>) => {
    const next: AutoCompactSettingsValue = {
      nudgePercent: patch.nudgePercent ?? settings.nudgePercent,
      preExpiryMinTokens: patch.preExpiryMinTokens ?? settings.preExpiryMinTokens,
    };
    setSettings(next);
    setError(null);
    if (readyEnvId === null) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    const envId = readyEnvId;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void setAutoCompactSettings(envId, next)
        .then((saved) => setSettings(saved))
        .catch((cause: unknown) =>
          setError(cause instanceof Error ? cause.message : "Could not save auto-compact settings."),
        );
    }, SAVE_DELAY_MS);
  };

  const disabled = readyEnvId === null;
  const tokensK = Math.round(settings.preExpiryMinTokens / 1_000);

  return (
    <>
      <SettingsRow
        {...searchableSetting("rubato-auto-compact-threshold")}
        description="When auto-compact is on for a thread, wrap up and compact once context reaches this share."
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
        description="When auto-compact is on for a thread, wrap up and compact before the prompt cache expires once context is at least this size."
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
