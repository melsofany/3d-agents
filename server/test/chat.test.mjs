import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

// The app still posts to /chat; with CHAT_MODE=bridge the answer has to come
// from a character, or not at all.
const env = { BRIDGE_TOKEN: 'test-token', CHAT_MODE: 'bridge', CHAT_WAIT_MS: '200', TTS_WAIT_MS: '200' };

function call(path, { method = 'GET', body, token = 'test-token' } = {}) {
  const init = { method, headers: {} };
  if (token) init.headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return worker.fetch(new Request('http://local' + path, init), env);
}

async function jsonOf(res) {
  return { status: res.status, body: await res.json() };
}

test('with no character answer, /chat says so instead of inventing one', async () => {
  const res = await jsonOf(await call('/chat', {
    method: 'POST',
    body: { agentId: 'a-layla', agentName: 'ليلى', message: 'إزيك يا نور', clientId: 'c1' }
  }));
  assert.equal(res.status, 504);
  assert.equal(res.body.error, 'awaiting_instinct');
  assert.equal(res.body.character, 'nour');
  assert.ok(res.body.messageId);
});

test('the message really is waiting for that character', async () => {
  const inbox = await jsonOf(await call('/bridge/inbox?character=nour&wait=0'));
  assert.equal(inbox.body.messages.length, 1);
  assert.equal(inbox.body.messages[0].text, 'إزيك يا نور');
  const other = await jsonOf(await call('/bridge/inbox?character=siraj&wait=0'));
  assert.deepEqual(other.body.messages, []);
});

test('the answer is picked up by the app on the next try', async () => {
  const first = await jsonOf(await call('/chat', {
    method: 'POST',
    body: { agentId: 'a-karim', message: 'عايز أعرف حاجة', clientId: 'c2' }
  }));
  assert.equal(first.status, 504);
  assert.equal(first.body.character, 'siraj');
  const messageId = first.body.messageId;

  await call('/bridge/reply', { method: 'POST', body: { messageId, text: 'أهلاً، أنا سراج' } });

  const picked = await jsonOf(await call('/chat/reply?messageId=' + messageId));
  assert.equal(picked.body.state, 'ready');
  assert.equal(picked.body.text, 'أهلاً، أنا سراج');
  assert.equal(picked.body.character, 'siraj');
});

test('the same message id answers straight away on a retry', async () => {
  const body = { agentId: 'a-hala', message: 'تاني مرة', clientId: 'c3' };
  const first = await jsonOf(await call('/chat', { method: 'POST', body }));
  await call('/bridge/reply', { method: 'POST', body: { messageId: first.body.messageId, text: 'رد أمين' } });
  const again = await jsonOf(await call('/chat', { method: 'POST', body }));
  assert.equal(again.status, 200);
  assert.equal(again.body.text, 'رد أمين');
  assert.equal(again.body.engine, 'instinct:amin');
});

test('status says whether the character is on duty', async () => {
  const on = await jsonOf(await call('/bridge/status?character=nour'));
  assert.equal(on.body.live, true);
  const off = await jsonOf(await call('/bridge/status?character=hares'));
  assert.equal(off.body.live, false);
  assert.equal((await call('/bridge/status')).status, 400);
});

test('an unknown roster id lands on the default character, not on a guess', async () => {
  const res = await jsonOf(await call('/chat', {
    method: 'POST',
    body: { agentId: 'a-nobody', agentName: 'x', message: 'هاي', clientId: 'c4' }
  }));
  assert.equal(res.body.character, 'x');
});
