// Rubato: replaces upstream T3's MobileAppSettingsRow (which pointed to T3 Code on App Store
// and Google Play) with Rubato's own Android APK QR, a future TestFlight slot, and a shortcut
// to the guided phone-connection flow in Settings > Connections & Devices.
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { ArrowRightIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { readLocalApi } from "../../localApi";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { rubatoApp, type RubatoMobileSetupStatus } from "../../state/rubatoApp";
import { usePreparedConnection } from "../../state/session";
import { AndroidIcon, AppleIcon } from "../Icons";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const FALLBACK_ANDROID_APK_URL =
  "https://github.com/keepitmello/Rubato/releases/latest/download/Rubato.apk";

function openExternalUrl(url: string) {
  const api = readLocalApi();
  if (api) void api.shell.openExternal(url).catch(() => window.open(url, "_blank", "noopener"));
  else window.open(url, "_blank", "noopener");
}

export function RubatoMobileAppRow() {
  const searchableSetting = useSearchableSetting();
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(primaryEnvironmentId);
  const readyEnvironmentId = Option.isSome(prepared) ? primaryEnvironmentId : null;
  const [setup, setSetup] = useState<RubatoMobileSetupStatus | null>(null);

  useEffect(() => {
    if (!readyEnvironmentId) return;
    let cancelled = false;
    void rubatoApp
      .mobileSetup(readyEnvironmentId)
      .then((res) => {
        if (!cancelled) setSetup(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [readyEnvironmentId]);

  const apkUrl = setup?.apk.downloadUrl ?? FALLBACK_ANDROID_APK_URL;
  const testflightUrl = setup?.testflightUrl ?? null;

  return (
    <SettingsRow
      {...searchableSetting("mobile-app")}
      description="Install Rubato on your phone and pair it over Tailscale."
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Popover>
            <PopoverTrigger render={<Button size="sm" variant="outline" />}>
              <AndroidIcon />
              Android APK
            </PopoverTrigger>
            <PopoverPopup align="end">
              <div className="flex max-w-[240px] flex-col items-center gap-3 text-center">
                <PopoverTitle>Rubato for Android (APK)</PopoverTitle>
                <p className="text-xs text-muted-foreground">
                  Scan with your phone camera to download and install Rubato.apk.
                </p>
                <div className="rounded-lg bg-white p-2">
                  <QRCodeSvg
                    value={apkUrl}
                    size={136}
                    level="M"
                    marginSize={1}
                    title="Rubato Android APK link"
                  />
                </div>
                <div className="flex w-full items-center justify-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openExternalUrl(apkUrl)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    Download APK
                  </Button>
                </div>
              </div>
            </PopoverPopup>
          </Popover>

          {testflightUrl ? (
            <Popover>
              <PopoverTrigger render={<Button size="sm" variant="outline" />}>
                <AppleIcon />
                iPhone (TestFlight)
              </PopoverTrigger>
              <PopoverPopup align="end">
                <div className="flex max-w-[240px] flex-col items-center gap-3 text-center">
                  <PopoverTitle>Rubato for iPhone (TestFlight)</PopoverTitle>
                  <p className="text-xs text-muted-foreground">
                    Scan with your iPhone camera to open TestFlight and install Rubato.
                  </p>
                  <div className="rounded-lg bg-white p-2">
                    <QRCodeSvg
                      value={testflightUrl}
                      size={136}
                      level="M"
                      marginSize={1}
                      title="Rubato iPhone TestFlight link"
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openExternalUrl(testflightUrl)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    Open TestFlight
                  </Button>
                </div>
              </PopoverPopup>
            </Popover>
          ) : (
            <Popover>
              <PopoverTrigger render={<Button size="sm" variant="outline" />}>
                <AppleIcon />
                iPhone
              </PopoverTrigger>
              <PopoverPopup align="end">
                <div className="flex max-w-[230px] flex-col gap-2">
                  <PopoverTitle>iPhone (TestFlight)</PopoverTitle>
                  <p className="text-xs text-muted-foreground">
                    Public TestFlight link is coming soon. Android APK is ready to install now.
                  </p>
                </div>
              </PopoverPopup>
            </Popover>
          )}

          <Button
            size="sm"
            variant="default"
            onClick={() => void navigate({ to: "/settings/connections" })}
          >
            Connect phone
            <ArrowRightIcon className="size-3.5" />
          </Button>
        </div>
      }
    />
  );
}
