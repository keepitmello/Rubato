// Rubato: guided 3-step Android phone connection flow in Settings > Connections & Devices.
//   1. Install Rubato.apk via direct QR (works on any network)
//   2. Set up Tailscale on this computer and on the phone (required for away-from-home access)
//   3. Create and scan a Tailscale HTTPS pairing QR once step 2 turns green
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type AuthGrantScope,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LockIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { m as resolveMessage } from "../../i18n/messages";
import { readLocalApi } from "../../localApi";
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
import { resolveDesktopPairingUrl } from "./pairingUrls";
import { RubatoSettingsGroupSection } from "./RubatoSettingsPatterns";

const FALLBACK_APK_URL =
  "https://github.com/keepitmello/Rubato/releases/latest/download/Rubato.apk";
const FALLBACK_TAILSCALE_ANDROID_URL =
  "https://play.google.com/store/apps/details?id=com.tailscale.ipn";
const FALLBACK_TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
const FALLBACK_TAILSCALE_DNS_URL = "https://login.tailscale.com/admin/dns";
const POLL_INTERVAL_MS = 4_000;

function openExternalUrl(url: string) {
  const api = readLocalApi();
  if (api) void api.shell.openExternal(url).catch(() => window.open(url, "_blank", "noopener"));
  else window.open(url, "_blank", "noopener");
}

function StepNumber({
  step,
  done,
  locked = false,
}: {
  readonly step: number;
  readonly done: boolean;
  readonly locked?: boolean;
}) {
  if (done) {
    return <CheckCircle2Icon aria-hidden className="size-5 shrink-0 text-success" />;
  }
  if (locked) {
    return (
      <div
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-muted/50 text-muted-foreground"
      >
        <LockIcon className="size-3" />
      </div>
    );
  }
  return (
    <div
      aria-hidden
      className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-[11px] font-semibold text-foreground tabular-nums"
    >
      {step}
    </div>
  );
}

export function RubatoPhoneConnectWizard() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(primaryEnvironmentId);
  const readyEnvironmentId = Option.isSome(prepared) ? primaryEnvironmentId : null;

  const desktopBridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const desktopNetworkAccess = useEnvironmentQuery(
    desktopBridge ? desktopNetworkAccessStateAtom : null,
    resolveMessage,
  );

  const [setup, setSetup] = useState<RubatoMobileSetupStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<"install" | "open" | "pair" | null>(null);
  const [apkCollapsed, setApkCollapsed] = useState(false);
  const [pairingUrl, setPairingUrl] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const { copyToClipboard: copyApkUrl, isCopied: apkCopied } = useCopyToClipboard();
  const { copyToClipboard: copyPairingUrl, isCopied: pairingCopied } = useCopyToClipboard();
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });

  const refreshStatus = useCallback(
    async (silent = false) => {
      if (!readyEnvironmentId) return;
      if (!silent) setLoading(true);
      try {
        const res = await rubatoApp.mobileSetup(readyEnvironmentId);
        setSetup(res);
        setStatusError(null);
      } catch (error) {
        if (!silent) {
          setStatusError(error instanceof Error ? error.message : String(error));
        }
      } finally {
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

  const tailscaleState = setup?.tailscale.state ?? "not-installed";
  const tailscaleHttpsUrl =
    bridgeTailscaleHttps?.httpBaseUrl ??
    (setup?.tailscale.state === "ready" ? setup.tailscale.httpsUrl : null);
  const tailscaleReady = tailscaleHttpsUrl !== null;

  // Poll automatically while the person installs or signs in to Tailscale so step 2 turns green
  // without needing manual refreshes.
  useEffect(() => {
    if (!readyEnvironmentId || tailscaleReady) return;
    const timer = window.setInterval(() => {
      void refreshStatus(true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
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
      toastManager.add({
        type: "error",
        title: kind === "install" ? "Could not start Tailscale installer" : "Could not open Tailscale",
        description: error instanceof Error ? error.message : String(error),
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
      input: { label: "Android phone", scopes },
    });
    if (result._tag === "Success") {
      setPairingUrl(resolveDesktopPairingUrl(tailscaleHttpsUrl, result.value.credential));
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : "Could not create a pairing QR code.";
      toastManager.add({
        type: "error",
        title: "Could not create pairing QR",
        description: message,
      });
    }
    setBusyAction(null);
  };

  const apkUrl = setup?.apk.downloadUrl ?? FALLBACK_APK_URL;
  const tailscaleAndroidUrl = setup?.tailscale.androidAppUrl ?? FALLBACK_TAILSCALE_ANDROID_URL;
  const tailscaleDownloadUrl = setup?.tailscale.downloadUrl ?? FALLBACK_TAILSCALE_DOWNLOAD_URL;
  const tailscaleDnsUrl = setup?.tailscale.dnsAdminUrl ?? FALLBACK_TAILSCALE_DNS_URL;

  const renderTailscaleStepControl = () => {
    if (tailscaleReady) {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Popover>
            <PopoverTrigger render={<Button size="xs" variant="outline" />}>
              <QrCodeIcon className="size-3.5" />
              Phone Tailscale QR
            </PopoverTrigger>
            <PopoverPopup align="end">
              <div className="flex max-w-[220px] flex-col items-center gap-2.5 text-center">
                <PopoverTitle>Tailscale for Android</PopoverTitle>
                <p className="text-xs text-muted-foreground">
                  Install Tailscale on your Android phone and sign in with the same account.
                </p>
                <div className="rounded-lg bg-white p-2">
                  <QRCodeSvg
                    value={tailscaleAndroidUrl}
                    size={120}
                    level="M"
                    marginSize={1}
                    title="Tailscale for Android link"
                  />
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      );
    }

    return (
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-start">
        <div className="space-y-2.5">
          <div className="rounded-lg border border-border bg-muted/35 p-3">
            <p className="text-xs font-medium text-foreground">On this computer</p>
            {tailscaleState === "not-installed" ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">
                  Tailscale is not installed yet. Install it and sign in with Google, Apple, or Microsoft.
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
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
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openExternalUrl(tailscaleDownloadUrl)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    Download page
                  </Button>
                </div>
              </>
            ) : tailscaleState === "needs-login" ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">
                  Tailscale is installed, but not signed in yet. Open it and sign in to turn on remote access.
                </p>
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
                    Check again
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

        <div className="flex flex-col items-center gap-2 rounded-lg border border-border bg-muted/25 p-3 text-center sm:w-[172px]">
          <p className="text-xs font-medium text-foreground">On your Android phone</p>
          <div className="rounded-lg bg-white p-1.5">
            <QRCodeSvg
              value={tailscaleAndroidUrl}
              size={104}
              level="M"
              marginSize={1}
              title="Tailscale for Android Play Store link"
            />
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Install Tailscale and sign in with the same account.
          </p>
        </div>
      </div>
    );
  };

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
          <StepNumber step={1} done={apkCollapsed} />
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
                    Already installed
                    <ChevronUpIcon className="size-3.5" />
                  </>
                )}
              </Button>
            </div>

            {!apkCollapsed ? (
              <div className="mt-3 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                <div className="shrink-0 rounded-lg border border-border bg-white p-2">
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
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => openExternalUrl(apkUrl)}
                    >
                      <ExternalLinkIcon className="size-3" />
                      Download APK
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => copyApkUrl(apkUrl)}
                    >
                      <CopyIcon className="size-3" />
                      {apkCopied ? "Copied" : "Copy link"}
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
          <StepNumber step={2} done={tailscaleReady} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-foreground">
                  {tailscaleReady
                    ? "Tailscale remote tunnel is ready"
                    : "Set up Tailscale for remote access"}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {tailscaleReady
                    ? tailscaleHttpsUrl
                    : "Tailscale is a free private tunnel so your phone reaches this computer even outside your Wi-Fi."}
                </p>
              </div>
              {tailscaleReady ? renderTailscaleStepControl() : null}
            </div>
            {!tailscaleReady ? renderTailscaleStepControl() : null}
            {statusError ? (
              <p className="mt-2 text-xs text-destructive">{statusError}</p>
            ) : null}
          </div>
        </div>
      </div>

      {/* Step 3: Create and scan Tailscale HTTPS pairing QR */}
      <div className="px-4 py-3.5">
        <div className="flex items-start gap-3">
          <StepNumber step={3} done={false} locked={!tailscaleReady} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                  <SmartphoneIcon className="size-3.5 shrink-0" />
                  <span>Scan pairing QR in Rubato</span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {tailscaleReady
                    ? "Open Rubato on your Android phone, tap Add environment, and scan this QR code."
                    : "Finish step 2 first. Pairing requires Tailscale so your phone stays connected away from home."}
                </p>
              </div>
              {tailscaleReady && !pairingUrl ? (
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
                      Create pairing QR
                    </>
                  )}
                </Button>
              ) : null}
            </div>

            {tailscaleReady && pairingUrl ? (
              <div className="mt-3 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                <div className="shrink-0 rounded-lg border border-border bg-white p-2">
                  <QRCodeSvg
                    value={pairingUrl}
                    size={160}
                    level="M"
                    marginSize={1}
                    title="Rubato Tailscale pairing QR code"
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Make sure Tailscale is turned on on your phone too, then scan this QR inside the Rubato app.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => copyPairingUrl(pairingUrl)}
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
    </RubatoSettingsGroupSection>
  );
}
