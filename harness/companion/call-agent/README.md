# Companion calls

A live voice call with a companion. LiveKit carries the audio and decides when the caller has
finished a turn; the companion's own session decides every word through its call bridge
(`harness/pi-runtime/features/companion-home/call.mjs`). Nothing in this package composes speech,
so a call sounds like the companion and says only what it said.

```
caller ─ audio ─▶ LiveKit server (local)
                     │
                     ▼
                call worker (agent.mjs)
                ├ end of turn: local VAD + turn detector v1 (local v1-mini fallback)
                ├ transcription: ElevenLabs scribe_v3_live default (OpenAI fallback, or macOS on-device Speech)
                ├ words: the companion's session, sentence by sentence (bridge.mjs)
                └ voice: Fish Audio with the companion's voice-reply settings
```

## Run

The engine runs it as the resident service `call` whenever a companion has `call.enabled`
(`service.mjs`, listed in `pi-server/src/resident-services.mjs`); the engine's main thread owns
LiveKit and the worker. An engine that crashes cannot stop them, so each stack writes their pids to
`~/.rubato/call/processes.json` and the next one stops what is still running there before it takes
the ports (`leftovers.mjs`). Without LiveKit or `npm install` here the service stays idle and says
why in the engine log. `node run.mjs` runs the same stack in a terminal.

The control surface (`control.mjs`) listens on <http://127.0.0.1:18790/> with a test page. The app
reaches it through its own authenticated route. The LiveKit key pair is made once in
`~/.rubato/call/livekit.yaml`; each call is a file under `~/.rubato/call/calls/`; process logs are in
`~/.rubato/call/logs/`; each spoken turn's timing is appended to `~/.rubato/call/latency.jsonl`, and each pause the turn detector
judged (its end-of-turn probability, the language threshold, the words so far) to `turn-ends.jsonl`.

## Calls both ways

- The person dials (`POST /dial`): the call is live at once.
- A companion calls with its `call_user` tool (`POST /ring`): every device of the person rings
  (`GET /live`), the first to answer (`POST /answer`) takes the call and any later answer is refused
  as answered elsewhere. Unanswered after 40 s it is missed; `POST /decline` declines. The tool
  returns which, and on a pickup the companion speaks first.
- The worker reports what each side said and the end (`POST /event`), so every call keeps its
  transcript for the room's call card (`GET /calls`).

`RUBATO_CALL_ECHO=1` repeats what was heard instead of reaching the companion, to test the audio
path without touching its conversation.

## Calls from the phone

LiveKit's signalling listens on loopback. For a phone or another Mac on the person's tailnet the
service maps one Tailscale Serve HTTPS port, `https://<mac>.<tailnet>.ts.net:7443` → `127.0.0.1:7880`
(`remote.mjs`; `RUBATO_CALL_REMOTE_PORT` moves it). Serve answers only inside the tailnet, never
through Funnel, and a port another tool already serves is left alone with the reason in the engine
log. The mapping is retried every 15 s until Tailscale runs, checked every minute after (a stopped
Tailscale withdraws the URL, a removed mapping is made again) and stays when the service stops.

A join (`/dial`, `/answer`) carries both addresses; the app's route (`t3-integration` `src/call/service.mjs`)
hands this Mac's own app the loopback one and a device that came through Tailscale the tailnet one,
and refuses a remote dial or answer with the reason (`GET /reach`) before the call starts when there
is none. Media goes to the Mac's interface addresses, the Tailscale one included.

Each call record carries `uuid` (the phone's CallKit id), `title` (the companion's name) and, for a
companion's ring, `ringUntil`. Every change goes to the push relay's Mac sender
(`harness/push-relay/mac/sender.mjs`), which sends the phone's VoIP push for a ring; without it calls
still ring every open app.

## Turn detector

The full `v1` model sends the caller's audio to LiveKit Inference through the Rubato gateway.
With `LIVEKIT_INFERENCE_API_KEY` and `LIVEKIT_INFERENCE_API_SECRET`, or a key pair in
`~/.rubato/call/livekit-cloud.json` (`apiKey`, `apiSecret`), the worker connects directly.
The local `v1-mini` model takes over if cloud detection fails, or starts immediately when
there are no personal credentials and `RUBATO_AI_GATEWAY_URL=off`.

## Words the transcription expects

The companion's title and labels (`call.companionLabel`, `call.userLabel`) plus `call.keywords`, a
list of names and terms the person says often, go to transcription as hints.

## Voice engines

Voice replies and calls use a personal Fish key when available. Live transcription likewise
prefers personal keys for the selected providers. Each uses the built-in Rubato AI gateway
when its key is missing, unless `RUBATO_AI_GATEWAY_URL=off`.

### macOS on-device transcription (`liveProvider: "macos"`)

On macOS, setting `liveProvider` to `"macos"` in `~/.rubato/voice.json` (or `RUBATO_CALL_STT_PROVIDER=macos`
for calls only) switches call transcription to Apple's on-device Speech framework via the native helper
(`macos-stt/main.swift`, bundled at `vendor/macos-stt/rubato-macos-stt`). No call audio is sent to cloud
STT providers and no ElevenLabs/OpenAI key is required.

- On macOS 26+ when compiled with the macOS 26 SDK (such as Rubato's `macos-26` release builds), the helper
  prefers Apple's official `SpeechAnalyzer` / `SpeechTranscriber` streaming engine when the requested
  locale's on-device model is installed.
- On macOS 13.5–15 (or when compiled with an older local SDK such as macOS 15.4), it falls back cleanly to
  Apple's official `SFSpeechRecognizer` with `requiresOnDeviceRecognition = true`.
- Local builds can compile the helper with `node harness/companion/call-agent/macos-stt/build.mjs` and
  override its path with `RUBATO_MACOS_STT_BIN`.
- Composer dictation in the web/mobile UI still uses cloud live tokens (`auto`) when `liveProvider` is `"macos"`.

The page offers each companion's voice-reply setting first, then other engines to compare by ear,
all in the companion's own voice: Fish `s2.1-pro` and `drama-3`, and ElevenLabs `eleven_v4_turbo`
and `eleven_v4`. ElevenLabs needs a key (`ELEVENLABS_API_KEY` or `~/.config/elevenlabs/api_key`)
and a voice chosen there for that companion (`call.elevenlabsVoiceId` in its profile). Picking an
engine changes that call only.

## Which companions can be called

A companion needs both, and the page says which is missing:

- A [call listener](../README.md), enabled by default for Segno. The bridge starts with the companion's session.
- A Fish voice for replies (messenger settings `voice.voiceId`). Segno has a built-in voice
  and uses `drama-3` by default. An explicit `null` clears the voice. Other companions need their own voice.

## Behaviour worth knowing

- Turns are sent once, never speculatively: a speculative turn would land in the companion's real
  conversation.
- A heard line steers into whatever the companion is doing, as a chat message does. Cutting in stops
  its voice and aborts only a pure, unspoken ghost generation (before any speech or tool starts);
  active tool work and hanging up are never aborted.
- When the person cuts off a reply, the worker sends how long it played and replies of this call
  that played in full (`cutFrom`); the bridge calculates the heard prefix on a word boundary and
  appends a hidden system cut-in note right ahead of the person's next line (never mutating past
  messages, so the prompt cache stays intact).
- The companion speaks whenever the call is open. Its first `call_say` after a heard line answers
  that line; any later one, while it keeps working, comes over the open call stream as `say` /
  `say_end` and plays once the person is not talking (`createSpeechBetween` in `bridge.mjs`).
- Silences carry small low tones on their own `background_audio` track (`cues.mjs`): one note when
  a turn goes to the companion, one note while it works in silence (3.5 s in, then every 4 s,
  strong-soft-soft), three falling notes when it hands work to another session or agent. The open
  call stream says when the companion works (`work`, `busy`) and hands off (`handoff`); cues never
  play over either voice. A silent bed keeps LiveKit's mixer alive, which otherwise ends after the
  first cue.
- The worker does not refuse calls when the Mac is busy (`loadFunc` is 0): one person, one call.
