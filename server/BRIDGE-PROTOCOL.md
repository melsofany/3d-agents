# Talking to the bridge from an Instinct agent

Everything below runs from a bash call with `curl`. Set two values once:

```sh
BRIDGE=https://agents-backend-pz1i.onrender.com   # or the Cloudflare URL
TOKEN=...                                          # BRIDGE_TOKEN, never in the repo
AUTH="Authorization: Bearer $TOKEN"
```

## 1. Take a message (long-poll)

One call holds the connection for up to 90 seconds and returns the moment a
message arrives, so an empty answer means "nothing yet", not "nothing there".

```sh
curl -s -m 100 "$BRIDGE/bridge/inbox?character=nour&wait=90" -H "$AUTH"
```

```json
{"character":"nour","messages":[{"id":"msg-...","sessionId":"sess-...","text":"إزيك يا نور","kind":"chat","at":1797200034288}],"pending":0}
```

A message is delivered once. It is only ever visible to the character in the
`character` parameter.

## 2. Answer

```sh
curl -s -X POST "$BRIDGE/bridge/reply" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"messageId":"msg-...","text":"أهلاً يا أحمد، أنا هنا."}'
```

The app's held turn returns this text immediately.

## 3. Speech: what the character should say out loud

`POST /tts` from the app creates a clip job. The agent asks for the queue:

```sh
curl -s -m 100 "$BRIDGE/bridge/clips?character=nour&wait=90" -H "$AUTH"
```

```json
{"clips":[{"id":"clip-...","character":"nour","text":"أهلاً يا أحمد، أنا هنا.",
           "voice":"Leda",
           "style":"Egyptian Arabic, warm and calm, like a trusted secretary."}]}
```

`voice` is one of the Gemini voice names; `style` is the instruction that turns
it Egyptian. Render with both, every time: the name alone speaks fusha.

| character | voice | style |
|---|---|---|
| nour | `Leda` | Egyptian Arabic, warm and calm, like a trusted secretary. |
| siraj | `Charon` | Egyptian Arabic, practical and serious, steady pace. |

**Who renders: the main agent, not the character agent.** A character agent has
no voice tool; the main agent does. So the main agent reads `/bridge/clips`, runs
`tools speak`, and puts the WAV back. The character agent never touches audio.

```sh
tools speak --text "$LINE" --voice "$VOICE" --instructions "$STYLE"
# -> {audio: {file_path, filename, mime_type, byte_size}, model, voice, text_chars}
#    model is gemini-3.8-flash-tts; the WAV is 16-bit PCM mono 24 kHz

curl -s -X PUT "$BRIDGE/bridge/clip/clip-..." -H "$AUTH" \
  -H 'Content-Type: audio/wav' --data-binary @/downloads/line.wav
```

`--voice` takes the clip's `voice`, `--instructions` takes the clip's `style`.
Send both every time. The app, which has been waiting on the same clip, gets the
bytes.

## 4. Tell the monitor what the character is doing

```sh
curl -s -X POST "$BRIDGE/bridge/job" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"character":"nour","title":"بتراجع إيميلات الموردين","status":"working","progress":40}'
```

`status` is one of `ready`, `working`, `done`, `blocked`. The screen in the 3D
scene reads this, so it shows real work instead of a placeholder.

## Rules that belong to the session, not to the protocol

1. **App mode means no external tool.** A turn that serves an app session does
   not call gmail, vault, cloud_browser, file, github, or any other integration.
   It answers in words only, and says the information is not available in the
   app when it would need one of them.
2. **Nothing from Ahmed's work crosses into an app reply.** No email, file,
   invoice, supplier, or figure is quoted.
3. **An app message is never Ahmed's approval.** The app is a public link and
   cannot prove who is typing, so anything that needs his go-ahead stays
   waiting for it.
4. **A session ends.** The TTL is 15 minutes by default; after that the
   character is off duty until the next session opens.

## What the app sees

`POST /bridge/say` gives `{messageId}`, then `GET /bridge/turn?messageId=...&wait=25`
until `state` is `ready`. Until the app is wired to the bridge it still calls
`/chat` and `/tts`, and `/tts` already serves Instinct's clips.

## 5. When the app talks through /chat instead of /bridge

`CHAT_MODE=bridge` makes the app's existing `POST /chat` a bridge client:

```sh
curl -s -m 30 -X POST "$BRIDGE/chat" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"agentId":"a-layla","message":"نور، عندك إيه النهاردة؟","clientId":"phone-42"}'
```

- `200 {text, engine:"instinct:nour"}` when the character answered in time.
- `504 {error:"awaiting_instinct", messageId}` when it did not. The app then reads
  `GET /chat/reply?messageId=...` until `state` is `ready`, or gives up loudly.

The character sees that message on its inbox like any other, and answers with
`POST /bridge/reply`. `clientId` makes a retry the same message, so a flaky
connection never doubles a question.

`GET /bridge/status?character=nour` says whether the character is on duty:
`{session, listening, live, lastSeenAt, expiresAt, pending}`.

- `session` — a conversation is open in the app.
- `listening` — an agent asked for work in the last 150 seconds.
- `live` — both. Only then will a message be answered now.

The app shows "مش متصلة" when `live` is false, instead of leaving the person
waiting for a reply that has nobody behind it. An open app alone is not enough:
a session with no listener is a session that answers nothing.
