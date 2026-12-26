// Rubato: the pairing link's address is Tailscale's by default, so a phone paired once keeps working
// away from home (tailscale-edits.mjs). A choice the person saved still wins.
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { expect, it } from "vite-plus/test";

import { endpointDefaultPreferenceKey, selectPairingEndpoint } from "@t3tools/client-runtime/environment-access";

const core = { id: "desktop-core", label: "This desktop", kind: "core", isAddon: false } as const;
const tailscale = { id: "tailscale", label: "Tailscale", kind: "private-network", isAddon: true } as const;

const lan = createAdvertisedEndpoint({
  provider: core, source: "desktop-core", id: "desktop-lan:http://192.168.1.20:3773", label: "Local network",
  httpBaseUrl: "http://192.168.1.20:3773", reachability: "lan", status: "available", isDefault: true,
});
const tailscaleIp = createAdvertisedEndpoint({
  provider: tailscale, source: "desktop-addon", id: "tailscale-ip:http://100.85.1.2:3773", label: "Tailscale IP",
  httpBaseUrl: "http://100.85.1.2:3773", reachability: "private-network", status: "available",
});
const tailscaleHttps = (status: "available" | "unavailable") =>
  createAdvertisedEndpoint({
    provider: tailscale, source: "desktop-addon", id: "tailscale-magicdns:https://mac.tail1234.ts.net",
    label: "Tailscale HTTPS", httpBaseUrl: "https://mac.tail1234.ts.net", reachability: "private-network", status,
  });

it("pairs through Tailscale HTTPS when Serve answers, over the home network marked default", () => {
  expect(selectPairingEndpoint([lan, tailscaleIp, tailscaleHttps("available")])?.label).toBe("Tailscale HTTPS");
});

it("falls back to the Tailscale IP while Serve does not answer, still not the home network", () => {
  expect(selectPairingEndpoint([lan, tailscaleIp, tailscaleHttps("unavailable")])?.label).toBe("Tailscale IP");
});

it("uses the home network only without Tailscale, and a saved choice wins over Tailscale", () => {
  expect(selectPairingEndpoint([lan])?.label).toBe("Local network");
  expect(selectPairingEndpoint([lan, tailscaleIp], endpointDefaultPreferenceKey(lan))?.label).toBe("Local network");
});
