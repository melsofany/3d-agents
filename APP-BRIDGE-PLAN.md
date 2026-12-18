# Wiring the app to the bridge

Applied on `instinct-integration`, not merged and not deployed. The roster is
two characters (نور on the female face, سراج on the male one) until the other
models exist; أمين and the rest are a data edit away.

The shape of the change: the app stops asking a provider for an answer, and
starts asking a character. Everything that made the app feel alive stays; what
goes away is every path where something other than the character answers.

Verified before this was written: 29 tests (`npm test`), the home screen and
the settings sheet rendered in a real Chrome, and
`grep -rn speechSynthesis js/ index.html` comes back empty.

## Order

1. `js/api.js` (no coordination needed, it is the bridge client)
2. `js/memory.js` (roster + outbox storage)
3. `js/chat.js` (stop falling back to the local engine)
4. `js/app.js` (pending replies, status, outbox flush, no device voice)
5. `js/voice.js` (output side removed, input side kept)
6. `index.html` (settings rows: token in, device-voice picker out)

## js/memory.js

- `seedAgents()` is two characters, each with the `character` slug the bridge
  routes by:
  | avatar | name | character | role |
  |---|---|---|---|
  | `layla` (female) | نور | `nour` | سكرتيرة |
  | `karim` (male) | سراج | `siraj` | توريد وتسعير |
- Why not three: the bundled faces are two female and one male, and every
  character except نور is male. A third slot would put أمين the accountant on
  either a woman's body or a duplicate of سراج's. He waits for his model; adding
  him later is one entry in `seedAgents()` plus a GLB.
- `migrateRoster()`: a device still holding `a-layla/a-karim/a-hala` with empty
  facts and empty history is renamed in place to the new three. A device with
  real memory keeps its agents and gets a `character` slug from a small map, so
  nobody loses what a character remembers.
- Outbox, in the same store:
  - `queueOutbox({ agentId, text, clientId, at })`
  - `outbox(agentId)` → the messages still owed an answer
  - `dropOutbox(clientId)`
  - capped at 20 entries per character, oldest dropped first.

## js/api.js

- `chatReply(messageId)` → `GET /chat/reply`
- `bridgeStatus(character)` → `GET /bridge/status`
- `ttsOnServer({ ..., characterId })` passes the slug through
- `chatOnServer` returns `{ ok:false, error:'awaiting_instinct', messageId }` for
  a 504 so the caller can tell "still thinking" from "broken"

## js/chat.js

- `#askServer` sends `character: agent.character` and `clientId`.
- `reply()` stops falling through to `#local()` on any server failure. The local
  rule engine stays reachable only when no server is configured at all
  (`error:'no-server'`). A character with no answer is reported as having no
  answer, never answered by the rule engine in its voice.

## js/app.js

- `send()`: `chat.reply` can now return `{ pending: true, messageId }`.
  `awaitReply(messageId)` polls `chatReply` every 1.2s for up to 25s, keeping
  the status on "بيفكر", then either speaks the answer or says
  "مش ردّت دلوقتي، هجرب تاني" and leaves the message in the outbox.
- `speak()`: the `if (!spokeAny) voice.speak(...)` block is deleted. When no
  chunk plays, the subtitle says "الصوت مش جاهز دلوقتي" and the words stay on
  screen. This is what makes the audio shim safe to deploy.
- `startTaskPolling()` gains `refreshStatus()`: `bridgeStatus(character)` every
  6s sets the status to "مش متصلة" when the character has no live session, so
  nobody waits on a reply that has nobody behind it.
- Outbox: `send()` writes the message before the first request and drops it only
  after an answer arrives. `openAgent()` flushes the outbox for that character;
  a `window.addEventListener('online', flush)` and a 20s retry cover a dropped
  connection.
- `ttsOnServer` calls gain `characterId: agent.character`.
- `fillVoiceList()` and the `setVoiceName` row go, because there is no device
  voice to pick.

## js/voice.js

- Keep `listen`, `stopListening`, `recognitionSupported` (input).
- Delete `speak`, `cancel`, `unlock` and the `pickVoice`/`listVoices` helpers
  that only fed the device voice. Nothing in the app may call
  `window.speechSynthesis` afterwards; a grep for it should come back empty.

## index.html

- Global settings: add "رمز الاتصال" bound to `setBridgeToken()`.
- Agent settings: drop the "صوت الجهاز" and "صوت الخادم" rows; the voice is
  Instinct's and belongs to the character, not to the device.

## What the person sees when things go wrong

| Situation | Before | After |
|---|---|---|
| Character has no live session | waits, then a local canned line | "مش متصلة" and the message waits in the outbox |
| Instinct is slow | device voice reads a canned reply | "بيفكر" then the real answer, or an honest "مش ردّت" |
| Audio not rendered yet | device voice speaks | text on screen, "الصوت مش جاهز دلوقتي" |
| Phone loses the network | the message is lost | the message waits and is sent once |

## Deploy order and rollback

1. Set `BRIDGE_TOKEN` on the backend first: every data route fails closed
   without it.
2. Deploy the backend with `CHAT_MODE=gemini` (unchanged behaviour).
3. Deploy the frontend and the backend together with `CHAT_MODE=bridge`.
4. Rollback: the frontend rolls back with a revert of its merge commit; the
   backend with `CHAT_MODE=gemini` alone. `AUDIO_MODE=disabled` is not a
   rollback, it is a mute.

## What shipped, against the plan

| Planned | Done |
|---|---|
| roster of characters with bridge slugs | yes, two |
| outbox in the same batch | yes, `Store.outbox/queueOutbox/dropOutbox`, capped at 20 per character |
| pending replies | yes, `awaitReply()` polls `/chat/reply` 20 times at 1.2s |
| no device voice | yes, `speak()` fallback deleted, `voice.js` is input-only |
| on-duty status | yes, `refreshStatus()` on the same 6s timer as the monitor |
| token field | yes, `#setBridgeToken`, stored on the device only |
| `setServerVoice` / `setVoiceName` / `setPitch` / `setRate` rows | removed, with their listeners |

## Check before it counts as done

1. Each of the three characters answers, and only its own conversation moves.
2. A message sent to نور never shows up when سراج is open.
3. With no session live, the app says "مش متصلة" and the message survives a
   reload.
4. Airplane mode mid-send, then back: exactly one answer, no duplicate.
5. With no Instinct listening, the reply appears as text and the app never
   speaks in a device voice.
6. `grep -r speechSynthesis js/` returns nothing.
