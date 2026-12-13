// OpenHands integration point.
//
// This is the seam where the app hands the conversation to an OpenHands agent
// instead of answering locally. It is off until a key is entered in Settings.
//
// Cloud API (V1), per https://docs.openhands.dev/openhands/usage/cloud/cloud-api
//   POST {endpoint}/v1/app-conversations
//   headers: Authorization: Bearer <key>, Content-Type: application/json
//   body:    { initial_message: { content: [{ type: 'text', text }] } }
//   returns: { app_conversation_id | id, status }
//
// The API key never ships with this repo. It is typed by the owner into
// Settings and kept in this device's localStorage only.

export const DEFAULT_ENDPOINT = 'https://app.all-hands.dev/api';

function base(endpoint) {
  return (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
}

/**
 * Start a conversation and return what the API gives us.
 * Returns { ok, conversationId, link, reply, raw } or { ok:false, error }.
 */
export async function startConversation({ apiKey, endpoint, text, repository, timeoutMs = 60000 }) {
  if (!apiKey) return { ok: false, error: 'no-key' };
  const url = `${base(endpoint)}/v1/app-conversations`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        initial_message: { content: [{ type: 'text', text }] },
        ...(repository ? { selected_repository: repository } : {})
      }),
      signal: controller.signal
    });
    const raw = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: raw.message || `http-${res.status}`, raw };
    }
    const id = raw.app_conversation_id || raw.id || (raw.conversation && raw.conversation.id);
    return {
      ok: true,
      conversationId: id || null,
      link: id ? `https://app.all-hands.dev/conversations/${id}` : null,
      reply: raw.reply || raw.answer || null,
      raw
    };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Best-effort status read for a started conversation.
 *
 * NOTE: the reply shape is not part of what this build verified, so nothing
 * here invents an answer. If the API hands back text we use it; otherwise the
 * caller shows the conversation link and keeps the local persona reply.
 * Confirm the polling contract against the API reference before relying on it.
 */
export async function readConversation({ apiKey, endpoint, conversationId, timeoutMs = 20000 }) {
  if (!apiKey || !conversationId) return { ok: false, error: 'missing' };
  const url = `${base(endpoint)}/v1/app-conversations/${conversationId}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal
    });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const raw = await res.json().catch(() => ({}));
    const text =
      raw.reply || raw.answer ||
      (raw.last_message && (raw.last_message.content || raw.last_message.text)) ||
      null;
    return { ok: true, status: raw.status || null, reply: typeof text === 'string' ? text : null, raw };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}
