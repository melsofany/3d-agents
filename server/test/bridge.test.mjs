import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const env = { BRIDGE_TOKEN: 'test-token', ALLOWED_ORIGIN: 'https://example.test', TTS_WAIT_MS: '300' };

function call(path, { method = 'GET', body, token = 'test-token', headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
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

test('health is open, everything else needs the token', async () => {
  assert.equal((await call('/health', { token: null })).status, 200);
  assert.equal((await call('/bridge/say', { method: 'POST', body: { character: 'nour', text: 'hi' }, token: null })).status, 401);
  assert.equal((await call('/bridge/say', { method: 'POST', body: { character: 'nour', text: 'hi' }, token: 'wrong' })).status, 401);
  assert.equal((await call('/tts', { method: 'POST', body: { text: 'hi' }, token: null })).status, 401);
});

test('a message reaches only the character it was sent to', async () => {
  const sent = await jsonOf(await call('/bridge/say', { method: 'POST', body: { character: 'nour', text: 'إزيك يا نور' } }));
  assert.equal(sent.status, 200);
  assert.ok(sent.body.messageId);

  const other = await jsonOf(await call('/bridge/inbox?character=siraj&wait=0'));
  assert.deepEqual(other.body.messages, []);

  const mine = await jsonOf(await call('/bridge/inbox?character=nour&wait=0'));
  assert.equal(mine.body.messages.length, 1);
  assert.equal(mine.body.messages[0].text, 'إزيك يا نور');

  const again = await jsonOf(await call('/bridge/inbox?character=nour&wait=0'));
  assert.deepEqual(again.body.messages, []);
});

test('the reply comes back on the turn the app is holding', async () => {
  const sent = await jsonOf(await call('/bridge/say', { method: 'POST', body: { character: 'hazem', text: 'عايز تقرير' } }));
  const messageId = sent.body.messageId;

  const pending = await jsonOf(await call('/bridge/turn?messageId=' + messageId + '&wait=0'));
  assert.equal(pending.body.state, 'pending');

  const replied = await jsonOf(await call('/bridge/reply', { method: 'POST', body: { messageId, text: 'التقرير جاهز' } }));
  assert.equal(replied.status, 200);

  const ready = await jsonOf(await call('/bridge/turn?messageId=' + messageId + '&wait=0'));
  assert.equal(ready.body.state, 'ready');
  assert.equal(ready.body.reply.text, 'التقرير جاهز');
});

test('the same client message id is never stored twice', async () => {
  const body = { character: 'raseed', text: 'مرة واحدة', clientId: 'client-abc' };
  const first = await jsonOf(await call('/bridge/say', { method: 'POST', body }));
  const second = await jsonOf(await call('/bridge/say', { method: 'POST', body }));
  assert.equal(first.body.messageId, second.body.messageId);
  await call('/bridge/inbox?character=raseed&wait=0');
  const rest = await jsonOf(await call('/bridge/inbox?character=raseed&wait=0'));
  assert.deepEqual(rest.body.messages, []);
});

test('a new session replaces the previous one for that character', async () => {
  const a = await jsonOf(await call('/bridge/session', { method: 'POST', body: { character: 'amin', ttlMinutes: 5 } }));
  const b = await jsonOf(await call('/bridge/session', { method: 'POST', body: { character: 'amin', ttlMinutes: 5 } }));
  assert.notEqual(a.body.sessionId, b.body.sessionId);
  assert.equal(a.body.ttlMinutes, 5);
});

test('speech is queued for Instinct and comes back as the same bytes', async () => {
  const style = 'Egyptian Arabic, warm and calm';
  const pending = await jsonOf(await call('/tts', { method: 'POST', body: { text: 'أهلاً يا أحمد', voice: 'Leda', style, characterId: 'nour' } }));
  assert.equal(pending.status, 504);
  assert.equal(pending.body.error, 'tts_pending');
  const clipId = pending.body.clipId;
  assert.ok(clipId);

  const queued = await jsonOf(await call('/bridge/clips?character=nour&wait=0'));
  assert.equal(queued.body.clips.length, 1);
  assert.equal(queued.body.clips[0].id, clipId);
  assert.equal(queued.body.clips[0].text, 'أهلاً يا أحمد');
  // The instructions travel with the voice: without them the voice speaks fusha.
  assert.equal(queued.body.clips[0].voice, 'Leda');
  assert.equal(queued.body.clips[0].style, style);

  const empty = await worker.fetch(new Request('http://local/bridge/clip/' + clipId, {
    method: 'PUT',
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'audio/wav' }
  }), env);
  assert.equal(empty.status, 400);

  const wav = new Uint8Array(48);
  wav.set([0x52, 0x49, 0x46, 0x46]);
  const upload = await worker.fetch(new Request('http://local/bridge/clip/' + clipId, {
    method: 'PUT',
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'audio/wav' },
    body: wav
  }), env);
  assert.equal(upload.status, 200);

  const served = await call('/tts', { method: 'POST', body: { text: 'أهلاً يا أحمد', voice: 'Leda', style, characterId: 'nour' } });
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'audio/wav');
  assert.equal(served.headers.get('x-tts-provider'), 'instinct');
  const bytes = new Uint8Array(await served.arrayBuffer());
  assert.equal(bytes.length, 48);
  assert.equal(bytes[0], 0x52);
});

test('the same line with different instructions is a different clip', async () => {
  const a = await jsonOf(await call('/tts', { method: 'POST', body: { text: 'جملة واحدة', voice: 'Leda', style: 'warm', characterId: 'nour' } }));
  const b = await jsonOf(await call('/tts', { method: 'POST', body: { text: 'جملة واحدة', voice: 'Leda', style: 'cold', characterId: 'nour' } }));
  assert.notEqual(a.body.clipId, b.body.clipId);
});

test('the monitor job is persisted and readable', async () => {
  const set = await jsonOf(await call('/task', { method: 'POST', body: { agentId: 'nour', title: 'بتراجع الإيميلات', status: 'working', progress: 40 } }));
  assert.equal(set.status, 200);
  assert.equal(set.body.task.title, 'بتراجع الإيميلات');
  const read = await jsonOf(await call('/task?agentId=nour'));
  assert.equal(read.body.task.status, 'working');
  assert.equal(read.body.task.progress, 40);
  const unknown = await jsonOf(await call('/task?agentId=nobody'));
  assert.equal(unknown.body.task.status, 'ready');
});
