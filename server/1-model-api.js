// An OpenAI-shaped face on the mailbox.
//
// A model client (opencode, Paperclip, anything that speaks the OpenAI API)
// sends a chat completion here. This module turns the conversation into one
// mailbox message for an Instinct agent, waits for that agent's reply, and
// answers in the OpenAI response shape. Nothing about the bridge's own routes
// changes: same store, same mailboxes, same duty hours.
//
//   GET  /v1/models            the agents, as model ids
//   POST /v1/chat/completions  one message in, one reply out (JSON or SSE)

import { json, sleep, uid, presentedToken } from './http.js';
import { CHARACTERS } from './characters.js';

const WAIT_MAX = 90000;
const TEXT_MAX = 2000;
const TTL_MIN = 15;
const ALIAS = 'instinct';

function sameSecret(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length || !x.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function modelToken(env) {
  return env.MODEL_API_KEY || env.BRIDGE_TOKEN || '';
}

function authorized(request, env) {
  const token = modelToken(env);
  return Boolean(token) && sameSecret(presentedToken(request), token);
}

function roster(env) {
  let base = CHARACTERS.characters;
  if (env.CHARACTERS_JSON) {
    try {
      const parsed = JSON.parse(env.CHARACTERS_JSON);
      base = { ...base, ...(parsed.characters || {}) };
    } catch (e) {
      // a broken override must not take the model route down
    }
  }
  return base;
}

export function modelIds(env) {
  return [ALIAS, ...Object.keys(roster(env)).map((slug) => `${ALIAS}/${slug}`)];
}

/** "instinct/hazem", "hazem", or anything else -> one character slug. */
export function characterForModel(model, env) {
  const raw = String(model || '').trim().toLowerCase();
  const slugs = Object.keys(roster(env));
  const tail = raw.includes('/') ? raw.split('/').pop() : raw;
  if (slugs.includes(tail)) return tail;
  const fallback = String(env.MODEL_DEFAULT_CHARACTER || '').trim().toLowerCase();
  if (slugs.includes(fallback)) return fallback;
  return slugs[0] || 'nour';
}

function flatten(content) {
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : (part && (part.text || part.content)) || ''))
      .join(' ')
      .trim();
  }
  return String(content || '').trim();
}

/** The whole conversation as one message the agent can read, oldest first. */
export function promptFromMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const parts = [];
  for (const message of list) {
    const role = String((message && message.role) || 'user').toLowerCase();
    const text = flatten(message && message.content);
    if (!text) continue;
    const label = role === 'assistant' ? 'Agent' : role === 'system' ? 'System' : 'User';
    parts.push(`${label}: ${text}`);
  }
  const joined = parts.join('\n\n');
  return joined.length > TEXT_MAX ? joined.slice(joined.length - TEXT_MAX) : joined;
}

async function waitFor(fn, waitMs, pollMs = 1000) {
  const budget = Math.min(Math.max(Number(waitMs) || 0, 0), WAIT_MAX);
  const deadline = Date.now() + budget;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 50)));
  }
}

function completion(model, text, created) {
  return {
    id: 'chatcmpl-' + created.toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    object: 'chat.completion',
    created,
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  };
}

function sse(model, text, created, env) {
  const id = 'chatcmpl-' + created.toString(36);
  const frame = (payload) => 'data: ' + JSON.stringify(payload) + '\n\n';
  const base = { id, object: 'chat.completion.chunk', created, model };
  const body = [
    frame({ ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] }),
    frame({ ...base, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }),
    frame({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n'
  ].join('');
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*'
    }
  });
}

function apiError(message, status, env, code, type) {
  return json({ error: { message, type: type || 'invalid_request_error', code: code || null } }, status, env);
}

export async function handleModelApi(request, url, env, store) {
  const path = url.pathname.replace(/\/+$/, '');
  if (path !== '/v1' && !path.startsWith('/v1/')) return null;
  const method = request.method;

  if (method === 'OPTIONS') return json({}, 200, env);
  if (!authorized(request, env)) {
    return apiError('Invalid API key', 401, env, 'invalid_api_key', 'authentication_error');
  }

  if ((path === '/v1/models' || path === '/v1') && method === 'GET') {
    const created = Math.floor(Date.now() / 1000);
    return json({
      object: 'list',
      data: modelIds(env).map((id) => ({ id, object: 'model', created, owned_by: 'instinct' }))
    }, 200, env);
  }

  if (path === '/v1/chat/completions' && method === 'POST') {
    const body = await request.json().catch(() => null);
    if (!body) return apiError('Body must be JSON', 400, env);
    const model = String(body.model || ALIAS);
    const character = characterForModel(model, env);
    const prompt = promptFromMessages(body.messages);
    if (!prompt) return apiError('messages is required', 400, env);

    const ttlMs = TTL_MIN * 60000;
    let session = await store.liveSessionOf(character);
    if (!session || session.closed_at || session.expires_at <= Date.now()) {
      session = await store.createSession({ id: uid('sess'), character, ttlMs });
    } else {
      await store.touchSession(session.id, ttlMs);
    }
    const messageId = uid('msg');
    await store.addMessage({ id: messageId, sessionId: session.id, character, text: prompt, kind: 'task' });

    const waitMs = Number(env.MODEL_WAIT_MS) || WAIT_MAX;
    const reply = await waitFor(() => store.replyFor(messageId), waitMs);
    if (!reply) return apiError(`Agent ${character} did not answer in time`, 504, env, 'agent_timeout', 'server_error');

    const text = String(reply.text || '');
    const created = Math.floor(Date.now() / 1000);
    if (body.stream) return sse(model, text, created, env);
    return json(completion(model, text, created), 200, env);
  }

  return apiError('Not found', 404, env, 'not_found');
}

export default { handleModelApi, modelIds, characterForModel, promptFromMessages };
