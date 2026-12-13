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
| `POST /chat` | `{agentId, agentName, role, tone, userName, facts[], history[], message}` | `{text, engine}` — see `CHAT_MODE` below |
| `GET /chat/reply?messageId=` | – | `{state, text}`: the answer that was not ready in time |
| `POST /tts` | `{text, voice, characterId}` | `audio/wav` from Instinct, or `504 {error:'tts_pending', clipId}` |
| `POST /stt` | multipart `audio` | `{text}` |
| `GET /task?agentId=` | – | `{task}` for the monitor in the scene |
| `POST /task` | `{agentId, title, status, detail, progress}` | `{task}` |

### Who answers /chat

`CHAT_MODE=gemini` (default) keeps the provider path while the app still needs
it. `CHAT_MODE=bridge` sends the message into the mailbox for the character the
roster id maps to, waits `CHAT_WAIT_MS` (default 20s) for that character's
reply, and returns it with `engine: "instinct:<character>"`. If the character has
not answered, the route returns `504 {error:'awaiting_instinct', messageId}` and
the app picks the answer up from `GET /chat/reply`. There is no second brain: an
unanswered message is reported as unanswered, never answered by a provider in
the character's voice.

`CHARACTER_MAP` (JSON) overrides the roster map, which defaults to
`a-layla→nour`, `a-karim→siraj`, `a-hala→amin`, plus the six character slugs.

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
| `GET /bridge/status` | app | `{session, listening, live, lastSeenAt, expiresAt, pending}` for one character |

A message is only ever visible to the character it was addressed to: the inbox
route filters on `character`, and nothing in the mailbox is shared between two
characters.

## Voice

There is exactly one source of speech: Instinct's own TTS (Gemini). The server
calls no other provider and has no fallback.

A clip carries two things, not one: `voice` (a Gemini voice name such as `Leda`
or `Charon`) and `style`, the instructions that make it Egyptian. There is no
dedicated Arabic voice, so a name without its instructions reads fusha. Both are
stored with the clip and both are part of its cache key.

The renderer is the main agent: it reads `/bridge/clips` and runs
`tools speak --voice <voice> --instructions <style>`. A character agent has no
voice tool of its own, so it never renders audio. `POST /tts` keeps the shape the app
already expects: it queues the line, waits up to `TTS_WAIT_MS` (default 18s) for
Instinct to put the WAV in the mailbox, and returns it. If the clip is not ready
the answer is an explicit `504 tts_pending` with the `clipId` to fetch later.
`AUDIO_MODE=disabled` turns the route off completely.

## Storage

`BRIDGE_DB` (a Cloudflare D1 binding) holds the mailbox across restarts. Without
it the server uses an in-process store.

On a free Render instance that store is wiped by a deploy, a crash or a sleep.
An idle sleep costs nothing, because an idle service has nothing in flight; the
window that hurts is a restart in the middle of a message. Three things keep
that window small without any new account:

1. the app sends a `clientId`, so a retry is the same message and never a
   duplicate;
2. `GET /chat/reply?messageId=` (and `/bridge/turn`) recover an answer that
   arrived after the request timed out;
3. the app keeps its own outbox, so a pending message survives a restart on the
   phone even if it does not survive one on the server.

For real durability the mailbox needs a store that outlives the process: D1 on
Cloudflare (free), or a small Postgres on a paid Render instance.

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
