# الوكلاء — 3D Personal Agents (PWA)

A mobile-first web app (PWA) that puts a roster of 3D personal assistants on your phone.
Each agent has its own face, its own personality, its own memory and its own conversation.
Tap the agent, talk or type, and touch it: it reacts to where you touched.

Built for iPhone Safari and installed to the home screen.

## What works in this first version

- **Agent roster** — cards for each agent (avatar, name, role). Add an agent, delete one, or edit its name/role/tone. Everything is stored on the device.
- **3D character stage** — full-body human avatars in the AL-KHEDIVI-inspired room, approximately 9.6 × 9.6 × 4.4 m. Layla now uses a generated, rigged character based on the supplied woman reference, in a burgundy blazer, white top and black mini skirt; existing body clips are retargeted to her Mixamo skeleton. The other avatars remain unchanged. The scene combines the desk, chair, bookshelf, plants and dark walnut herringbone parquet with graphite walls, a lit sign, door, L-shaped sofas, coffee table, rug, night city window and curved blue/warm ceiling LEDs. Drag with one finger to orbit, pinch with two fingers to zoom, or use the turn/zoom/reset buttons. Hold the on-screen directional pad to walk around the open floor; on desktop, use WASD. The camera follows the character and the walk controls stop at the furniture zones. Tap the character to react and tap the live screen to focus it. The panorama remains available with `?panorama`.
- **Touch reactions** — raycasting against the real skeleton, so a tap is classified as head, hair, face, shoulder, arm, hand, chest, waist or leg, and each region plays its own animation, optional facial expression and spoken line. Sensitive regions get a calm, respectful refusal. Per-region cooldowns stop accidental repeats.
- **Chat + voice** — recorded Arabic phrases when available, server-generated speech with device speech as a fallback, and speech recognition where the browser supports it (text entry remains available). Audio-driven lip-sync and blinking use morph targets; Layla's new model has none, so her body animations work but her mouth, blink and facial expressions remain still.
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

## The office (`assets/env/`)

The room combines CC0 surface textures and selected props (lamp and plants) with custom Three.js architecture and furniture. The desk, chair and bookcase are built in code so the scene does not stack new furniture over the former room. Its broader 9.6 × 9.6 m footprint, dark charcoal walls and walnut floor are guided by the supplied AL-KHEDIVI office reference; the dimensions remain an app-scale interpretation rather than measurements from a floor plan.

| Asset | File | Source | License |
| --- | --- | --- | --- |
| Metal Office Desk | `assets/env/desk.glb` | [Poly Haven — metal_office_desk](https://polyhaven.com/a/metal_office_desk) | CC0 |
| Swivel desk chair | `assets/env/chair.glb` | [Poly Haven — mid_century_lounge_chair](https://polyhaven.com/a/mid_century_lounge_chair) | CC0 |
| Desk Lamp Arm 01 | `assets/env/lamp.glb` | [Poly Haven — desk_lamp_arm_01](https://polyhaven.com/a/desk_lamp_arm_01) | CC0 |
| Potted Plant 01 (monstera) | `assets/env/plant.glb` | [Poly Haven — potted_plant_01](https://polyhaven.com/a/potted_plant_01) | CC0 |
| Potted Plant 04 (succulent) | `assets/env/plant-small.glb` | [Poly Haven — potted_plant_04](https://polyhaven.com/a/potted_plant_04) | CC0 |
| Wooden Bookshelf Worn | `assets/env/shelf.glb` | [Poly Haven — wooden_bookshelf_worn](https://polyhaven.com/a/wooden_bookshelf_worn) | CC0 |
| Book Encyclopedia Set 01 | `assets/env/books.glb` | [Poly Haven — book_encyclopedia_set_01](https://polyhaven.com/a/book_encyclopedia_set_01) | CC0 |
| Herringbone parquet (floor) | `assets/env/tex/floor*` | [Poly Haven — herringbone_parquet](https://polyhaven.com/a/herringbone_parquet) | CC0 |
| Plaster wall | `assets/env/tex/wall*` | [Poly Haven — plastered_wall_04](https://polyhaven.com/a/plastered_wall_04) | CC0 |
| Wool carpet (rug) | `assets/env/tex/rug*` | [Poly Haven — dirty_carpet](https://polyhaven.com/a/dirty_carpet) | CC0 |
| HDRI environment | `assets/env/hdri/night_interior_1k.hdr` | [Poly Haven — fireplace](https://polyhaven.com/a/fireplace) | CC0 |
| Night city in the window | procedural canvas in `js/office.js` | generated in-app | project code |

The desk, chair, bookshelf and books GLB files listed above remain in the repository for attribution, but the current room builds those furnishings procedurally and does not load those legacy models.

The GLBs are 1k-texture Poly Haven downloads, then optimised with glTF-Transform: meshopt geometry compression, WebP textures, and mesh simplification on the plant and the book set. Together they are ~2.6 MB and ~80k triangles, down from ~22 MB / ~300k. `js/office.js` places the scanned assets; `js/office-details.js` builds the custom door, sign, ceiling coves and lounge seating. The character, its animation and the live monitor stay in `js/avatar.js`.

The one piece that is not a scan is the display: Poly Haven has no CC0 flat screen (both of its TVs are CRT), so the slim panel is built in `buildMonitor()` in `js/office.js` from anodised shell, glass and a low base, sized so the 1024x640 live canvas fills it without distortion. Its screen plane is `stage.screenMesh`, so tap-to-focus and the live task view keep working exactly as before.

## Project layout

```
index.html            screens: roster, agent view, sheets
css/styles.css        the whole visual system
js/app.js             routing, UI wiring, chat flow
js/avatar.js          three.js stage: load, idle life, morphs, raycast regions
js/office.js         room layout, scanned furniture, live monitor, lighting
js/office-details.js custom sign, door, ceiling lights and lounge geometry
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

## Idle motion on the panorama figure (feat/idle-motion)

The photograph froze the standing figure mid-pose, so it read as a statue. `idleFigure()` in `js/office.js` adds a procedural idle after `standFigure()` re-aims the bones: breath on `spine1`/`spine2` (4.2 s), a weight shift on the hips (10.5 s), a head wander built from two incommensurate periods (11.3 s and 5.9 s), and a small drift on the left arm and forearm. No library and no clips, and no blink: the avatar mesh has no eye blendshapes.

**Retargeting external animation was attempted and failed.** Do not repeat it until the character rig is replaced:

- Our rig's `Root` bone carries a rotation the source rigs do not have, so a raw Mixamo clip played on it lays the body on its back.
- Bone names differ: Quaternius uses `Hips`/`Abdomen`/`Torso`/`UpperArm.L`, we use `mixamorigHips`/`mixamorigSpine1`/`mixamorigLeftArm`.
- `SkeletonUtils.retargetClip` returns 20 tracks but collapses the pose; hand-rolled retargets (world-space delta and local-space delta with rest compensation) keep the skeleton intact but leave the arms in their rest pose.
- Blender, the usual place to do this properly, is not installed in either environment.
