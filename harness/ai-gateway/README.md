# Rubato AI Gateway

Dedicated Cloudflare Worker (`rubato-ai-gateway.keepitmello.workers.dev`) that holds the owner's `OPENAI_API_KEY` as a Worker secret and proxies only the narrow operations Rubato needs out of the box when a user has not configured a personal OpenAI API key:

| Endpoint | Pinned model(s) | Purpose |
| --- | --- | --- |
| `GET /health` | — | Health & configured status (never exposes secrets) |
| `POST /v1/embeddings` | `text-embedding-3-small` | Local `msearch` document & query embeddings |
| `POST /v1/translate-query` | `gpt-6-luna` | Short Korean-to-English search query translation (server-pinned prompt) |
| `POST /v1/rerank` | `gpt-6-luna` | Selective listwise reranking over top 15 `msearch` candidates (server-pinned prompt) |
| `POST /v1/voice/transcribe` | `scribe_v3` (default), `gpt-transcribe` (fallback) | Bounded audio file transcription (<= 10 MB) |
| `POST /v1/voice/live-token` | `scribe_v3_live` (default), `gpt-live-transcribe` (fallback) | Ephemeral live STT token (ElevenLabs single-use token or OpenAI `ek_...`) |
| `POST /v1/voice/cleanup` | `gpt-6-luna` | Post-dictation STT typo cleanup (server-pinned prompt) |

## Operations

```bash
# Run local unit & security tests
npm test

# Apply D1 daily-quota migration
wrangler d1 migrations apply rubato-ai-gateway --remote

# Deploy Worker
wrangler deploy

# Set or rotate Worker secret (never echo key to logs)
wrangler secret put OPENAI_API_KEY
wrangler secret put ELEVENLABS_API_KEY
```
