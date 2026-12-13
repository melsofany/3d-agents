# Agent backend

One small server that keeps every key out of the public app, and holds the
mailbox Instinct answers from.

## Routes

Every route except `GET /health` needs the shared token:
`Authorization: Bearer $BRIDGE_TOKEN` (or `X-Bridge-Token`). With no
`BRIDGE_TOKEN` set the server refuses everything, because a public app that
answers anyone is exactly what the token exists to stop.

| Route | Body | Returns |
|---|---|---|
| `GET /health` | – | store kind, audio mode, bridge state, chat providers |
| `POST /chat` | `{agentId, agentName, role, tone, userName, facts[], history[], message}` | `{text, engine}` |
| `POST /tts` | `{text, voice, characterId}` | `audio/wav` from Instinct, or `504 {error:'tts_pending', clipId}` |
| `POST /stt` | multipart `audio` | `{text}` |
| `GET /task?agentId=` | – | `{task}` for the monitor in the scene |
| `POST /task` | `{agentId, title, status, detail, progress}` | `{task}` |

### The bridge (the Instinct mailbox)

| Route | Who calls it | What it does |
|---|---|---|
| `POST /bridge/session` | app | `{character, ttlMinutes}` → `{sessionId, expiresAt}`. One live session per character; a new one replaces the old |
| `POST /bridge/say` | app | `{character, text, sessionId?, clientId?}` → `{messageId}`. `clientId` makes the call idempotent |
| `GET /bridge/turn` | app | `?messageId=&wait=25` long-polls until the reply lands |
| `GET /bridge/inbox` | agent | `?character=&wait=90` long-polls and claims the next messages for that character only |
| `POST /bridge/reply` | agent | `{messageId, text, clipId?}` |
| `POST /bridge/close` | app | `{sessionId}` |
| `GET /bridge/clips` | agent | `?character=&wait=90` → speech still waiting to be rendered |
| `PUT /bridge/clip/:id` | agent | the WAV bytes |
| `GET /bridge/clip/:id` | app | the WAV bytes, or `202` while it is still rendering |
| `GET/POST /bridge/job` | both | what a character is working on, for the monitor |

A message is only ever visible to the character it was addressed to: the inbox
route filters on `character`, and nothing in the mailbox is shared between two
characters.

## Voice

There is exactly one source of speech: Instinct's own TTS (Gemini). The server
calls no other provider and has no fallback. `POST /tts` keeps the shape the app
already expects: it queues the line, waits up to `TTS_WAIT_MS` (default 18s) for
Instinct to put the WAV in the mailbox, and returns it. If the clip is not ready
the answer is an explicit `504 tts_pending` with the `clipId` to fetch later.
`AUDIO_MODE=disabled` turns the route off completely.

## Storage

`BRIDGE_DB` (a Cloudflare D1 binding) holds the mailbox across restarts. Without
it the server uses an in-process store: fine for a single Render instance, and
wiped on every deploy or sleep.

## Deploy

Cloudflare (recommended: no cold start, and D1 keeps the mailbox):

```bash
cd server
npx wrangler d1 create agents-bridge          # paste the id into wrangler.toml
npx wrangler d1 execute agents-bridge --remote --file schema.sql
npx wrangler secret put BRIDGE_TOKEN
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

Render:

```bash
# blueprint: ../render.yaml (rootDir server, startCommand npm start)
# set BRIDGE_TOKEN, GEMINI_API_KEY and OPENHANDS_API_KEY in the dashboard
```

## Tests

```bash
npm test     # node --test: the mailbox flow, the isolation rules, the token
             # gate, the audio shim, and the /screen relevance filter
```

## Cost notes (checked 2026-11)

- Gemini TTS, paid tier: **$10 per 1M audio tokens** (~$0.002–0.004 per short
  spoken reply). Free-tier content may be used to improve Google's products, so
  keep private client text off it.
- Cloudflare Workers + D1 free tier covers this comfortably (100k requests a
  day; the mailbox is a few hundred writes).
- A free Render instance sleeps after 15 idle minutes, and the first request
  after that costs 10–60s.

Nothing here is committed with a key. Every secret is read from the environment.
