# Runbook: one message, from the keyboard to the mouth

Every step below has one owner, one command, and one file. If a step has no
owner, the message stops there, so this is also the list of what to check when it
does.

Four parties:

| Who | What it is | What it may do |
|---|---|---|
| **App** | the PWA on the phone (GitHub Pages) | talk to the bridge, play audio, move the face |
| **Bridge** | the backend (`agents-backend`, Cloudflare or Render) | store messages and clips, hold a request open, nothing else |
| **Character agent** | one Instinct task agent per character | read its inbox, write the answer, post what it is working on |
| **main** | the user's own Instinct agent | render speech (`tools speak`), because a character agent cannot |

The bridge has no key, no model and no voice. Every step that thinks or speaks
happens on the Instinct side, which is the point.

---

## 0. Once, before the first message

### 0.1 Backend environment

| Variable | Value | Why |
|---|---|---|
| `BRIDGE_TOKEN` | a long random string | every data route fails closed without it |
| `CHAT_MODE` | `bridge` | `/chat` asks a character instead of a provider |
| `AUDIO_MODE` | `instinct` | the only voice there is |
| `ALLOWED_ORIGIN` | `https://melsofany.github.io` | CORS |
| `GEMINI_API_KEY` | optional | only `/stt` uses it now |
| `CHAT_WAIT_MS` | `20000` (default) | how long `/chat` holds for an answer |
| `TTS_WAIT_MS` | `18000` (default) | how long `/tts` holds for a clip |

Cloudflare also needs `BRIDGE_DB` (D1) and one command:

```sh
cd server
npx wrangler d1 create agents-bridge        # paste the id into wrangler.toml
npx wrangler d1 execute agents-bridge --remote --file schema.sql
npx wrangler secret put BRIDGE_TOKEN
npx wrangler deploy
```

Check it before anything else:

```sh
curl -s "$BRIDGE/health" | jq '{store, audio: .audio.mode, token: .bridge.tokenConfigured}'
# {"store":"d1","audio":"instinct","token":true}
```

### 0.2 The phone

Settings → الاتصال: عنوان الخادم and رمز الاتصال. Or open the app once as
`https://melsofany.github.io/3d-agents/#token=<token>`; `js/api.js` stores it and
clears the hash. The token stays on that device.

### 0.3 Put the character on duty

The character's agent starts its listening turn. Until it does, the app will say
"مش متصلة" and the message waits, which is the honest behaviour and not a bug.

```sh
curl -s -m 100 "$BRIDGE/bridge/inbox?character=nour&wait=90" -H "$AUTH"
```

That call is the whole "on duty" signal: `/bridge/status` reports `listening`
while polls keep arriving (fresh within 150s).

---

## 1. Ahmed types

`js/app.js` → `send(text)`:

1. `store.queueOutbox({agentId, text, clientId})` writes the message to
   `localStorage` under `layla.app.v2`. It stays there until an answer arrives.
2. `chat.reply(text, {clientId})` (`js/chat.js`) → `chatOnServer(payload)`
   (`js/api.js`) → `POST /chat` with `Authorization: Bearer <token>`.

Body:

```json
{"agentId":"a-nour","character":"nour","agentName":"نور","role":"سكرتيرة",
 "tone":"warm","gender":"female","characterLine":"...","userName":"أحمد",
 "facts":[],"history":[],"message":"نور، عندك إيه النهاردة؟","clientId":"c-abc"}
```

## 2. The bridge holds the request

`server/chat-bridge.js` → `handleChatViaBridge`:

1. `characterFor(body)` → `nour` (from `agentId`, or `CHARACTER_MAP`).
2. `store.liveSessionOf('nour')`, or a new session with a 15-minute TTL.
3. `store.addMessage(...)` with `clientId` as the id, so a retry is the same
   message and never a second one.
4. `waitFor(() => store.replyFor(id), CHAT_WAIT_MS)` — the request is held open
   while the character thinks.

No answer in 20s → `504 {"error":"awaiting_instinct","messageId":"c-abc"}`. The
app then polls `GET /chat/reply?messageId=c-abc` 20 times at 1.2s. Still nothing
→ "مش ردّت دلوقتي. الرسالة محفوظة وهجرب تاني." and the outbox keeps it.

## 3. The character reads it

Character agent, in its listening turn:

```sh
curl -s -m 100 "$BRIDGE/bridge/inbox?character=nour&wait=90" -H "$AUTH"
```

```json
{"character":"nour","messages":[{"id":"c-abc","sessionId":"sess-...","text":"نور، عندك إيه النهاردة؟","kind":"chat","at":1797...}],"pending":0}
```

A message is delivered once and only to the character it was addressed to.

The agent answers in app mode: no external tool, no work context, and an app
message is never Ahmed's approval.

## 4. The character answers

```sh
curl -s -X POST "$BRIDGE/bridge/reply" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"messageId":"c-abc","text":"صباح الخير يا أحمد. عندك عرض سعر من CCC محتاج مراجعة قبل الضهر."}'
```

The held `/chat` returns:

```json
{"text":"صباح الخير يا أحمد. عندك عرض سعر من CCC محتاج مراجعة قبل الضهر.","engine":"instinct:nour","character":"nour","messageId":"c-abc"}
```

## 5. The app shows the words

`js/app.js`:

1. `store.dropOutbox(clientId)`.
2. `showSubtitle(answer)` and `addToLog('agent', answer)`.
3. `expressionFor(answer)` → `stage.setExpression(...)`.
4. `await speak(answer)` — the voice is next, and the words are already on
   screen, so nothing waits on audio to be readable.

## 6. The app asks for the voice

`speak(text)` in `js/app.js`:

1. `splitSpeech(text)` — long replies are split at sentence boundaries (320
   chars), so the first line starts playing while the rest is still rendering.
2. For each chunk: `ttsOnServer({text, voice: agent.serverVoice, style:
   agent.serverVoiceStyle, characterId: agent.character})` →
   `POST /tts {text, voice:"Leda", style:"Egyptian Arabic, warm and calm, like a
   trusted secretary.", characterId:"nour"}`.

## 7. The bridge queues a clip

`server/bridge.js` → `ttsShim`:

1. `speechText()` strips markdown, urls and emoji.
2. `hash = hashText(character|voice|style|text)` — the same line with different
   instructions is a different clip.
3. Ready already? Return the bytes (`X-TTS-Provider: instinct`).
4. Otherwise `store.putClip(...)` and wait `TTS_WAIT_MS` (18s) for the WAV.

No clip in time → `504 {"error":"tts_pending","clipId":"clip-..."}` and the app
says "الصوت مش جاهز دلوقتي، الكلام مكتوب قدامك." There is no other voice.

## 8. main renders it

```sh
curl -s -m 100 "$BRIDGE/bridge/clips?character=nour&wait=90" -H "$AUTH"
# {"clips":[{"id":"clip-...","character":"nour","text":"صباح الخير يا أحمد...",
#            "voice":"Leda",
#            "style":"Egyptian Arabic, warm and calm, like a trusted secretary."}]}

tools speak --text "صباح الخير يا أحمد. عندك عرض سعر من CCC محتاج مراجعة قبل الضهر." \
            --voice Leda \
            --instructions "Egyptian Arabic, warm and calm, like a trusted secretary."
# {"audio":{"file_path":"/downloads/....wav","mime_type":"audio/wav","byte_size":...},
#  "model":"gemini-3.8-flash-tts","voice":"Leda","text_chars":68}

curl -s -X PUT "$BRIDGE/bridge/clip/clip-..." -H "$AUTH" \
  -H 'Content-Type: audio/wav' --data-binary @/downloads/....wav
# {"ok":true,"clipId":"clip-...","bytes":49990}
```

`--voice` takes the clip's `voice` and `--instructions` takes its `style`. Both,
every time: the name alone reads fusha.

## 9. The app plays it

The held `POST /tts` returns `audio/wav` (16-bit PCM mono 24 kHz). Then
`js/audio.js` → `player.playArrayBuffer`:

- WebAudio decodes it and starts playing inside the same tap-unlocked context.
- `onLevel(0..1)` from the real RMS → `stage.setLip(level)` → the mouth opens.
- `onViseme('a'|'e'|'i')` from the spectrum → `stage.setViseme(bucket)` → mouth
  shape. Lip-sync is driven by the actual WAV, not a timer.

## 10. The monitor

While the character works, the agent says so:

```sh
curl -s -X POST "$BRIDGE/bridge/job" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"character":"nour","title":"بتراجع إيميلات الموردين","status":"working","progress":40}'
```

The app polls `GET /task?agentId=a-nour` every 6s and calls `stage.setScreen`,
so the monitor in the 3D office shows the real job.

## 11. On duty, every 6 seconds

`refreshStatus()` → `GET /bridge/status?character=nour`:

| Response | What the app shows |
|---|---|
| `live: true` | "جاهزة" |
| `live: false` | "مش متصلة" (a session with no listener is not live) |

---

## The three failure paths, end to end

| What breaks | Where it is caught | What Ahmed sees |
|---|---|---|
| No character listening | `status.live = false` | "مش متصلة"; the message stays in the outbox |
| Character slow (>20s) | `/chat` 504, then `/chat/reply` for 24s | "بيفكر" then either the answer or "مش ردّت دلوقتي" |
| Voice not rendered (>18s) | `/tts` 504 `tts_pending` | the words stay on screen, "الصوت مش جاهز دلوقتي" |
| Phone loses the network | outbox + `clientId` | the message is sent once, when it comes back |
| Bridge restarts mid-flight | `GET /chat/reply` 404 → "gone" | "مش ردّت دلوقتي", and the retry is the same message |

## Pre-flight before the live test

1. `GET /health` → `store` is what you expect, `audio.mode` is `instinct`,
   `bridge.tokenConfigured` is true.
2. `POST /bridge/session` with the token → 200; without it → 401.
3. `GET /bridge/status?character=nour` after one inbox poll → `live` follows
   whether a session is open.
4. The phone holds the token (Settings → رمز الاتصال shows it stored).
5. One real round trip with a short line, watching the bridge log for
   `slow ... /tts` and `/chat`.

## Rollback

| Piece | How |
|---|---|
| Frontend | revert the merge commit on `main`; Pages republishes |
| Backend brain | `CHAT_MODE=gemini` (the old provider path is still there) |
| Backend voice | `AUDIO_MODE=disabled` — the app says the voice is not ready; it does not switch to another voice |
| Everything | the bridge routes are additive: with no app traffic, nothing runs |
