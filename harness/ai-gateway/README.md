# Rubato AI Gateway

Dedicated Cloudflare Worker (`rubato-ai-gateway.keepitmello.workers.dev`) that holds provider keys as Worker secrets and proxies only the narrow operations Rubato needs out of the box when a user has not configured a personal provider key:

| Endpoint | Pinned model(s) | Purpose |
| --- | --- | --- |
| `GET /health` | — | Health & configured status (never exposes secrets) |
| `POST /v1/embeddings` | `text-embedding-3-small` | Local `msearch` document & query embeddings |
| `POST /v1/translate-query` | `gpt-6-luna` | Short Korean-to-English search query translation (server-pinned prompt) |
| `POST /v1/rerank` | `gpt-6-luna` | Selective listwise reranking over top 15 `msearch` candidates (server-pinned prompt) |
| `POST /v1/voice/transcribe` | `scribe_v3` (default), `gpt-transcribe` (fallback) | Bounded audio file transcription (<= 10 MB) |
| `POST /v1/voice/live-token` | `scribe_v3_live` (default), `gpt-live-transcribe` (fallback) | Ephemeral live STT token (ElevenLabs single-use token or OpenAI `ek_...`) |
| `POST /v1/voice/cleanup` | `gpt-6-luna` | Post-dictation STT typo cleanup (server-pinned prompt) |
| `POST /v1/tts` | `drama-3` (default), `s2.1-pro`, `s2.1-pro-free` | Fish Audio voice notes (JSON) and LiveKit synthesis (MessagePack) |
| `GET /v1/tts/live` | Same as `/v1/tts` | Fish Audio WebSocket upgrade for live calls |
| `GET /v1/call/turn-detector/eot` | LiveKit Inference | Binary WebSocket for end-of-turn detection |
| `POST /v1/title` | `gpt-6-luna` | Session title from sampled messages (server-pinned prompt) |

## Turn detection and session titles

The Worker uses `LIVEKIT_INFERENCE_URL` (default `https://agent-gateway.livekit.cloud/v1`)
plus `/eot`. It reads `X-Rubato-Device-Id` or the `rubato-device:<deviceId>` issuer of the
client JWT only for quota accounting. It does not forward the token. Each upstream connection
uses a new ten-minute HS256 token with an inference-only grant. Sockets are capped at
65 minutes and 1 MiB per binary message.

`POST /v1/title` uses `OPENAI_API_KEY`. Send JSON (16 KiB maximum) with `picks` (1–16
objects with a positive integer `n` and 1–400 characters of `text`) and optional `current`
and `language` strings. The response has `model` and `title` (null for `none` or unparseable output).

Each route independently allows 30 requests/minute per device and IP, 500 requests or
connections per device per UTC day, and 5,000 globally. Override with
`DAILY_CALL_TURN_DETECTOR_SESSIONS_LIMIT` and `DAILY_TITLE_REQUESTS_LIMIT` or their `GLOBAL_` variants.
Both use the existing D1 table.

## Fish Audio

Set the `model` header to override the default. Send `X-Rubato-Device-Id` or, for LiveKit,
`Authorization: Bearer rubato-device:<deviceId>`. These are quota identifiers, not credentials.
The Worker builds fresh upstream headers and never forwards the caller's authorization.

HTTP bodies and client MessagePack frames are limited to 16 KiB and 2,000 Unicode characters
of speech each. A socket lasts at most 65 minutes or 10,000 client frames. Upgrades, HTTP requests
and live `start` events share a burst limit of 60/minute per device and IP.

D1 counts 50,000 characters, 1,000 synthesis requests (HTTP or live `start`) and 500 sockets
per device per UTC day. Global caps are 10× each. Override with `DAILY_VOICE_TTS_CHARS_LIMIT`,
`DAILY_VOICE_TTS_REQUESTS_LIMIT`, `DAILY_VOICE_TTS_SESSIONS_LIMIT` or their `GLOBAL_` variants.
An upgrade reserves the first character against that day's quota. Further text is charged before
forwarding. Over-budget requests return 429 before upgrade; active sockets close with code 1008.
The existing `daily_usage` schema needs no migration for these metrics.

## Operations

```bash
# Run local unit & security tests
npm install
npm test

# New databases only: apply D1 daily-quota migration
wrangler d1 migrations apply rubato-ai-gateway --remote

# Deploy Worker
wrangler deploy

# Set or rotate Worker secret (never echo key to logs)
wrangler secret put OPENAI_API_KEY
wrangler secret put ELEVENLABS_API_KEY
wrangler secret put FISH_API_KEY
wrangler secret put LIVEKIT_INFERENCE_API_KEY
wrangler secret put LIVEKIT_INFERENCE_API_SECRET
```
