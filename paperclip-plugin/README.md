# Instinct bridge as a Paperclip package

What is here:

- `src/index.ts`, `src/server/*` — the `instinct_local` adapter. A Paperclip run
  sends the prompt to an Instinct agent over the mailbox protocol
  (`POST /bridge/say`, `GET /bridge/turn`) and returns the agent's answer. No
  model provider and no API key are involved.
- `src/worker.ts`, `src/schedule.ts`, `src/manifest.ts` — the plugin. It stores
  each agent's duty window in plugin state and a cron job (`duty_tick`, every 5
  minutes) pauses or resumes the agent itself, so the window is enforced, not
  just displayed. `GET/POST /api/plugins/com.alkhedivi.instinct-bridge/api/schedule`
  read and write the windows for the settings screen.
- `Dockerfile` — derived image: the package lands in Paperclip's bundled plugin
  catalog, so nothing is installed at runtime and no disk is needed.

Build locally:

    npm install && npm run build

Remaining before it can run (see the report to main):

1. The settings screen (Arabic, RTL) is not built yet; the plugin exposes the
   JSON it needs, the UI bundle is the next piece.
2. The adapter needs `INSTINCT_MAILBOX_URL` and `INSTINCT_MAILBOX_TOKEN`.
   Without a mailbox that reaches Instinct, `execute()` fails with
   `no_transport` instead of inventing an answer.
