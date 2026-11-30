// Rubato: what the Tailscale HTTPS row says while this desktop has no Tailscale address. Rubato pairs
// phones through Tailscale by default, so a phone keeps reaching this desktop away from home; the same
// Wi-Fi is not the case to plan for (user 2026-12-01). Shown until Tailscale runs and signs in here.
import { useGT } from "gt-react";

const DOWNLOAD_URL = "https://tailscale.com/download";

/** `hint` is T3's own line for the state (Tailscale stopped, or Serve and Network access both off). */
export function RubatoTailscaleSetup({ hint }: { readonly hint: string }) {
  const gt = useGT();
  return (
    <span className="block space-y-1">
      <span className="block">{hint}</span>
      <span className="block">
        {gt(
          "Phones reach this desktop from anywhere through Tailscale. Install it here and on your phone, and sign in to both with the same account.",
        )}
      </span>
      <a
        href={DOWNLOAD_URL}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-foreground underline underline-offset-2"
      >
        {gt("Download Tailscale")}
      </a>
    </span>
  );
}
