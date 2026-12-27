// Shared setup for Settings, onboarding, and the standalone Android route.
//   1. Install Rubato.apk via direct QR (works on any network)
//   2. Set up Tailscale on this computer and on the phone (required for away-from-home access)
//   3. Create and scan a Tailscale HTTPS pairing QR once step 2 turns green (with 5-min expiry check)
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveDirectPairingUrl as resolveDesktopPairingUrl } from "@t3tools/client-runtime/environment-access";
import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type AuthGrantScope,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  QrCodeIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNowSecond } from "../../hooks/useNowSecond";
import { m as resolveMessage } from "../../i18n/messages";
import { readLocalApi } from "../../localApi";
import { uiText } from "../../rubatoI18n";
import { authEnvironment } from "../../state/auth";
import {
  desktopNetworkAccessStateAtom,
  refreshDesktopNetworkAccessState,
} from "../../state/desktopNetworkAccess";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import {
  rubatoApp,
  type RubatoMobileSetupStatus,
  type RubatoTailscaleActionResult,
} from "../../state/rubatoApp";
import { readEnvironmentScope, usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { AndroidIcon } from "../Icons";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { RubatoSettingsGroupSection } from "./RubatoSettingsPatterns";

const FALLBACK_APK_URL =
  "https://github.com/keepitmello/Rubato/releases/latest/download/Rubato.apk";
const FALLBACK_TAILSCALE_ANDROID_URL =
  "https://play.google.com/store/apps/details?id=com.tailscale.ipn";
const FALLBACK_TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
const FALLBACK_TAILSCALE_DNS_URL = "https://login.tailscale.com/admin/dns";
const TAILSCALE_MACHINES_ADMIN_URL = "https://login.tailscale.com/admin/machines";
const POLL_INTERVAL_MS = 4_000;

function openExternalUrl(url: string) {
  const api = readLocalApi();
  if (api) void api.shell.openExternal(url).catch(() => window.open(url, "_blank", "noopener"));
  else window.open(url, "_blank", "noopener");
}

function StepMarker({
  step,
  done,
  muted = false,
}: {
  readonly step: number;
  readonly done: boolean;
  readonly muted?: boolean;
}) {
  if (done) {
    return <CheckCircle2Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />;
  }
  return (
    <span
      aria-hidden
      className={
        muted
          ? "mt-0.5 w-4 shrink-0 text-center text-[13px] font-semibold text-muted-foreground tabular-nums"
          : "mt-0.5 w-4 shrink-0 text-center text-[13px] font-semibold text-foreground tabular-nums"
      }
    >
      {step}
    </span>
  );
}

export function RubatoPhoneConnectWizard({ pairOnly, guided, onAccess }: {
  readonly pairOnly?: "ios" | "android";
  readonly guided?: "ios" | "android";
  readonly onAccess?: () => void;
} = {}) {
  const [installed, setInstalled] = useState(false);
  const ios = (guided ?? pairOnly) === "ios";
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(primaryEnvironmentId);
  const readyEnvironmentId = Option.isSome(prepared) ? primaryEnvironmentId : null;

  const desktopBridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const isDesktopApp = Boolean(desktopBridge);
  const desktopNetworkAccess = useEnvironmentQuery(
    desktopBridge ? desktopNetworkAccessStateAtom : null,
    resolveMessage,
  );

  const [setup, setSetup] = useState<RubatoMobileSetupStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<"install" | "open" | "pair" | null>(null);
  const [apkCollapsed, setApkCollapsed] = useState(false);
  const [pairing, setPairing] = useState<{ readonly url: string; readonly expiresAtMs: number } | null>(
    null,
  );
  const [statusError, setStatusError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const nowMs = useNowSecond();
  const { copyToClipboard: copyApkUrl, isCopied: apkCopied } = useCopyToClipboard();
  const { copyToClipboard: copyPairingUrl, isCopied: pairingCopied } = useCopyToClipboard();
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });

  const refreshStatus = useCallback(
    async (silent = false) => {
      if (!readyEnvironmentId || inFlightRef.current) return;
      inFlightRef.current = true;
      if (!silent) setLoading(true);
      try {
        const res = await rubatoApp.mobileSetup(readyEnvironmentId);
        setSetup(res);
        setStatusError(null);
      } catch (error) {
        console.error("[RubatoPhoneConnectWizard] refresh status failed", error);
        if (!silent) {
          setStatusError(uiText("Could not load phone setup status. Try again in a moment."));
        }
      } finally {
        inFlightRef.current = false;
        if (!silent) setLoading(false);
      }
      if (desktopBridge) {
        refreshDesktopNetworkAccessState();
      }
    },
    [desktopBridge, readyEnvironmentId],
  );

  useEffect(() => {
    void refreshStatus(false);
  }, [refreshStatus]);

  const advertisedEndpoints = desktopNetworkAccess.data?.advertisedEndpoints ?? [];
  const bridgeTailscaleHttps =
    advertisedEndpoints.find(
      (endpoint) =>
        endpoint.provider.id === "tailscale" &&
        endpoint.status === "available" &&
        endpoint.httpBaseUrl.startsWith("https://"),
    ) ?? null;

  // Inside the desktop app, trust only the endpoint the desktop bridge verified as reachable;
  // outside the desktop app (remote browser), fall back to the server's 443 serve check.
  const tailscaleHttpsUrl = isDesktopApp
    ? (bridgeTailscaleHttps?.httpBaseUrl ?? null)
    : setup?.tailscale.state === "ready"
      ? setup.tailscale.httpsUrl
      : null;
  const tailscaleReady = tailscaleHttpsUrl !== null;
  const tailscaleState = setup?.tailscale.state ?? null;

  // Poll automatically while setting up Tailscale, pausing when the window/tab is hidden
  // and skipping overlapping requests.
  useEffect(() => {
    if (!readyEnvironmentId || tailscaleReady) return;
    const poll = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshStatus(true);
    };
    const timer = window.setInterval(poll, POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (!document.hidden) void refreshStatus(true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [readyEnvironmentId, tailscaleReady, refreshStatus]);

  const handleTailscaleAction = async (kind: "install" | "open") => {
    if (!readyEnvironmentId) return;
    setBusyAction(kind);
    try {
      const result: RubatoTailscaleActionResult =
        kind === "install"
          ? await rubatoApp.installTailscale(readyEnvironmentId)
          : await rubatoApp.openTailscale(readyEnvironmentId);
      if (result.action === "open-url" && result.url) {
        openExternalUrl(result.url);
        toastManager.add({
          type: "info",
          title: "Opened Tailscale download page",
          description: "Install Tailscale, sign in, and return here.",
        });
      } else if (result.action === "opened-installer") {
        toastManager.add({
          type: "success",
          title: "Opened Tailscale installer",
          description: "Finish installing Tailscale and sign in. This page checks automatically.",
        });
      } else {
        toastManager.add({
          type: "info",
          title: "Opened Tailscale",
          description: "Sign in to your account. This page updates automatically once connected.",
        });
      }
      window.setTimeout(() => void refreshStatus(true), 2_000);
    } catch (error) {
      console.error("[RubatoPhoneConnectWizard] Tailscale action failed", kind, error);
      toastManager.add({
        type: "error",
        title: uiText(kind === "install" ? "Could not start Tailscale installer" : "Could not open Tailscale"),
        description: uiText("Check that Tailscale is available and try again."),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreatePairingQr = async () => {
    if (!readyEnvironmentId || !tailscaleHttpsUrl) return;
    if (!readEnvironmentScope(readyEnvironmentId, AuthAccessWriteScope)) {
      toastManager.add({
        type: "error",
        title: "Cannot create pairing link",
        description: "This session does not have permission to pair new devices.",
      });
      return;
    }
    const scopes: ReadonlyArray<AuthGrantScope> = AuthStandardClientScopes.filter((scope) =>
      readEnvironmentScope(readyEnvironmentId, scope),
    );
    if (scopes.length === 0) return;

    setBusyAction("pair");
    const result = await createPairingCredential({
      environmentId: readyEnvironmentId,
      input: { label: ios ? "iPhone" : "Android phone", scopes },
    });
    if (result._tag === "Success") {
      const parsedExpiry = DateTime.toEpochMillis(result.value.expiresAt);
      const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + 5 * 60_000;
      setPairing({
        url: resolveDesktopPairingUrl(tailscaleHttpsUrl, result.value.credential),
        expiresAtMs,
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      console.error("[RubatoPhoneConnectWizard] create pairing QR failed", error);
      toastManager.add({
        type: "error",
        title: uiText("Could not create pairing QR"),
        description: uiText("Could not create a pairing QR code."),
      });
    }
    setBusyAction(null);
  };

  const apkUrl = setup?.apk.downloadUrl ?? FALLBACK_APK_URL;
  const phoneDownload = ios ? setup?.tailscale.iosAppUrl ?? FALLBACK_TAILSCALE_DOWNLOAD_URL
    : setup?.tailscale.androidAppUrl ?? FALLBACK_TAILSCALE_ANDROID_URL;
  const tailscaleDownloadUrl = setup?.tailscale.downloadUrl ?? FALLBACK_TAILSCALE_DOWNLOAD_URL;
  const tailscaleDnsUrl = setup?.tailscale.dnsAdminUrl ?? FALLBACK_TAILSCALE_DNS_URL;
  const isMac = setup?.platform === "darwin";

  const pairingExpired = pairing !== null && pairing.expiresAtMs <= nowMs;
  const activePairingUrl = pairing !== null && !pairingExpired ? pairing.url : null;

  const renderTailscaleBody = () => {
    if (tailscaleReady) {
      return (
        <Popover>
          <PopoverTrigger render={<Button size="xs" variant="outline" />}>
            <QrCodeIcon className="size-3.5" />
            Phone Tailscale QR
          </PopoverTrigger>
          <PopoverPopup align="end">
            <div className="flex max-w-[230px] flex-col items-center gap-2.5 text-center">
              <PopoverTitle>{ios ? "Tailscale for iPhone" : "Tailscale for Android"}</PopoverTitle>
              <p className="text-[13px] text-muted-foreground">
                Install Tailscale and sign in with the same account.
              </p>
              <div className="rounded-lg bg-white p-2">
                <QRCodeSvg
                  value={phoneDownload}
                  size={120}
                  level="M"
                  marginSize={1}
                  title="Tailscale"
                />
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      );
    }

    if (tailscaleState === null) {
      if (statusError) {
        return (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <p className="text-xs text-destructive">{statusError}</p>
            <Button size="xs" variant="outline" onClick={() => void refreshStatus(false)}>
              Re-check status
            </Button>
          </div>
        );
      }
      return (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5 shrink-0" />
          <span>Checking Tailscale status…</span>
        </div>
      );
    }

    return (
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-start">
        <div className="space-y-2.5">
          <div className="rounded-lg bg-muted/35 p-3">
            <p className="text-xs font-medium text-foreground">On this computer</p>
            {tailscaleState === "not-installed" ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">
                  {isMac
                    ? "Tailscale is not installed yet. Install it, sign in, and allow Tailscale's VPN configuration when macOS asks."
                    : "Tailscale is not installed yet. Install it and sign in with Google, Apple, or Microsoft."}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {isDesktopApp ? (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={busyAction !== null || !readyEnvironmentId}
                      onClick={() => void handleTailscaleAction("install")}
                    >
                      {busyAction === "install" ? (
                        <>
                          <Spinner className="size-3.5" />
                          Downloading installer…
                        </>
                      ) : (
                        <>
                          <DownloadIcon className="size-3.5" />
                          Install Tailscale
                        </>
                      )}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant={isDesktopApp ? "outline" : "default"}
                    onClick={() => openExternalUrl(tailscaleDownloadUrl)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    Download page
                  </Button>
                </div>
              </>
            ) : tailscaleState === "stopped" ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">
                  Tailscale is installed, but currently turned off. Open Tailscale and connect it.
                </p>
                {isDesktopApp ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="default"
                      disabled={busyAction !== null || !readyEnvironmentId}
                      onClick={() => void handleTailscaleAction("open")}
                    >
                      {busyAction === "open" ? (
                        <>
                          <Spinner className="size-3.5" />
                          Opening Tailscale…
                        </>
                      ) : (
                        "Open Tailscale"
                      )}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : tailscaleState === "needs-approval" ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">
                  This computer is waiting for device approval in your Tailscale admin console.
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="default"
                    onClick={() => openExternalUrl(TAILSCALE_MACHINES_ADMIN_URL)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    Open Tailscale machines
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void refreshStatus(false)}
                  >
                    Re-check status
                  </Button>
                </div>
              </>
            ) : tailscaleState === "needs-login" ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">
                  {isMac
                    ? "Tailscale is installed, but not signed in yet. Open it, sign in, and allow VPN access when macOS prompts."
                    : "Tailscale is installed, but not signed in yet. Open it and sign in to turn on remote access."}
                </p>
                {isDesktopApp ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="default"
                      disabled={busyAction !== null || !readyEnvironmentId}
                      onClick={() => void handleTailscaleAction("open")}
                    >
                      {busyAction === "open" ? (
                        <>
                          <Spinner className="size-3.5" />
                          Opening Tailscale…
                        </>
                      ) : (
                        "Open Tailscale & Sign in"
                      )}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : tailscaleState === "needs-https" ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">
                  Tailscale is signed in, but MagicDNS and HTTPS Certificates need to be enabled once in your Tailscale admin console.
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="default"
                    onClick={() => openExternalUrl(tailscaleDnsUrl)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    Open Tailscale DNS settings
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void refreshStatus(false)}
                  >
                    Re-check status
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <Spinner className="size-3.5 shrink-0" />
                  <span>
                    Tailscale is connected. Waiting for your HTTPS address to become ready…
                  </span>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void refreshStatus(false)}
                  >
                    Check now
                  </Button>
                </div>
              </>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Checking automatically every few seconds while this screen is open.
          </p>
        </div>

        <div className="flex flex-col items-center gap-2 rounded-lg bg-muted/25 p-3 text-center sm:w-[172px]">
          <p className="text-xs font-medium text-foreground">{ios ? "On your iPhone" : "On your Android phone"}</p>
          <div className="rounded-lg bg-white p-1.5">
            <QRCodeSvg
              value={phoneDownload}
              size={104}
              level="M"
              marginSize={1}
              title="Tailscale"
            />
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Install Tailscale and sign in with the same account.
          </p>
        </div>
      </div>
    );
  };

  const pairingStep = (
      <div className="px-4 py-3.5">
        <div className="flex items-start gap-3">
          {pairOnly || guided ? null : <StepMarker step={3} done={false} muted={!tailscaleReady} />}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p
                  className={
                    tailscaleReady
                      ? "text-[13px] font-medium text-foreground"
                      : "text-[13px] font-medium text-muted-foreground"
                  }
                >
                  Scan pairing QR in Rubato
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {tailscaleReady
                    ? "Open Rubato on your phone, tap Add environment, and scan this QR code."
                    : "Finish step 2 first. Pairing requires Tailscale so your phone stays connected away from home."}
                </p>
              </div>
              {tailscaleReady && !activePairingUrl ? (
                <Button
                  size="sm"
                  variant="default"
                  disabled={busyAction !== null}
                  onClick={() => void handleCreatePairingQr()}
                >
                  {busyAction === "pair" ? (
                    <>
                      <Spinner className="size-3.5" />
                      Creating QR…
                    </>
                  ) : (
                    <>
                      <QrCodeIcon className="size-3.5" />
                      {pairingExpired ? "Create new QR" : "Create pairing QR"}
                    </>
                  )}
                </Button>
              ) : null}
            </div>

            {tailscaleReady && pairingExpired ? (
              <p className="mt-2 text-xs text-warning">
                This pairing QR expired after 5 minutes. Create a new one to pair.
              </p>
            ) : null}

            {tailscaleReady && activePairingUrl ? (
              <div className="mt-3 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                <div className="shrink-0 rounded-lg bg-white p-2">
                  <QRCodeSvg
                    value={activePairingUrl}
                    size={160}
                    level="M"
                    marginSize={1}
                    title="Rubato Tailscale pairing QR code"
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Make sure Tailscale is turned on on your phone too, then scan this QR inside the Rubato app. Valid for 5 minutes.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => copyPairingUrl(activePairingUrl)}
                    >
                      <CopyIcon className="size-3" />
                      {pairingCopied ? "Copied" : "Copy pairing link"}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busyAction !== null}
                      onClick={() => void handleCreatePairingQr()}
                    >
                      <RefreshCwIcon className="size-3" />
                      Create new QR
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
  );
  if (pairOnly) return pairingStep;
  if (guided) {
    const download = ios ? setup?.testflightUrl : apkUrl;
    if (!installed) return (
      <div className="flex flex-col items-center gap-3 py-3 text-center">
        {download && <QRCodeSvg value={download} level="M" marginSize={4} size={174}
          title={ios ? "TestFlight" : "Rubato.apk"} />}
        <h3 className="text-base font-semibold">Install Rubato</h3>
        <p className="max-w-xs text-sm text-muted-foreground">
          {ios ? download ? "Scan to install Rubato in TestFlight." : "Open your TestFlight invitation on your iPhone to install Rubato."
            : "Scan with your phone camera to download and install Rubato.apk. Works on any network."}
        </p>
        {download && <div className="flex gap-2">
          <Button variant="ghost" size="sm" onClick={() => openExternalUrl(download)}>Open download</Button>
          <Button variant="ghost" size="sm" onClick={() => copyApkUrl(download)}>{apkCopied ? "Copied" : "Copy download link"}</Button>
        </div>}
        <Button onClick={() => setInstalled(true)}>Continue after installation</Button>
      </div>
    );
    return <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{tailscaleReady ? "Tailscale remote access is ready" : "Set up Tailscale for remote access"}</h3>
        <Button variant="ghost" size="sm" disabled={loading || !readyEnvironmentId} onClick={() => void refreshStatus(false)}>
          <RefreshCwIcon className="size-3.5" />Refresh
        </Button>
      </div>
      {!readyEnvironmentId ? <p className="text-sm text-muted-foreground">Reconnect this computer to pair your phone.</p> : renderTailscaleBody()}
      {tailscaleReady ? pairingStep : onAccess && isDesktopApp && <Button variant="outline" size="sm" onClick={onAccess}>Manage Tailscale HTTPS</Button>}
      <Button variant="ghost" size="sm" onClick={() => setInstalled(false)}>Back to installation</Button>
    </div>;
  }

  return (
    <RubatoSettingsGroupSection
      id="rubato-phone-connect"
      title="Connect Android phone"
      headerAction={
        <Button
          size="xs"
          variant="ghost"
          disabled={loading || !readyEnvironmentId}
          onClick={() => void refreshStatus(false)}
        >
          <RefreshCwIcon className={loading ? "size-3 animate-spin" : "size-3"} />
          Refresh
        </Button>
      }
      footer={
        setup?.testflightUrl
          ? "Works anywhere over Tailscale once paired."
          : "iPhone (TestFlight) public invite link is coming soon. Android APK works now."
      }
    >
      {/* Step 1: Install Rubato Android APK */}
      <div className="px-4 py-3.5">
        <div className="flex items-start gap-3">
          <StepMarker step={1} done={apkCollapsed} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                  <AndroidIcon className="size-3.5 shrink-0" />
                  <span>Install Rubato on your Android phone</span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Scan with your phone camera to download and install Rubato.apk. Works on any network.
                </p>
              </div>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setApkCollapsed((prev) => !prev)}
              >
                {apkCollapsed ? (
                  <>
                    Show APK QR
                    <ChevronDownIcon className="size-3.5" />
                  </>
                ) : (
                  <>
                    Hide APK QR
                    <ChevronUpIcon className="size-3.5" />
                  </>
                )}
              </Button>
            </div>

            {!apkCollapsed ? (
              <div className="mt-3 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                <div className="shrink-0 rounded-lg bg-white p-2">
                  <QRCodeSvg
                    value={apkUrl}
                    size={128}
                    level="M"
                    marginSize={1}
                    title="Rubato Android APK download link"
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    If Android asks about installing from your browser, allow it once to install Rubato.
                  </p>
                  {setup?.apk.releaseVersion ? (
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      Version v{setup.apk.releaseVersion}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="xs" variant="outline" onClick={() => openExternalUrl(apkUrl)}>
                      <ExternalLinkIcon className="size-3" />
                      Download APK
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => copyApkUrl(apkUrl)}>
                      <CopyIcon className="size-3" />
                      {apkCopied ? "Copied" : "Copy APK link"}
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Step 2: Prepare Tailscale (mandatory for away-from-home access) */}
      <div className="px-4 py-3.5">
        <div className="flex items-start gap-3">
          <StepMarker step={2} done={tailscaleReady} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-foreground">
                  {tailscaleReady
                    ? "Tailscale remote access is ready"
                    : "Set up Tailscale for remote access"}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {tailscaleReady
                    ? tailscaleHttpsUrl
                    : "Tailscale is a free private tunnel so your phone reaches this computer even outside your Wi-Fi."}
                </p>
              </div>
              {tailscaleReady ? renderTailscaleBody() : null}
            </div>
            {!tailscaleReady ? renderTailscaleBody() : null}
            {statusError && tailscaleState !== null ? (
              <p className="mt-2 text-xs text-destructive">{statusError}</p>
            ) : null}
          </div>
        </div>
      </div>

      {pairingStep}
    </RubatoSettingsGroupSection>
  );
}
