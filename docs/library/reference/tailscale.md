# When the phone cannot reach the desktop

Ask for the Tailscale status on the desktop. Being on the same Wi-Fi is only part of the picture. Rubato uses a private HTTPS address that your phone can also reach away from home.

- **Stopped or signed out:** open Tailscale and connect both devices to the same network. If approval is pending, the network administrator needs to approve the device.
- **HTTPS needed:** enable MagicDNS and HTTPS certificates in the Tailscale DNS settings.
- **Waiting for Serve:** check that the address routes to this desktop's Rubato service. Check again once the route is active.

For a previously paired phone, try reopening a thread once the desktop is awake and reachable. Issuing another pairing code won't repair a broken network route.
