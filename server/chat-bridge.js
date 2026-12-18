// /chat, answered by an Instinct character instead of a model provider.
//
// The app's contract does not change: it posts the message and gets `{text}`.
// What changes is who answers. The message goes into the bridge mailbox for the
// character the roster id maps to, and this route waits for that character's
// reply. When Instinct has not answered inside the window the route says so
// with 504 and the message id: it never falls back to another brain, because a
// second brain answering in the character's voice is worse than no answer.
//
// CHAT_MODE=gemini (default) keeps the old provider path while the app still
// needs it. CHAT_MODE=bridge turns this on, one environment variable.

import { json, uid } from './http.js';
import { waitFor, characterFor } from './bridge.js';

const SESSION_TTL_MS = 15 * 60000;

export async function handleChatViaBridge(body, env, store, fallback) {
  const character = characterFor(body, env);
  const text = String(body.message || '').trim();
  if (!text) return json({ error: 'empty_message' }, 400, env);

  let session = await store.liveSessionOf(character);
  if (!session) session = await store.createSession({ id: uid('sess'), character, ttlMs: SESSION_TTL_MS });

  const id = body.clientId ? String(body.clientId).slice(0, 64) : uid('msg');
  const message = await store.addMessage({
    id,
    sessionId: session.id,
    character,
    text: text.slice(0, 2000),
    kind: 'chat'
  });

  // Short window: nobody waits 45 seconds for a chat reply. Instinct's answer wins
  // whenever it arrives inside it; after that the server answers itself, in the
  // same voice, from the model providers it already holds.
  const wait = Number(env.BRIDGE_FALLBACK_MS || 6000);
  const reply = message.replied_at ? await store.replyFor(id) : await waitFor(() => store.replyFor(id), wait, 500);

  if (reply) {
    return json({
      text: reply.text,
      engine: 'instinct:' + character,
      character,
      messageId: message.id
    }, 200, env);
  }

  if (typeof fallback === 'function') {
    try {
      const r = await fallback();
      if (r && r.text) {
        return json({
          text: r.text,
          engine: 'server:' + (r.engine || 'model'),
          character,
          messageId: message.id,
          answeredBy: 'server',
          // the page she opened, so the app can put it on the monitor first
          screen: r.screen || null
        }, 200, env);
      }
    } catch (e) { /* fall through to the explicit 504 */ }
  }

  return json({
    error: 'awaiting_instinct',
    messageId: message.id,
    character,
    retryAfterMs: 2000
  }, 504, env);
}

/** The app comes back for an answer that was not ready inside the window. */
export async function handleChatReply(url, env, store) {
  const messageId = url.searchParams.get('messageId') || '';
  if (!messageId) return json({ error: 'messageId_required' }, 400, env);
  const message = await store.getMessage(messageId);
  if (!message) return json({ state: 'gone' }, 404, env);
  const reply = await store.replyFor(messageId);
  return json({
    state: reply ? 'ready' : 'pending',
    character: message.character,
    text: reply ? reply.text : null,
    clipId: reply ? reply.clip_id : null
  }, 200, env);
}
