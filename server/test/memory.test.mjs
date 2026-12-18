// The device store the app shares with the bridge: the roster the bridge routes
// by, and the outbox that keeps a message until a character answers it.
//
// js/memory.js is browser code, so localStorage is stubbed here rather than
// pulling in a DOM.

import test from 'node:test';
import assert from 'node:assert/strict';

const cells = new Map();
globalThis.localStorage = {
  getItem: (k) => (cells.has(k) ? cells.get(k) : null),
  setItem: (k, v) => cells.set(k, String(v)),
  removeItem: (k) => cells.delete(k),
  clear: () => cells.clear()
};

const { Store, migrateRoster, migrateVoices, SPEAK_VOICES } = await import('../../js/memory.js');

function fresh() {
  cells.clear();
  return new Store();
}

test('the roster is the two characters whose faces exist', () => {
  const store = fresh();
  const names = store.agents.map((a) => a.name);
  assert.deepEqual(names, ['نور', 'سراج']);
  assert.deepEqual(store.agents.map((a) => a.character), ['nour', 'siraj']);
  assert.equal(store.activeId, 'a-nour');
});

test('a device from the old build with no memory is reseeded', () => {
  cells.clear();
  cells.set('layla.app.v2', JSON.stringify({
    activeId: 'a-layla',
    agents: [
      { id: 'a-layla', name: 'ليلى', facts: [], history: [] },
      { id: 'a-karim', name: 'كريم', facts: [], history: [] },
      { id: 'a-hala', name: 'هالة', facts: [], history: [] }
    ]
  }));
  const store = new Store();
  assert.deepEqual(store.agents.map((a) => a.character), ['nour', 'siraj']);
  assert.equal(store.activeId, 'a-nour');
});

test('a device that used the old characters keeps what they remember', () => {
  const agents = [
    { id: 'a-layla', name: 'ليلى', facts: [{ id: 'f1', text: 'بيحب القهوة' }], history: [] },
    { id: 'a-hala', name: 'هالة', facts: [], history: [{ role: 'user', text: 'أهلاً' }] }
  ];
  migrateRoster(agents);
  assert.equal(agents.length, 2);
  assert.equal(agents[0].name, 'ليلى');
  assert.equal(agents[0].character, 'nour');
  assert.equal(agents[1].character, 'amin');
  assert.equal(agents[0].facts.length, 1);
});

test('each character carries its voice and the instructions that make it Egyptian', () => {
  const store = fresh();
  const nour = store.agents[0];
  const siraj = store.agents[1];
  assert.equal(nour.serverVoice, 'Leda');
  assert.equal(siraj.serverVoice, 'Charon');
  assert.match(nour.serverVoiceStyle, /Egyptian Arabic/);
  assert.match(siraj.serverVoiceStyle, /Egyptian Arabic/);
  assert.ok(SPEAK_VOICES.includes(nour.serverVoice));
  assert.ok(SPEAK_VOICES.includes(siraj.serverVoice));
});

test('an old voice name and a missing style are both repaired', () => {
  const agents = [
    { id: 'a', gender: 'female', serverVoice: 'ar-eg-assistant-1' },
    { id: 'b', gender: 'male', serverVoice: 'ar-eg-advisor-7' },
    { id: 'c', gender: 'male', serverVoice: 'Orus', serverVoiceStyle: 'keep me' },
    { id: 'd', gender: 'female', serverVoice: 'Kore' }
  ];
  migrateVoices(agents);
  assert.equal(agents[0].serverVoice, 'Leda');
  assert.equal(agents[1].serverVoice, 'Charon');
  // a name the voice tool really has is left alone, instructions and all
  assert.equal(agents[2].serverVoice, 'Orus');
  assert.equal(agents[2].serverVoiceStyle, 'keep me');
  assert.equal(agents[3].serverVoice, 'Kore');
  assert.match(agents[0].serverVoiceStyle, /Egyptian Arabic/);
});

test('the outbox keeps a message, and the same id never doubles it', () => {
  const store = fresh();
  const id = 'c-1';
  assert.ok(store.queueOutbox({ agentId: 'a-nour', text: 'إزيك', clientId: id }));
  assert.equal(store.queueOutbox({ agentId: 'a-nour', text: 'إزيك', clientId: id }), null);
  assert.equal(store.outbox('a-nour').length, 1);
  assert.equal(store.outbox('a-siraj').length, 0);
  store.dropOutbox(id);
  assert.equal(store.outbox('a-nour').length, 0);
});

test('the outbox survives a reload and stays capped per character', () => {
  const store = fresh();
  for (let i = 0; i < 25; i++) store.queueOutbox({ agentId: 'a-nour', text: 'رسالة ' + i, clientId: 'c-' + i });
  assert.equal(store.outbox('a-nour').length, 20);
  const reloaded = new Store();
  assert.equal(reloaded.outbox('a-nour').length, 20);
  assert.equal(reloaded.outbox('a-nour')[19].text, 'رسالة 24');
});

test('an empty message is never queued', () => {
  const store = fresh();
  assert.equal(store.queueOutbox({ agentId: 'a-nour', text: '   ', clientId: 'c-x' }), null);
  assert.equal(store.outbox().length, 0);
});
