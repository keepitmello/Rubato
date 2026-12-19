# Connect an external companion and check alerts

An external companion can read and direct all ordinary Rubato leads, including ones you started. Following a lead controls alerts. It doesn't limit access. Segno can stay off.

Ask Rubato to connect the agent by name. It needs network access to this computer through Tailscale HTTPS. If setup is unavailable, check that Tailscale Serve routes the root address to Rubato. Enter the two credentials in the client's private fields. The MCP credential lets it work with leads. The signal credential lets it check for pending events.

Test each part: list workspaces, read a lead, then give it a small job and wait for the completion alert. If only alerts fail, check which leads it follows and when it last checked for signals. A lost credential requires replacing both. Disable access to pause the connection, or delete it to revoke access while keeping the leads.
