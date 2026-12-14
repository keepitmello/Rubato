# Connect an external companion

Your companion can read and direct **all ordinary app leads** and search Rubato memory and intent records. That includes work you started yourself. Connect only an agent you trust: a lead can act on your files. Following controls alerts, not access.

1. Keep Rubato running. Connect the agent to your tailnet and allow it to reach Rubato's Tailscale HTTPS address. In **Settings › Companion › Add**, choose External, then Meta Muse or Generic MCP — or simply ask a Rubato session to connect it headlessly via `rubato-onboard external-companion add` (no Settings clicks or restart required). Segno can stay off.
2. Save both credentials when shown. The MCP token controls leads; the signal token can only check for pending work. If either is lost, rotate both and update the agent. Never paste tokens into chat or a URL.
3. Open the companion's settings. If setup is unavailable, check that Tailscale Serve routes `/` on the selected HTTPS port to this Rubato server, not another service. Copy the setup prompt to the agent. Enter credentials separately in its secure fields.
4. Ask the agent to list workspaces and read a lead. Then ask it to start a small task. For alerts on another lead, follow it from the lead menu. Settings shows followed leads and the latest successful calls since server startup.

The connector uses stateless Streamable HTTP `POST /rubato/external-companion/:id/mcp` with `Authorization: Bearer <MCP_TOKEN>`. A Hook can poll `GET /rubato/external-companion/:id/signal` with `X-Rubato-Signal-Token: <SIGNAL_TOKEN>` every ten seconds. Only `{hasPending, seq}` comes back. Neither route accepts browser origins or cookie authentication.

One server consumer reads T3's stored events. The existing SQLite database holds watch cursors and event references; the profile registry holds environment-bound token hashes. Finish, failure, stop and actionable requests wake the companion only on created or followed leads. While pending, run one worker, drain `list_events`, deduplicate by `eventId`, check `read_lead` and call `ack_event` after handling. Unacknowledged events survive sleep. Unfollow dismisses pending alerts. Disable blocks access and skips new events until re-enabled. Delete revokes the connection without deleting leads.

Use unique request IDs for new operations. Normal messages are follow-ups; steering targets a specific run and may arrive as a later turn. A stop requests interruption of one active run, never the human's queued input. Permission decisions stay in Rubato. Conversations never imported into the app, companion rooms, side chats and team members aren't leads.
