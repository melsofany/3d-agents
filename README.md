# الوكلاء — 3D Personal Agents (PWA)

A mobile-first web app (PWA) that puts a roster of 3D personal assistants on your phone.
Each agent has its own face, its own personality, its own memory and its own conversation.
Tap the agent, talk or type, and touch it: it reacts to where you touched.

Built for iPhone Safari and installed to the home screen.

## What works in this first version

- **Agent roster** — cards for each agent (avatar, name, role). Add an agent, delete one, or edit its name/role/tone. Everything is stored on the device.
- **3D character stage** — full-body human avatars (Microsoft Rocketbox) in a layered, warm-lit studio office with a skyline window, acoustic wood wall, shelves, desk props and an interactive monitor showing the agent's live task. The renderer uses a mobile-aware pixel-ratio cap, soft key/ambient/rim lighting, contact shadows, natural micro-gaze, blinking, head tracking, expressions and audio-reactive mouth motion; rendering pauses when the character screen is closed.
- **Touch reactions** — raycasting against the real skeleton, so a tap is classified as head, hair, face, shoulder, arm, hand, chest, waist or leg, and each region plays its own animation, facial expression and spoken line. Sensitive regions get a calm, respectful refusal. Per-region cooldowns stop accidental repeats.
- **Chat + voice** — recorded Arabic phrases when available, server-generated speech with device speech as a fallback, and speech recognition where the browser supports it (text entry remains available). Audio-driven lip-sync uses the speaking level and vowel visemes.
- **Memory** — a configurable persona plus persistent facts and conversation history per agent, stored in `localStorage`. You can read and delete what an agent remembers.
- **OpenHands hook** — a clearly marked integration point (`js/openhands.js`). Add your API key in Settings and every agent answers through OpenHands instead of the local engine. The key stays on the device and is never committed.

## Run it locally

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

It must be served over http(s) (not `file://`) because it uses ES modules and a service worker.

## Install on iPhone

1. Open the GitHub Pages URL in **Safari**.
2. Share → **Add to Home Screen**.
3. Open it from the home screen: full screen, no browser chrome, safe areas respected.

Speech synthesis needs one tap before it will talk (iOS rule) — the app unlocks it on your first touch.

## Add an agent

In the app: **+** on the home screen → name, role, tone, and one of the bundled faces.

To add a new face, drop a GLB into `assets/models/`, add a thumbnail to `assets/thumbs/`, and register it in `AVATARS` inside `js/memory.js`.

The bundled avatars are Microsoft Rocketbox conversions (MIT, see `assets/LICENSE-ROCKETBOX.md`), rigged on the 3ds Max Biped skeleton with 67 ARKit/viseme blendshapes. The shared animation set (`assets/animations/female-clips.glb`) plays on the female rigs; the same pack ships a male clip set if you want to swap it in.

## Project layout

```
index.html            screens: roster, agent view, sheets
css/styles.css        the whole visual system
js/app.js             routing, UI wiring, chat flow
js/avatar.js          three.js stage: load, idle life, morphs, raycast regions
js/reactions.js       per-region reactions and spoken lines
js/chat.js            local Egyptian-Arabic intent engine (+ OpenHands handoff)
js/persona.js         tones, system prompt, capability list
js/memory.js          local store: agents, facts, history
js/voice.js           browser speech out / speech in, iOS-aware
js/audio.js            server speech playback and audio-driven mouth cues
js/phrases.js          bundled phrase library and manifest loading
js/openhands.js       OpenHands Cloud API integration point
sw.js                 offline shell
vendor/               three.js r160 + loaders (no CDN, no build step)
```

## Known limits (v1)

- Not a native Android/iOS build: this is a PWA. Device automation (alarms, calls, opening apps) needs a native shell and is not in this version.
- The bundled faces are Rocketbox scans, not MetaHuman/photo-real. Lighting, materials and motion improve their presentation, but true MetaHuman-level skin, hair and facial deformation requires replacing the GLBs with appropriately licensed high-detail models and compatible rigs.
- Local replies are a rule-based Egyptian-Arabic engine, not an LLM. The OpenHands hook is the path to real reasoning.
- `readConversation()` in `js/openhands.js` is best-effort: starting a conversation is verified against the documented V1 endpoint, polling the reply is not. Confirm the polling contract against the API reference before relying on it.

## License

Code: MIT. Avatars: Microsoft Rocketbox, MIT — see `assets/LICENSE-ROCKETBOX.md` and `assets/CREDITS.md`.
