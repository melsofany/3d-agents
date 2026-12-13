# Agent backend (Cloudflare Worker)

One small worker that keeps every key out of the public app.

| Route | Body | Returns |
|---|---|---|
| `POST /chat` | `{agentId, agentName, role, tone, userName, facts[], history[], message}` | `{text, engine}` |
| `POST /tts` | `{text, voice, lang}` | `audio/wav` |
| `POST /stt` | multipart `audio` | `{text}` |
| `GET /health` | – | `{ok, tts, chat}` |

`/chat` uses OpenHands when `OPENHANDS_API_KEY` is set, otherwise Gemini text.
`/tts` uses Gemini TTS (`gemini-2.5-flash-preview-tts`) with the per-agent voice
the app sends (Kore / Leda for the female agents, Puck for the male one).
`/stt` transcribes a recording with Gemini.

## Deploy

```bash
cd server
npm i -g wrangler
wrangler login
wrangler secret put GEMINI_API_KEY      # Google AI Studio key
wrangler secret put OPENHANDS_API_KEY   # optional
wrangler deploy
```

Then paste the printed `https://agents-backend.<account>.workers.dev` into the
app's Settings → الخادم, and press done: the field runs `/health` and shows
whether chat and voice are wired.

## Cost (checked 2026-11)

- Gemini TTS, paid tier: **$10 per 1M audio tokens** (~$0.002–0.004 per short
  spoken reply). Free tier is free of charge, but Google states free-tier
  content may be used to improve their products, so keep private client text off
  it.
- Azure AI Speech alternative: `ar-EG` voices **Salma** (female) and **Shakir**
  (male), 0.5M neural characters/month free on F0.
- Google Cloud TTS: 4M characters/month free, but Arabic is `ar-XA` (MSA) only —
  no Egyptian voice.
- Amazon Polly: no Egyptian Arabic voice.
- Open models: NAMAA-Egyptian-TTS (MIT) and VoiceTut-TTS (Apache-2.0) can run on
  your own GPU with no meter.

Nothing here is committed with a key. `worker.js` reads everything from the
worker's environment.
