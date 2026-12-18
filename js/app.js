// Wires the roster, the 3D stage, the voice, the brain and the UI together.

import { Store, AVATARS, avatarOf } from './memory.js';
import { Voice } from './voice.js';
import { ChatEngine, expressionFor } from './chat.js?v=2026-12-18shot4';
import { AvatarStage } from './avatar.js?v=2026-12-18zoom6';
import { PortraitStage } from './portrait.js?v=2026-12-14p10';
import { PanoramaStage, PANORAMA_URL } from './panorama.js?v=2026-12-16q8';
import { SceneStage, SCENE_URLS } from './scenes.js?v=2026-12-14s2';
import { REACTIONS, COOLDOWN_MS, pickLine } from './reactions.js';
import { mountOffice } from './office.js?v=2026-12-17feed11';
import { AudioCache } from './audiocache.js';
import {
  apiBase,
  setApiBase,
  setBridgeToken,
  bridgeToken,
  ttsOnServer,
  health,
  getTask,
  getActivity,
  searchWeb,
  fetchAgentScreen,
  checkPairing,
  screenAuthState,
  warmUp,
  chatReply,
  bridgeStatus,
  ttsStreamOnServer,
  serverAudioMode,
  agentsStatusOnServer,
  browseStartOnServer
} from './api.js?v=2026-12-18early1';
import { Player } from './audio.js';
import { loadPhrases, phraseUrl, phraseText } from './phrases.js';

const $ = (sel) => document.querySelector(sel);

const store = new Store();
const voice = new Voice();
const player = new Player();
// A repeated line is free and instant the second time: the reply audio is kept
// in a cache bucket keyed by voice and exact words.
const audioCache = new AudioCache({ name: 'agent-speech-v2' });
let stage = null;            // created on first agent open
let chat = null;             // ChatEngine bound to the open agent
let currentAgentId = null;

const el = {
  home: $('#home'),
  cards: $('#cards'),
  homeSub: $('#homeSub'),
  agentView: $('#agentView'),
  boot: $('#boot'),
  bootText: $('#bootText'),
  statusDot: $('#statusDot'),
  statusText: $('#statusText'),
  voicePill: $('#voicePill'),
  agentName: $('#agentName'),
  subtitle: $('#subtitle'),
  tabs: $('#tabs'),
  tabPanel: $('#tabPanel'),
  tabPanelTitle: $('#tabPanelTitle'),
  mic: $('#btnMic'),
  mute: $('#btnMute'),
  composer: $('#composer'),
  input: $('#input'),
  send: $('#btnSend'),
  chatSheet: $('#sheetChat'),
  chatlog: $('#chatlog'),
  chatTitle: $('#chatTitle'),
  factsList: $('#factsList')
};

const state = {
  busy: false,
  lastRegionAt: {},
  lastAnyTapAt: 0,
  subtitleTimer: null,
  loadingAvatar: false,
  // messages typed while one was still being answered; they are sent next, never
  // dropped, because a dropped message looks exactly like a dead app
  pending: []
};

/* ------------------------------------------------------------------ helpers */

function setStatus(text, kind = 'idle') {
  el.statusText.textContent = text;
  el.statusDot.className = 'dot' + (kind === 'busy' ? ' busy' : kind === 'off' ? ' off' : '');
}

function showSubtitle(text, hold = 5200) {
  el.subtitle.textContent = text;
  el.subtitle.classList.add('show');
  clearTimeout(state.subtitleTimer);
  state.subtitleTimer = setTimeout(() => el.subtitle.classList.remove('show'), hold);
}

function addToLog(role, text, meta) {
  const div = document.createElement('div');
  div.className = 'msg ' + (role === 'user' ? 'user' : 'agent');
  div.textContent = text;
  if (meta) {
    const m = document.createElement('span');
    m.className = 'meta';
    m.textContent = meta;
    div.appendChild(m);
  }
  el.chatlog.appendChild(div);
  el.chatlog.scrollTop = el.chatlog.scrollHeight;
}

function renderLog() {
  el.chatlog.innerHTML = '';
  const agent = store.getAgent(currentAgentId);
  const history = store.history(currentAgentId).slice(-60);
  if (!history.length) {
    addToLog('agent', agent ? agent.greeting : 'أهلاً.');
    return;
  }
  for (const m of history) {
    const t = new Date(m.ts);
    const hh = String(t.getHours()).padStart(2, '0');
    const mm = String(t.getMinutes()).padStart(2, '0');
    addToLog(m.role, m.text, `${hh}:${mm}`);
  }
}

function renderFacts() {
  const facts = store.facts(currentAgentId);
  el.factsList.innerHTML = '';
  if (!facts.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'مفيش حاجة محفوظة لسه.';
    el.factsList.appendChild(li);
    return;
  }
  for (const f of facts) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = f.text;
    const btn = document.createElement('button');
    btn.textContent = '×';
    btn.setAttribute('aria-label', 'امسح');
    btn.addEventListener('click', () => {
      store.removeFact(currentAgentId, f.id);
      renderFacts();
    });
    li.append(span, btn);
    el.factsList.appendChild(li);
  }
}

function openSheet(sheet) { sheet.hidden = false; }
function closeSheet(sheet) { sheet.hidden = true; }

/* -------------------------------------------------------------------- home */

function renderCards() {
  el.cards.innerHTML = '';
  const agents = store.agents;
  el.homeSub.textContent = agents.length === 1
    ? 'وكيل واحد • اضغط عليه تبدأ معاه'
    : `${agents.length} وكلاء • اضغط على أي وكيل تبدأ معاه`;

  for (const agent of agents) {
    const av = avatarOf(agent);
    const card = document.createElement('button');
    card.className = 'card';
    card.type = 'button';
    card.innerHTML = `
      <div class="card-thumb">
        <img alt="" src="${av.thumb}" loading="lazy">
        <div class="fallback" hidden>${agent.name.slice(0, 1)}</div>
      </div>
      <div class="card-meta">
        <strong>${agent.name}</strong>
        <span>${agent.role}</span>
      </div>`;
    const img = card.querySelector('img');
    img.addEventListener('error', () => {
      img.hidden = true;
      card.querySelector('.fallback').hidden = false;
    });

    const menu = document.createElement('button');
    menu.className = 'card-menu';
    menu.type = 'button';
    menu.textContent = '⋯';
    menu.setAttribute('aria-label', 'خيارات');
    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      openAgent(agent.id);
      openSheet($('#sheetAgent'));
      syncAgentSettings();
    });
    card.querySelector('.card-thumb').appendChild(menu);

    card.addEventListener('click', () => openAgent(agent.id));
    el.cards.appendChild(card);
  }

  const add = document.createElement('button');
  add.className = 'card add-card';
  add.type = 'button';
  add.innerHTML = '<span class="plus">+</span><span>وكيل جديد</span>';
  add.addEventListener('click', () => openSheet($('#sheetAdd')));
  el.cards.appendChild(add);
}

/* --------------------------------------------------------------- agent view */

async function openAgent(id) {
  const agent = store.getAgent(id);
  if (!agent) return;
  currentAgentId = id;
  store.setActive(id);
  chat = new ChatEngine({ store, agentId: id });

  el.home.hidden = true;
  el.agentView.hidden = false;
  el.agentName.textContent = agent.name;
  el.chatTitle.textContent = agent.name;
  document.documentElement.style.setProperty('--accent', agent.accent || '#7aa2ff');
  showAssistantTab();
  el.mute.classList.toggle('off', !store.settings.voice);
  el.subtitle.textContent = '';

  if (!stage) {
    // The full 3D room is the default. The panorama remains available with ?panorama.
    const query = new URLSearchParams(location.search);
    stage = query.has('portrait') ? new PortraitStage($('#stage'))
      : query.has('scenes') ? new SceneStage($('#stage'))
        : query.has('panorama') && !query.has('3d') ? new PanoramaStage($('#stage'))
          : new AvatarStage($('#stage'));
    // debug hook for automated checks only: ?debug exposes the stage on window
    if (location.search.includes('debug')) window.__stage = stage;
    if (location.search.includes('debug')) window.__send = send;
    wireStageInput();
  }
  stage.setVisible(true);

  const av = avatarOf(agent);
  state.loadingAvatar = true;
  el.boot.hidden = false;
  el.boot.classList.remove('hide');
  el.boot.style.display = '';
  el.bootText.textContent = `بجهز ${agent.name}…`;
  setStatus('بجهز', 'busy');

  try {
    await loadPhrases();
    // The clip set is chosen by gender, so it has to be known before the model loads.
    stage.gender = agent.gender || agent.voiceGender || 'female';
    await stage.load(stage.kind === 'scenes' ? SCENE_URLS : stage.kind === 'panorama' ? PANORAMA_URL : av.file, (p) => {
      el.bootText.textContent = p < 1 ? `بجهز ${agent.name}… ${Math.round(p * 100)}%` : 'لحظة…';
    });
    let roomError = null;
    if (stage.scene) {
      el.bootText.textContent = 'بجهز الغرفة…';
      try {
        await mountOffice(stage);
      } catch (e) {
        roomError = e;
        console.error('[office] could not load the new room:', e);
      }
    }
    const roomControls = $('#roomControls');
    const canNavigateRoom = !!stage.roomNav?.enabled;
    if (roomControls) roomControls.hidden = !canNavigateRoom;
    document.querySelector('.agent-view')?.classList.toggle('room-controls-on', canNavigateRoom);
    el.boot.classList.add('hide');
    setTimeout(() => { el.boot.style.display = 'none'; }, 500);
    setStatus('جاهزة');
    if (roomError) showConnectBar('مش قادر أحمّل الغرفة دلوقتي. اقفل الوكيل وافتحه تاني.');
    startTaskPolling();
    flushOutbox();
    startLiveShot();
    pollForLiveShot();
    stage.setExpression('soft');
    const name = store.userName ? ' يا ' + store.userName : '';
    // The clock picks the greeting, and the line is a local file, so the first
    // sound after the room opens costs nothing and arrives instantly.
    const greetId = timeGreetingId();
    const greetLine = phraseText(av.id, greetId) || phraseText(av.id, 'greet.1');
    showSubtitle(greetLine || `أهلاً${name}. أنا ${agent.name}. المس أي حتة فيّ أو قولي محتاج إيه.`, 6500);
    // An agent with no recorded line has to have its first sentence rendered by
    // the server. Ask for it now, while the room is still settling, so the sound
    // is ready by the time the figure is.
    if (greetLine && !phraseUrl(av.id, greetId)) warmSpeech(greetLine);
    speakPhrase(greetId, greetLine || null).catch(() => {});
  } catch (e) {
    console.error(e);
    el.bootText.textContent = 'الشخصية مش راضية تتحمل. الشات شغال عادي.';
    setStatus('الشخصية مش متاحة', 'off');
  } finally {
    state.loadingAvatar = false;
  }
}

/**
 * Which greeting belongs to this hour: morning, afternoon, evening or night.
 * A local file per voice, so it plays before any request leaves the phone.
 */
/**
 * The one failure the user can fix themselves: the link token is missing, so the
 * server refuses every message. Say it plainly, once, with what to do.
 */
function showConnectBar(text) {
  let bar = document.getElementById('connectBar');
  if (!bar) {
    bar = document.createElement('button');
    bar.id = 'connectBar';
    bar.className = 'connect-bar';
    bar.type = 'button';
    bar.addEventListener('click', () => { bar.hidden = true; });
    document.body.appendChild(bar);
  }
  bar.textContent = text || 'مش قادرة أوصل للسيرفر دلوقتي';
  bar.hidden = false;
  clearTimeout(showConnectBar._t);
  showConnectBar._t = setTimeout(() => { bar.hidden = true; }, 12000);
}

function timeGreetingId() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'greet.morning';
  if (h >= 12 && h < 17) return 'greet.afternoon';
  if (h >= 17 && h < 22) return 'greet.evening';
  return 'greet.night';
}

function goHome() {
  stopTaskPolling();
  player.stop();
  voice.stopListening();
  el.mic.classList.remove('listening');
  if (stage) stage.setVisible(false);
  el.agentView.hidden = true;
  el.home.hidden = false;
  currentAgentId = null;
  renderCards();
}

/* -------------------------------------------------------------------- voice */

/**
 * The voice is made out of band and can take minutes, so speech never holds the
 * screen: the text is already on it, and the audio plays when it arrives, in the
 * order the lines were spoken. A small pill shows that it is being made.
 */
const speech = { queue: [], running: false, waiting: 0 };

function voicePill(state) {
  if (!el.voicePill) return;
  if (!state) { el.voicePill.hidden = true; el.voicePill.classList.remove('ready'); return; }
  el.voicePill.hidden = false;
  el.voicePill.classList.toggle('ready', state === 'ready');
}

function queueSpeech(job) {
  speech.queue.push(job);
  if (!speech.running) runSpeechQueue();
}

async function runSpeechQueue() {
  if (speech.running) return;
  speech.running = true;
  try {
    while (speech.queue.length) {
      const job = speech.queue.shift();
      try { await job(); } catch (e) { /* a failed line must not stop the next */ }
    }
  } finally {
    speech.running = false;
    speech.waiting = 0;
    voicePill(null);
    setStatus('جاهزة');
  }
}

// One render per line, however many places ask for it. A line can be warmed
// before it is spoken and then played from the same promise, so nothing is
// rendered twice and nothing waits for a request it already made.
const speechFetches = new Map();   // "agent|text" -> Promise<ArrayBuffer|null>

function fetchSpeechBuf(agent, text) {
  const key = agent.id + '|' + text;
  if (speechFetches.has(key)) return speechFetches.get(key);
  const p = (async () => {
    const cached = await audioCache.get(agent.id, text);
    if (cached) return cached;
    // five and a half minutes: the renderer picks the queue up on a cycle, and a
    // measured line took 119 seconds to come back. Cutting the wait at two and a
    // half minutes threw away clips that were nearly done.
    const r = await ttsOnServer({
      text,
      voice: agent.serverVoice || '',
      style: agent.serverVoiceStyle || '',
      gender: agent.voiceGender || 'female',
      characterId: agent.character || '',
      pendingMs: 330000
    });
    if (!r || !r.ok || !r.buffer) return null;
    audioCache.put(agent.id, text, r.buffer).catch(() => {});
    return r.buffer;
  })().catch(() => null).then((buf) => {
    if (!buf) speechFetches.delete(key);       // a failure is not cached forever
    return buf;
  });
  speechFetches.set(key, p);
  return p;
}

/** Render a line into the device cache without speaking it. */
function warmSpeech(text) {
  if (!store.settings.voice || !text) return null;
  const agent = store.getAgent(currentAgentId) || {};
  if (!agent.id) return null;
  return fetchSpeechBuf(agent, text);
}

async function speak(text) {
  if (!store.settings.voice || !text) return;
  const agent = store.getAgent(currentAgentId) || {};
  const chunks = splitSpeech(text);

  // The next line is rendered while the current one is being spoken, so the gap
  // between sentences is the speech itself and not another round trip. Two
  // requests are in flight at most, which the server's own queue can take.
  if (chunks.length > 1) fetchSpeechBuf(agent, chunks[1]);

  chunks.forEach((line, i) => {
    queueSpeech(async () => {
      voicePill('waiting');
      // The server speaks as it generates. When it does, there is no clip to
      // wait for: the first frames play while the rest of the line is still
      // being made, and if it cannot speak the words stay on screen with no
      // other voice taking over.
      if ((await serverAudioMode()) === 'piper') {
        const s = await ttsStreamOnServer({
          text: line,
          voice: agent.serverVoice || '',
          style: agent.serverVoiceStyle || '',
          gender: agent.voiceGender || 'female',
          characterId: agent.character || ''
        });
        if (s.ok) {
          voicePill('ready');
          await withTimeout(player.playPcmStream(s.reader, {
            sampleRate: s.sampleRate,
            onLevel: (l) => stage && stage.setLip(l),
            onViseme: (v, c, st) => stage && stage.setViseme(v, c, st)
          }), 45000);
          return;
        }
        voicePill(null);
        showSubtitle('الصوت مش جاي دلوقتي — الكلام مكتوب قدامك.', 7000);
        return;
      }
      // A clip that is still being rendered looks exactly like a frozen spinner.
      // Past fifteen seconds the pill stops being the only sign of life, and a
      // line that never arrives is said out loud instead of swallowed.
      const startedAt = performance.now();
      let toldSlow = 0;
      const tick = setInterval(() => {
        const secs = (performance.now() - startedAt) / 1000;
        if (toldSlow < 1 && secs >= 15) {
          toldSlow = 1;
          showSubtitle('الصوت بيتحضّر، ممكن ياخد دقيقة.', 6000);
        } else if (toldSlow < 2 && secs >= 75) {
          toldSlow = 2;
          showSubtitle('الصوت لسه بيتحضّر — مش واقف، بس بياخد وقته.', 8000);
        }
      }, 1000);
      let buf = null;
      try {
        buf = await fetchSpeechBuf(agent, line);
      } finally {
        clearInterval(tick);
      }
      if (!buf) {
        voicePill(null);
        showSubtitle('الصوت مش جاي دلوقتي — الكلام مكتوب قدامك.', 7000);
        return;
      }
      if (chunks[i + 2]) fetchSpeechBuf(agent, chunks[i + 2]);
      voicePill('ready');
      await withTimeout(player.playArrayBuffer(buf, {
        onLevel: (l) => stage && stage.setLip(l),
        onViseme: (v, c, s) => stage && stage.setViseme(v, c, s)
      }), 45000);
    });
  });
}

/**
 * Play a fixed line from the local library. Instant, offline, free.
 * Returns false when there is no recording, so the caller can use the server.
 */
async function speakPhrase(id, fallbackText) {
  if (!store.settings.voice) return false;
  const agent = store.getAgent(currentAgentId) || {};
  const url = phraseUrl(agent.avatar, id);
  if (url) {
    setStatus('بتتكلم', 'busy');
    const ok = await player.play(url, {
      onLevel: (l) => stage && stage.setLip(l),
      onViseme: (v, c, s) => stage && stage.setViseme(v, c, s)
    });
    setStatus('جاهزة');
    if (ok) return true;
  }
  if (fallbackText) await speak(fallbackText);
  return false;
}

/** Break a reply into speakable chunks at sentence boundaries. */
// The Gemini voice quota is tiny (a handful of clips a day), so a reply is sent
// as one request when it fits. Only long replies are split, and then the first
// piece is already being spoken while the rest is still being synthesized.
function splitSpeech(text, max = 320) {
  const parts = String(text).replace(/\s+/g, ' ').trim().match(/[^.!؟?…\n]+[.!؟?…]*/g) || [String(text)];
  const out = [];
  let cur = '';
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    if ((cur + ' ' + p).trim().length <= max) cur = (cur ? cur + ' ' : '') + p;
    else { if (cur) out.push(cur); cur = p; }
  }
  if (cur) out.push(cur);
  return out.length ? out : [String(text)];
}

/* ------------------------------------------------------------- live monitor */

let taskTimer = null;

/** Poll the agent's real activity and put it on the monitor. */
async function refreshActivity() {
  if (!currentAgentId || !stage) return;
  if (stage.showingShot) return;
  if (state.webUntil && Date.now() < state.webUntil) return;
  const r = await getActivity(currentAgentId);
  if (!r.ok || !r.activity) return;
  if (state.lastActivityAt === r.activity.at) return;
  state.lastActivityAt = r.activity.at;
  state.activityUntil = Date.now() + 240000;
  stage.setActivity(r.activity);
}

async function refreshTask() {
  if (!currentAgentId || !stage) return;
  // the search results stay up until the person is done looking at them
  if (state.webUntil && Date.now() < state.webUntil) return;
  // a live activity owns the screen for a while, so the idle task does not wipe it
  if (state.activityUntil && Date.now() < state.activityUntil) return;
  // a live browser frame owns the screen, period
  if (stage.showingShot) return;
  // A browsed page owns the monitor until its timer runs out: the task panel used
  // to repaint over it within six seconds, so the page was never actually seen.
  if (state.pageTimer) return;
  const r = await getTask(currentAgentId);
  if (state.pageTimer) return;
  if (r.ok && r.task) stage.setScreen(r.task);
}

// The dashboard's screen slugs are not the app's character slugs.
const SCREEN_SLUG = { nour: 'noor', siraj: 'siraj', amin: 'amin', hazem: 'hazem', raseed: 'rased', hares: 'haris' };

function startScreenFeed() {
  if (!stage || !stage.startFrameFeed) return;
  const agent = store.getAgent(currentAgentId) || {};
  const slug = SCREEN_SLUG[agent.character] || 'main';
  stage.startFrameFeed(() => fetchAgentScreen(slug), { everyMs: 1000, name: agent.name || '' });
}

function startTaskPolling() {
  stopTaskPolling();
  startScreenFeed();
  refreshTask();
  refreshActivity();
  refreshStatus();
  taskTimer = setInterval(() => {
    refreshActivity();
    refreshTask();
    refreshStatus();
  }, 6000);
}

function stopTaskPolling() {
  if (taskTimer) clearInterval(taskTimer);
  taskTimer = null;
  if (stage && stage.stopFrameFeed) stage.stopFrameFeed();
}

/* --------------------------------------------------------------- reactions */

function cooldownOk(region) {
  const now = performance.now();
  if (now - state.lastAnyTapAt < 260) return false;
  const last = state.lastRegionAt[region] || 0;
  const cool = COOLDOWN_MS[region] ?? COOLDOWN_MS.default;
  if (now - last < cool) return false;
  state.lastAnyTapAt = now;
  state.lastRegionAt[region] = now;
  return true;
}

async function reactTo(region) {
  if (!stage) return;
  const reaction = REACTIONS[region] || REACTIONS.body;
  if (reaction.expression) stage.setExpression(reaction.expression);
  if (reaction.clip) stage.playOnce(reaction.clip);
  if (reaction.gesture) stage.gestureTo(reaction.gesture);
  if (reaction.step) stage.stepTo(reaction.step);

  const line = pickLine(reaction);
  if (line) {
    showSubtitle(line.text, 4200);
    store.addMessage(currentAgentId, 'agent', line.text);
    if (!el.chatSheet.hidden) addToLog('agent', line.text);
    await speakPhrase(line.id, line.text);
  }
  setTimeout(() => stage && stage.setExpression('neutral'), 2600);
}

async function runSit(seated) {
  if (!stage) return false;
  const agent = store.getAgent(currentAgentId) || {};
  const male = (agent.gender || agent.voiceGender) === 'male';
  const done = seated ? stage.sitOnChair() : stage.standUp();
  const line = done
    ? (seated
      ? (male ? 'ماشي، قاعد على الكرسي.' : 'ماشي، قاعدة على الكرسي.')
      : (male ? 'أهو قومت. تحت أمرك.' : 'أهو قومت. تحت أمرك.'))
    : (seated
      ? (male ? 'مش قادر أقعد، مفيش حركة قعود متاحة عندي.' : 'مش قادرة أقعد، مفيش حركة قعود متاحة عندي.')
      : (male ? 'مش قادر أقوم دلوقتي.' : 'مش قادرة أقوم دلوقتي.'));
  if (stage.setExpression) stage.setExpression(done ? 'happy' : 'apologetic');
  showSubtitle(line, 6000);
  addToLog('agent', line);
  store.addMessage(currentAgentId, 'agent', line);
  await withTimeout(speak(line), 25000);
  setTimeout(() => stage && stage.setExpression('neutral'), 2200);
  return true;
}

/** The close-up asks for the sharper render, so the text holds up when it fills the frame. */
function loadHiResScreen() {
  const hi = state.lastPage && state.lastPage.hi;
  if (!hi || !stage) return;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => { if (stage && stage.screenFocus) stage.setScreenContent({ image: img }); };
  img.src = hi + (hi.includes('?') ? '&' : '?') + 't=' + Date.now();
}

/** Put a page she just opened on the monitor, then hand it back to the feed. */
function showBrowsedPage(screen) {
  if (!stage || !screen) return;
  if (screen.step) addToLog('agent', screen.step);
  if (!screen.url) return;

  // The server hands back a path through its own CORS proxy; a bare path resolves
  // against the API base. Every page gets its own URL so nothing is served cached.
  let full = /^https?:/i.test(screen.url) ? screen.url : apiBase() + screen.url;
  // An http image on this https page is mixed content and the browser blocks it
  // outright, so upgrade before loading rather than trusting the server's scheme.
  if (location.protocol === 'https:' && full.startsWith('http://')) full = 'https://' + full.slice(7);
  // No cache-buster on the page picture: the screenshot service renders the page on
  // first request (10+ seconds) and serves it from its own cache after that, so a
  // fresh URL every time meant every visit paid the full render.
  const url = full;

  stage.stopFrameFeed();               // the page owns the monitor for a while
  stage.setScreenContent(null);        // drop the old picture first
  // Never a blank white rectangle: say what is happening until the picture is here.
  if (stage.setScreen) {
    stage.setScreen({ status: 'working', web: { state: 'loading', query: '', line: 'بتحمّل الصفحة…', results: [] } });
  }

  state.lastPage = { hi: screen.hi ? (location.protocol === 'https:' && screen.hi.startsWith('http://') ? 'https://' + screen.hi.slice(7) : screen.hi) : '' };

  const show = (img) => {
    if (!stage) return;
    stage.setScreenContent({ image: img });
    clearTimeout(state.pageTimer);
    const holdPage = () => {
      if (!stage) return;
      // While the close-up is open the page stays: dropping back to the agent panel
      // under a zoomed camera shows her own placeholder instead of the page.
      if (stage.screenFocus) { state.pageTimer = setTimeout(holdPage, 90000); return; }
      state.pageTimer = null;
      stage.setScreenContent(null);
      startScreenFeed();               // back to the agent's own screen
    };
    state.pageTimer = setTimeout(holdPage, 90000);
  };

  const fail = () => {
    if (!stage) return;
    if (stage.setScreen) {
      stage.setScreen({ status: 'blocked', web: { state: 'error', query: '', line: 'تعذر تحميل الصفحة', results: [] } });
    }
    state.pageTimer = setTimeout(() => {
      state.pageTimer = null;
      if (!stage) return;
      stage.setScreenContent(null);
      startScreenFeed();
    }, 20000);
  };

  const img = new Image();
  img.crossOrigin = 'anonymous';       // our proxy sends CORS, so this now works
  img.onload = () => show(img);
  img.onerror = fail;
  img.src = url;
}

/* ------------------------------------------------------------- live browser */

// The monitor shows whatever the working agent last saw in a real browser. The
// frame is uploaded to a fixed path, so nothing has to run a browser here: the
// screen just reads the newest image, cache-busted, every second and a half.
const LIVE_SHOT_PATH = 'assets/live/current.jpg';
const LIVE_LABEL_PATH = 'assets/live/current.txt';
let liveShotTimer = null;

function liveShotUrl() {
  return new URL(LIVE_SHOT_PATH, location.href).href;
}

async function liveLabel() {
  try {
    const r = await fetch(LIVE_LABEL_PATH + '?cb=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return 'متصفح حقيقي';
    const t = (await r.text()).trim().split('\n')[0];
    return t ? t.slice(0, 40) : 'متصفح حقيقي';
  } catch (e) {
    return 'متصفح حقيقي';
  }
}

/** Start showing the live frame once one actually exists, never before. */
function startLiveShot() {
  if (!stage || typeof stage.startShotLoop !== 'function') return;
  // the dashboard frame feed is the screen now; the old page-shot loop would put a
  // white web page back on it
  if (stage.showingFeed) return;
  if (stage.showingShot) return;
  const url = liveShotUrl();
  const probe = new Image();
  probe.onload = async () => {
    const label = await liveLabel();
    stage.startShotLoop(url, 1500, label);
    setInterval(async () => {
      if (stage && stage.showingShot) stage.shotLabel = await liveLabel();
    }, 15000);
  };
  probe.onerror = () => { /* no frame uploaded yet: the activity screen keeps the monitor */ };
  probe.src = url + '?cb=' + Date.now();
}

/** Keep watching for the first frame for a couple of minutes after opening. */
function pollForLiveShot() {
  if (liveShotTimer) clearInterval(liveShotTimer);
  let tries = 0;
  liveShotTimer = setInterval(() => {
    tries++;
    if (!stage || stage.showingShot || tries > 24) {
      clearInterval(liveShotTimer);
      liveShotTimer = null;
      return;
    }
    startLiveShot();
  }, 5000);
}

/* ------------------------------------------------------------- walking about */

// "خد لفه" is not a question: the figure has to actually walk the room.
const WALK_RE = /(?:خد|خدي|خدوا|اعمل)\s*(?:لي)?\s*لف(?:ه|ة)|اتمش(?:ى|ي)|امش(?:ي|ى)|روح\s*(?:هناك|هنا)|روحي\s*(?:هناك|هنا)|لف(?:ي|ى)?\s*(?:في|حول)\s*المكتب|اتحرك(?:ي)?\s*(?:شوية|شويه)|تعالى\s*(?:هنا|جنبي)/;

const SIT_RE = /(?:اقعد|اقعدي|اجلس|اجلسي|خد\s*مكانك|استريح|استريحي|قعادي)/;
const STAND_RE = /(?:قوم|قومي|قف|قفي|اتحرك\s*من\s*مكانك|اقفلي|اقفي)/;

/* A figure command is a short instruction, not any sentence that happens to
 * contain the word. "اقعدي شوية وبعدين دوري على شلمبرجير" is a message for the
 * agent; "اقعدي" is a command for the room. Without this, a whole sentence was
 * swallowed by a canned line and the agent never saw it - which read exactly
 * like the app repeating itself and ignoring the new message. */
// A room command is a room command however long the sentence is: 'اقعدي على الكرسي
// قدام الكمبيوتر' used to be too long for the local path and went to the model,
// which answered 'I cannot move'. It only stands aside when the same message also
// asks for real work.
const WORK_RE = /(?:دوري|دور\s+على|ابحث|ابحثي|افتحي|افتح|شغلي|شغل\s+ال|اكتبي|اكتب|قوليلي|ابعت|اعملي|جهزي|راجعي|لخصي|احسبي)/;
const MOVE_RE = /(?:اقعد|اقعدي|اجلس|اجلسي|قعادي|قوم|قومي|قف|قفي|تعالى|تعالي|روحي|روح|اتحرك|اتحركي|خدي\s*لفة|خد\s*لفة|قربي|ابعدي|خد\s*مكانك|على\s*الكرسي|عند\s*المكتب)/;

function movementCommand(text) {
  const t = String(text || '');
  return MOVE_RE.test(t) && !WORK_RE.test(t);
}

function sitIntent(text) { return movementCommand(text) && SIT_RE.test(String(text || '')); }
function standIntent(text) { return movementCommand(text) && STAND_RE.test(String(text || '')); }

function walkIntent(text) {
  return movementCommand(text) && WALK_RE.test(String(text || ''));
}

async function runWalk() {
  if (!stage) return false;
  const agent = store.getAgent(currentAgentId) || {};
  const male = (agent.gender || agent.voiceGender) === 'male';
  const line = male
    ? 'ماشي، هاخد لفة في المكتب وأرجع.'
    : 'ماشية، هاخد لفة في المكتب وأرجع.';
  if (stage.setExpression) stage.setExpression('happy');
  const started = stage.walkAround({ x: 0.62, z: 0.10, pauseMs: 1800 });
  showSubtitle(line, 6000);
  addToLog('agent', line);
  store.addMessage(currentAgentId, 'agent', line);
  await withTimeout(speak(line), 30000);
  if (!started) {
    const sorry = male ? 'مش قادر أتحرك دلوقتي.' : 'مش قادرة أتحرك دلوقتي.';
    showSubtitle(sorry, 4000);
  }
  setTimeout(() => stage && stage.setExpression('neutral'), 2200);
  return true;
}

/* ------------------------------------------------------------- web on screen */

// Ahmed asks out loud: "افتحي جوجل", "دوري على كذا". That is a real search, so the
// monitor has to show the actual results instead of the agent saying it cannot.
const WEB_VERBS = '(?:دوري|دور|ابحثي|ابحث|بحثي|بحث|فتشي|فتش|هاتي|جيبلي|جيب)';
const WEB_SITES = '(?:جوجل|قوقل|جوجو|جوجل كروم|جوجل دوت كوم|النت|الإنترنت|الانترنت|المتصفح|google)';

function webIntent(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const clean = (q) => String(q || '')
    .replace(/^(?:لي|ليا|بسرعة|كده|دلوقتي|النهاردة|النهارده)\s+/g, '')
    .replace(/\s+(?:على|في|ف)\s*(?:جوجل|قوقل|النت|الإنترنت|الانترنت|google)\s*$/i, '')
    .replace(/[.؟!،,]+$/g, '')
    .trim();

  // "افتحي جوجل ودوري على كذا" / "افتحي جوجل"
  let m = new RegExp(`(?:افتحي|افتح|شغلي|شغل|وريني|روحي)\\s+(?:لي\\s+)?${WEB_SITES}(?:\\s+(?:و)?\\s*${WEB_VERBS}\\s+(?:عن|على|ف)?\\s*(.+))?`, 'i').exec(t);
  if (m) return { query: clean(m[1] || '') };

  // "دوري على أسعار الذهب"
  m = new RegExp(`${WEB_VERBS}\\s+(?:لي\\s+)?(?:عن|على|ف)\\s+(.+)`, 'i').exec(t);
  if (m) return { query: clean(m[1]) };

  // "جوجل أسعار الذهب" / "search gold price"
  m = new RegExp(`^\\s*${WEB_SITES}\\s+(.+)`, 'i').exec(t);
  if (m) return { query: clean(m[1]) };
  m = /^\s*(?:search|google)\s+(?:for\s+)?(.+)/i.exec(t);
  if (m) return { query: clean(m[1]) };

  return null;
}

/** Never let a blocked audio play freeze the screen: the work goes on without it. */
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((res) => setTimeout(res, ms))]);
}

async function runWebTask(query) {
  if (!stage) return false;

  // No question means nothing to search. Ask for it instead of announcing a search
  // that cannot happen, and never let an empty query reach the failure sentence.
  if (!query) {
    const agent = store.getAgent(currentAgentId) || {};
    const male = (agent.gender || agent.voiceGender) === 'male';
    const ask = male ? 'أدور على إيه بالظبط؟' : 'أدور على إيه بالظبط؟';
    showSubtitle(ask, 6000);
    addToLog('agent', ask);
    store.addMessage(currentAgentId, 'agent', ask);
    stage.setScreen({ status: 'ready', web: { state: 'loading', query: '', line: 'اكتب أو قول اللي أدور عليه', results: [] } });
    state.webUntil = Date.now() + 20000;
    await withTimeout(speak(ask), 20000);
    return true;
  }

  // Search first, speak after: the agent only says it opened something once the
  // something is actually there. Until then the screen just shows that it is working.
  if (stage) stage.setExpression('curious');
  stage.setScreen({
    status: 'working',
    web: { state: 'loading', query, line: 'بجيب النتائج…', results: [] }
  });
  state.webUntil = Date.now() + 180000;

  // One retry: a cold free server or a slow engine is the usual reason a search
  // comes back empty-handed, and asking once more fixes it without the person
  // having to repeat themselves.
  let r = await searchWeb(query);
  if (!r.ok || (r.data && r.data.state === 'error')) {
    await new Promise((res) => setTimeout(res, 1200));
    r = await searchWeb(query);
  }

  const results = (r.ok && r.data && r.data.results) || [];
  if (results.length) {
    stage.setScreen({ status: 'done', web: { state: 'ok', query, results } });
    state.webUntil = Date.now() + 180000;
    const top = results[0];
    const line = `فتحت جوجل وبحثت عن ${query}. لاقيت ${results.length} نتيجة، أول واحدة: ${top.title}${top.domain ? ' من ' + top.domain : ''}.`;
    
    showSubtitle(line, Math.max(6000, Math.min(12000, line.length * 90)));
    addToLog('agent', line);
    store.addMessage(currentAgentId, 'agent', line);
    await withTimeout(speak(line), 30000);
    setTimeout(() => stage && stage.setExpression('neutral'), 1800);
    return true;
  }

  const failed = !r.ok || (r.data && r.data.state === 'error');
  // Say what actually went wrong, in words a person can act on. 'جوجل مردّش عليّ'
  // read as a strange name rather than a failure, and named nothing.
  const line = !failed
    ? `مفيش نتيجة واضحة عن ${query}. جرب صيغة تانية.`
    : (r.error === 'http-401'
      ? 'مش متصلة بالسيرفر. راجع رمز الاتصال في الإعدادات ⚙.'
      : `مش قادرة أدور على «${query}» دلوقتي — السيرفر مش بيرد. جرب تاني بعد شوية.`);
  stage.setScreen({
    status: 'blocked',
    web: { state: 'error', query, line, results: [] }
  });
  state.webUntil = Date.now() + 60000;
  showSubtitle(line, 7000);
  addToLog('agent', line);
  store.addMessage(currentAgentId, 'agent', line);
  await withTimeout(speak(line), 30000);
  setTimeout(() => stage && stage.setExpression('neutral'), 1800);
  return true;
}

/* --------------------------------------------------------------------- chat */

async function send(text, alreadyLogged = false) {
  const clean = String(text || '').trim();
  if (!clean || !currentAgentId) return;
  // One answer at a time, but never a silent drop: a message typed while the last
  // one is still being answered is kept and sent right after it.
  if (state.busy) {
    if (state.pending.length < 5) state.pending.push(clean);
    if (!alreadyLogged) addToLog('user', clean);
    showSubtitle('استلمتها، هرد عليها بعد ما أخلص اللي قبله.', 3500);
    return;
  }
  state.busy = true;
  const agentId = currentAgentId;
  const clientId = newClientId();
  // if any single step hangs (a blocked audio play, a dead network), the app must
  // still come back to life instead of ignoring every later message
  const watchdog = setTimeout(() => {
    state.busy = false;
    setStatus('جاهزة');
  }, 90000);
  closeComposer();
  // Work happens at the desk: she takes the chair first, then thinks and types.
  if (stage && stage.sitOnChair && !stage.seated) {
    try { stage.sitOnChair(); } catch (e) { /* the room is not ready yet */ }
  }
  if (!alreadyLogged) addToLog('user', clean);
  warmUp();
  showSubtitle('…', 60000);
  setStatus('بيفكر', 'busy');
  if (stage) stage.setExpression('curious');

  try {
    if (sitIntent(clean)) {
      await runSit(true);
      state.busy = false;
      setStatus('جاهزة');
      return;
    }
    if (standIntent(clean) && stage && stage.sitting) {
      await runSit(false);
      state.busy = false;
      setStatus('جاهزة');
      return;
    }
    if (walkIntent(clean)) {
      await runWalk();
      state.busy = false;
      setStatus('جاهزة');
      return;
    }
    // A browsing request goes to the server now, not to a local search: the server
    // opens the real page, puts it on the monitor and answers from what is on it.
    // A local search here only ever produced 'no clear result' and never an answer.
    const web = webIntent(clean);
    if (web && web.query && !bridgeToken()) {
      // unpaired device: nothing to ask, so the local search is the only screen
      await runWebTask(web.query);
      state.busy = false;
      setStatus('جاهزة');
      return;
    }
    // The message is kept until an answer arrives, so a dropped connection costs
    // a retry and not the message. The id travels with it, so a retry is the same
    // question and never a second one.
    store.queueOutbox({ agentId, text: clean, clientId });

    // "شاشة الكمبيوتر" is a request for the close-up, not a question for the web.
    if (stage && /(?:^|\s)(?:شاشة\s*الكمبيوتر|قرّب\s*الشاشة|قربي\s*الشاشة)(?:\s|$)/.test(clean) && !stage.screenFocus) {
      stage.focusScreen(true);
      loadHiResScreen();
    }
    // The picture of the page goes up while she is still reading it: the monitor
    // opens the site first, the answer follows. A failure here changes nothing.
    if (web && web.query && bridgeToken() && stage) {
      browseStartOnServer(clean).then((r) => {
        if (r.ok && r.data && r.data.url) showBrowsedPage(r.data);
      }).catch(() => {});
    }
    const res = await chat.reply(clean, { clientId });
    // She opened a page: put it on the monitor before the answer is spoken, so the
    // work is visible instead of just described.
    if (res.screen) showBrowsedPage(res.screen);
    let answer = res.text;
    if (res.pending) {
      answer = await awaitReply(res.messageId);
      if (answer) store.addMessage(agentId, 'agent', answer);
    }
    // The request timed out before the server's own wait window closed. The answer
    // may still be on its way, keyed by the id we sent, so ask for it by that id.
    if (!answer && res.error === 'timeout') {
      answer = await awaitReply(res.clientId || clientId, { intervalMs: 2500, tries: 6 });
      if (answer) store.addMessage(agentId, 'agent', answer);
    }
    // Three different failures with three different fixes. Saying 'did not answer'
    // for all of them is what wasted an evening.
    if (!answer && res.error === 'unauthorized') {
      // The link token on this device is older than the one the server accepts,
      // which is not something the person can fix from here and not their fault.
      // Say it quietly, keep the message in the outbox, and keep trying by itself.
      setStatus('مش متصل', 'off');
      showSubtitle('الرسالة محفوظة عندي، وهحاول أوصل تاني لوحدي.', 5000);
      clearTimeout(send._authRetry);
      send._authRetry = setTimeout(() => { flushOutbox().catch(() => {}); }, 20000);
      return;
    }
    if (!answer && res.error === 'no-server') {
      showConnectBar('مفيش عنوان خادم — اظبط عنوان الخادم من الإعدادات');
      setStatus('مش متصل', 'off');
      return;
    }
    if (!answer) {
      // Say which side is quiet: the server answered, the character did not. The
      // message stays queued, so nothing has to be typed twice.
      showSubtitle('الوكيل مش بيرد دلوقتي. الرسالة محفوظة عندي، وهحاول أوصلها لوحدي.', 7000);
      setStatus('مش ردّت', 'off');
      return;
    }
    store.dropOutbox(clientId);
    showSubtitle(answer, Math.max(4200, Math.min(11000, answer.length * 90)));
    addToLog('agent', answer, res.link ? 'OpenHands' : undefined);
    const expression = res.expression || expressionFor(answer);
    if (expression && stage) stage.setExpression(expression);
    await speak(answer);
    refreshTask();
    setTimeout(() => stage && stage.setExpression('neutral'), 2200);
  } catch (e) {
    console.error(e);
    showSubtitle('حصلت مشكلة عندي. جرب تاني.', 4000);
  } finally {
    clearTimeout(watchdog);
    state.busy = false;
    setStatus('جاهزة');
    // the next message that arrived while this one was being answered
    if (state.pending.length) {
      const next = state.pending.shift();
      setTimeout(() => { send(next, true).catch(() => {}); }, 250);
    }
  }
}

/**
 * Wait for an answer that was still being written when the request ended.
 * Returns the text, or '' when the character really did not answer.
 */
async function awaitReply(messageId, { intervalMs = 2000, tries = 13 } = {}) {
  if (!messageId) return '';
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const r = await chatReply(messageId);
    if (r.ok && r.state === 'ready' && r.text) return r.text;
    if (!r.ok && r.error === 'http-404') return '';
  }
  return '';
}

/** Send what was queued while the phone had no connection, one at a time. */
async function flushOutbox() {
  if (!currentAgentId || state.busy) return;
  const queued = store.outbox(currentAgentId);
  if (!queued.length) return;
  const entry = queued[0];
  state.busy = true;
  setStatus('بيفكر', 'busy');
  try {
    const res = await chat.reply(entry.text, { clientId: entry.clientId, alreadyLogged: true });
    let answer = res.text;
    if (res.pending) {
      answer = await awaitReply(res.messageId);
      // chat.js only records the answer it received itself; a late one is ours.
      if (answer) store.addMessage(currentAgentId, 'agent', answer);
    }
    if (!answer) return;
    store.dropOutbox(entry.clientId);
    showSubtitle(answer, Math.max(4200, Math.min(11000, answer.length * 90)));
    addToLog('agent', answer);
    await speak(answer);
  } finally {
    state.busy = false;
    setStatus('جاهزة');
  }
}

/** Is this character on duty, or is nobody behind the screen right now? */
async function refreshStatus() {
  const agent = store.getAgent(currentAgentId);
  if (!agent || !agent.character || !stage) return;
  const r = await bridgeStatus(agent.character);
  if (!r.ok) return;
  state.live = r.live;
  if (state.busy) return;
  // The bridge listener can be away while the server still answers every message
  // itself, so 'not connected' was a lie the person could see. Only a server that
  // cannot be reached is 'not connected'.
  if (!r.live) {
    const h = await health();
    if (h.ok) {
      if (el.statusText.textContent === 'مش متصلة') setStatus('جاهزة');
      return;
    }
    setStatus('مش متصلة', 'off');
  } else if (el.statusText.textContent === 'مش متصلة') setStatus('جاهزة');
}

function newClientId() {
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/* ---------------------------------------------------------------- composer */

// The text input is always on screen, so "open" just focuses it and "close" clears it.
function openComposer() {
  setTimeout(() => el.input.focus(), 60);
}

function closeComposer() {
  el.input.value = '';
}

/* ------------------------------------------------------------------- wiring */

/* ------------------------------------------------------------ section tabs */

// The four section tabs open an empty panel (title + back arrow). The assistant tab is home.
function showAssistantTab() {
  el.tabPanel.hidden = true;
  setTabActive('assistant');
}

function setTabActive(name) {
  for (const t of el.tabs.querySelectorAll('.tab')) {
    const on = t.dataset.tab === name;
    t.classList.toggle('is-active', on);
    if (on) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  }
}

// The tasks and reports tabs show the agents' real state, not an empty page.
function agoShort(iso) {
  if (!iso) return 'مفيش بيانات';
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 1) return 'دلوقتي';
  if (mins < 60) return `قبل ${mins} دقيقة`;
  const h = Math.round(mins / 60);
  if (h < 24) return `قبل ${h} ساعة`;
  return `قبل ${Math.round(h / 24)} يوم`;
}

async function renderAgentsPanel() {
  const body = $('#tabPanelBody');
  if (!body) return;
  body.textContent = 'بتحمّل…';
  const r = await agentsStatusOnServer();
  if (!r.ok) {
    body.textContent = r.error === 'unauthorized'
      ? 'مش متوصلة بالسيرفر — اظبط الرابط والتوكن من الإعدادات.'
      : 'مش موصولة بالسيرفر دلوقتي.';
    return;
  }
  const agents = (r.data && r.data.agents) || [];
  if (!agents.length) { body.textContent = 'مفيش وكلاء مسجلين.'; return; }
  body.textContent = '';
  const head = document.createElement('p');
  head.className = 'agents-updated';
  head.textContent = `آخر تحديث: ${agoShort(r.data.updated)}`;
  body.appendChild(head);
  for (const a of agents) {
    const row = document.createElement('div');
    row.className = 'agent-row';
    const name = document.createElement('strong');
    name.textContent = `${a.name} (${a.role})`;
    row.appendChild(name);
    const line = document.createElement('span');
    const t = a.task;
    line.textContent = t && t.title
      ? `${t.title}${t.detail ? ` — ${t.detail}` : ''} · ${agoShort(a.lastActive)}`
      : 'مفيش بيانات';
    row.appendChild(line);
    body.appendChild(row);
  }
}

function wireTabs() {
  el.tabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    if (btn.dataset.tab === 'assistant') { showAssistantTab(); return; }
    el.tabPanelTitle.textContent = btn.querySelector('span').textContent;
    el.tabPanel.hidden = false;
    setTabActive(btn.dataset.tab);
    if (btn.dataset.tab === 'tasks' || btn.dataset.tab === 'reports') renderAgentsPanel();
  });
  $('#btnTabBack').addEventListener('click', showAssistantTab);
}

function wireStageInput() {
  const canvas = $('#stage');
  canvas.tabIndex = 0;
  let pointers = new Map();
  let gesture = null;
  const setGazePointer = (e) => {
    if (!stage) return;
    const rect = canvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    stage.setPointer?.(nx, ny);
  };
  const pointerPair = () => [...pointers.values()].slice(0, 2);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // Movement is by command now: «روحي هناك» and «اقعدي» walk her about. The
  // d-pad and WASD were removed at Ahmed's request, so nothing here listens for
  // them any more.
  canvas.addEventListener('pointerdown', (e) => {
    player.unlock();
    canvas.focus({ preventScroll: true });
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      gesture = {
        downAt: performance.now(), startX: e.clientX, startY: e.clientY,
        lastX: e.clientX, lastY: e.clientY, dragged: false,
        pinchDistance: 0
      };
    } else if (pointers.size === 2 && gesture) {
      const [a, b] = pointerPair();
      gesture.dragged = true;
      gesture.pinchDistance = distance(a, b);
    }
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  });
  canvas.addEventListener('pointerup', (e) => {
    const tap = gesture && !gesture.dragged && pointers.size === 1 && performance.now() - gesture.downAt <= 700;
    pointers.delete(e.pointerId);
    if (pointers.size) {
      if (gesture) {
        const remaining = pointers.values().next().value;
        gesture.dragged = true;
        gesture.pinchDistance = 0;
        gesture.lastX = remaining.x;
        gesture.lastY = remaining.y;
      }
      return;
    }
    if (tap && stage && !state.loadingAvatar) {
      // Tapping the monitor zooms in; a drag never turns into a screen/avatar tap.
      if (stage.pickScreen(e.clientX, e.clientY)) {
        const on = !stage.screenFocus;
        stage.focusScreen(on);
        if (on) showSubtitle('قربت على الشاشة. المس بره عشان ترجع.', 3200);
      } else if (stage.screenFocus) {
        stage.focusScreen(false);
      } else {
        const hit = stage.pickRegion(e.clientX, e.clientY);
        if (hit && cooldownOk(hit.region)) reactTo(hit.region);
      }
    }
    gesture = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    const point = pointers.get(e.pointerId);
    if (point) {
      const previous = { x: point.x, y: point.y };
      point.x = e.clientX;
      point.y = e.clientY;
      if (pointers.size >= 2 && gesture) {
        const [a, b] = pointerPair();
        const d = distance(a, b);
        if (gesture.pinchDistance) {
          stage?.zoomRoom?.(gesture.pinchDistance - d);
        }
        gesture.pinchDistance = d;
        gesture.dragged = true;
      } else if (gesture) {
        if (!gesture.dragged && Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY) > 6) gesture.dragged = true;
        if (gesture.dragged) stage?.orbitRoom?.(e.clientX - gesture.lastX, e.clientY - gesture.lastY);
        else setGazePointer(e);
        gesture.lastX = e.clientX;
        gesture.lastY = e.clientY;
      }
    } else {
      setGazePointer(e);
    }
  });
  canvas.addEventListener('pointercancel', (e) => {
    pointers.delete(e.pointerId);
    if (!pointers.size) gesture = null;
  });
  canvas.addEventListener('wheel', (e) => {
    if (!stage?.roomNav?.enabled) return;
    e.preventDefault();
    if (stage.screenFocus) stage.zoomScreen(e.deltaY); else stage.zoomRoom(e.deltaY);
  }, { passive: false });
  $('#roomControls')?.addEventListener('click', (e) => {
    const button = e.target.closest('button[data-room-action]');
    if (!button || !stage?.roomNav?.enabled) return;
    e.preventDefault();
    const step = 56;
    switch (button.dataset.roomAction) {
      case 'turn-left': stage.orbitRoom(step, 0); break;
      case 'turn-right': stage.orbitRoom(-step, 0); break;
      case 'tilt-up': stage.orbitRoom(0, -step); break;
      case 'tilt-down': stage.orbitRoom(0, step); break;
      case 'zoom-in': stage.zoomRoom(-120); break;
      case 'zoom-out': stage.zoomRoom(120); break;
      case 'reset': stage.resetRoomView?.(); break;
      case 'screen': {
        const on = !stage.screenFocus;
        stage.focusScreen(on);
        if (on) loadHiResScreen();
        showSubtitle(on ? 'قربت على الشاشة. دوس تاني عشان ترجع.' : 'رجعت للغرفة.', 2600);
        break;
      }
    }
  });
  canvas.addEventListener('keydown', (e) => {
    if (!stage?.roomNav?.enabled) return;
    const key = e.key.toLowerCase();
    const step = e.shiftKey ? 64 : 48;
    if (key === 'arrowleft') stage.orbitRoom(step, 0);
    else if (key === 'arrowright') stage.orbitRoom(-step, 0);
    else if (key === 'arrowup') stage.orbitRoom(0, -step);
    else if (key === 'arrowdown') stage.orbitRoom(0, step);
    else if (key === '+' || key === '=') stage.zoomRoom(-120);
    else if (key === '-') stage.zoomRoom(120);
    else if (key === '0') stage.resetRoomView?.();
    else return;
    e.preventDefault();
  });
}

function wireVoiceInput() {
  el.mic.addEventListener('click', () => {
    player.unlock();
    if (voice.listening) {
      voice.stopListening();
      el.mic.classList.remove('listening');
      setStatus('جاهزة');
      return;
    }
    if (!voice.recognitionSupported) {
      showSubtitle('الميكروفون مش متاح في المتصفح ده. اكتب وأنا أرد.', 5000);
      openComposer();
      return;
    }
    const started = voice.listen({
      lang: store.settings.lang,
      onStart: () => {
        el.mic.classList.add('listening');
        setStatus('بيسمع', 'busy');
        showSubtitle('بسمعك…', 20000);
      },
      onPartial: (t) => showSubtitle(t || 'بسمعك…', 20000),
      onFinal: (t) => {
        el.mic.classList.remove('listening');
        setStatus('جاهزة');
        send(t);
      },
      onError: (code) => {
        el.mic.classList.remove('listening');
        setStatus('جاهزة');
        const msg = (code === 'not-allowed' || code === 'service-not-allowed')
          ? 'محتاج تسمح للميكروفون من إعدادات Safari. تقدر تكتب بدالها.'
          : 'الميكروفون مش راضي يشتغل. اكتب وأنا أرد.';
        showSubtitle(msg, 5200);
      },
      onEnd: () => el.mic.classList.remove('listening')
    });
    if (!started) {
      showSubtitle('الميكروفون مش متاح. اكتب وأنا أرد.', 5200);
      openComposer();
    }
  });

  el.mute.addEventListener('click', () => {
    const on = !store.settings.voice;
    store.setSettings({ voice: on });
    el.mute.classList.toggle('off', !on);
    if (!on) player.stop();
  });

  el.send.addEventListener('click', () => {
    const v = el.input.value;
    closeComposer();
    send(v);
  });
  el.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = el.input.value;
      closeComposer();
      send(v);
    }
  });
}

function syncAgentSettings() {
  const agent = store.getAgent(currentAgentId);
  if (!agent) return;
  $('#setName').value = agent.name;
  $('#setRole').value = agent.role;
  $('#setTone').value = agent.tone;
  $('#setVoiceGender').value = agent.voiceGender || 'female';
  $('#setApiBase').value = apiBase();
  $('#setBridgeToken').value = bridgeToken();
  renderFacts();
}

function syncGlobalSettings() {
  $('#setUserName').value = store.userName;
  $('#setVoice').checked = !!store.settings.voice;

  // The server address is shown as a real value, not a placeholder: an empty box
  // read as 'not configured' and left the pairing button looking dead.
  const baseField = $('#setApiBase');
  if (baseField) baseField.value = apiBase();

  // The token field and its hint have to show what is actually stored, or the
  // settings look empty and the saved token reads as lost.
  const token = bridgeToken();
  const field = $('#setBridgeToken');
  if (field) field.value = token;
  const hint = $('#tokenState');
  if (hint) {
    hint.textContent = token
      ? 'الرمز محفوظ على الجهاز، وهو اللي بيفتح الاتصال بـInstinct.'
      : 'مفيش رمز محفوظ. السيرفر مش بيرد على أي طلب من غير الرمز.';
  }

  // Is this device paired? /health is open, so it cannot answer that: the frame
  // request can. One request, on opening the settings only.
  const pair = $('#pairState');
  if (pair) {
    if (!token) {
      pair.textContent = 'الجهاز مش متزاوج. الصق رمز الاتصال هنا مرة واحدة.';
    } else {
      pair.textContent = 'بختبر الرمز…';
      const agent = store.getAgent(currentAgentId) || {};
      const slug = SCREEN_SLUG[agent.character] || 'main';
      checkPairing(slug).then((r) => {
        if (r.ok) {
          pair.textContent = 'الجهاز متزاوج ✓ — الشاشة هتشتغل أول ما الوكيل يرفع فريم.';
        } else if (r.status === 401) {
          pair.textContent = 'الرمز مش مقبول (401). راجع الرمز وجرب تاني.';
        } else if (r.error === 'no-server') {
          pair.textContent = 'مفيش عنوان سيرفر متظبط.';
        } else {
          pair.textContent = `مش قادر أتأكد دلوقتي (${r.error}).`;
        }
      }).catch(() => {});
    }
  }

  // And ask the server once, so 'not connected' becomes a real answer.
  health().then((h) => {
    const state = $('#serverState');
    if (!state) return;
    const audio = (h.data && h.data.audio && h.data.audio.mode) || '—';
    // /health is open, so it says nothing about THIS device's token. Claiming one
    // here read as 'paired' next to 'not paired' below, so it is gone.
    state.textContent = h.ok ? `متوصل — الصوت: ${audio}` : `مش راضي يوصل (${h.error})`;
  }).catch(() => {});
}

function wireSettings() {
  $('#btnGlobalSettings').addEventListener('click', () => {
    syncGlobalSettings();
    openSheet($('#sheetGlobal'));
  });
  $('#btnAgentSettings').addEventListener('click', () => {
    syncAgentSettings();
    openSheet($('#sheetAgent'));
  });

  document.querySelectorAll('[data-close]').forEach((n) => {
    n.addEventListener('click', () => {
      const sheet = n.closest('.sheet');
      if (sheet) closeSheet(sheet);
    });
  });

  // agent fields
  $('#setName').addEventListener('change', (e) => {
    const v = e.target.value.trim() || 'وكيل';
    store.updateAgent(currentAgentId, { name: v, greeting: `أهلاً. أنا ${v}. تحت أمرك.` });
    el.agentName.textContent = v;
    el.chatTitle.textContent = v;
    renderCards();
  });
  $('#setRole').addEventListener('change', (e) => {
    store.updateAgent(currentAgentId, { role: e.target.value.trim() || 'مساعد' });
    renderCards();
  });
  $('#setTone').addEventListener('change', (e) => {
    store.updateAgent(currentAgentId, { tone: e.target.value });
  });
  const defaultBase = $('#setApiBaseDefault');
  if (defaultBase) {
    defaultBase.addEventListener('click', async () => {
      setApiBase('');
      $('#setApiBase').value = apiBase();
      const state = $('#setApiState');
      if (state) state.textContent = 'رجعت للعنوان الافتراضي';
    });
  }
  $('#setApiBase').addEventListener('change', async (e) => {
    setApiBase(e.target.value.trim());
    const state = $('#serverState');
    if (!apiBase()) { state.textContent = 'مش متوصل'; return; }
    state.textContent = 'بفحص…';
    const h = await health();
    const d = h.data || {};
    const audio = d.audio && d.audio.mode === 'disabled' ? 'مقفول' : 'من Instinct';
    state.textContent = h.ok ? `متوصل — الصوت: ${audio}` : `مش راضي يوصل (${h.error})`;
  });
  $('#setBridgeToken').addEventListener('change', (e) => {
    setBridgeToken(e.target.value.trim());
    const hint = $('#tokenState');
    if (hint) {
      hint.textContent = bridgeToken()
        ? 'الرمز محفوظ على الجهاز، وهو اللي بيفتح الاتصال بـInstinct.'
        : 'مفيش رمز محفوظ. السيرفر مش بيرد على أي طلب من غير الرمز.';
    }
  });

  // One button, one answer: save, then ask the server whether the token opens it.
  // A pasted pairing link is accepted as it is; the token is what matters.
  const saveToken = $('#btnSaveToken');
  if (saveToken) {
    saveToken.addEventListener('click', async () => {
      const field = $('#setBridgeToken');
      const pair = $('#pairState');
      const hint = $('#tokenState');
      const raw = String((field && field.value) || '').trim();
      const m = /[#&?]token=([A-Za-z0-9._~-]{4,300})/.exec(raw);
      const token = m ? m[1] : raw;
      if (!token) {
        if (pair) pair.textContent = 'الصق الرمز الأول.';
        if (field) field.focus();
        return;
      }
      // Nothing here may be silent: the button answers before the network does.
      const started = Date.now();
      const say = (text) => { if (pair) pair.textContent = text; };
      saveToken.textContent = 'بيحاول…';
      saveToken.disabled = true;
      say('بيحاول… السيرفر المجاني بينام، فأول طلب ممكن ياخد لحد دقيقة.');
      setBridgeToken(token);
      if (field) field.value = token;
      if (hint) hint.textContent = 'الرمز محفوظ على الجهاز، وهو اللي بيفتح الاتصال بـInstinct.';
      const base = apiBase();
      if (!base) {
        saveToken.textContent = 'احفظ واختبر';
        saveToken.disabled = false;
        say('عنوان الخادم مطلوب. اكتبه في الخانة اللي فوق الأول.');
        return;
      }
      const agent = store.getAgent(currentAgentId) || {};
      const slug = SCREEN_SLUG[agent.character] || 'main';
      const r = await checkPairing(slug, 60000);
      saveToken.textContent = 'احفظ واختبر';
      saveToken.disabled = false;
      const secs = Math.round((Date.now() - started) / 1000);
      if (r.ok) {
        say(`تم. الجهاز متزاوج ✓ (${secs} ثانية) — الشاشة هتشتغل أول ما الوكيل يرفع فريم.`);
        // the feed was showing 'not paired': ask it again now, no reload needed
        startScreenFeed();
        showSubtitle('الجهاز اتزاوج.', 3000);
      } else if (r.status === 401) {
        say(`الرمز غلط (401). راجع الرمز وجرب تاني. — ${base}`);
      } else if (r.error === 'no-server') {
        say('عنوان الخادم مطلوب. اكتبه في الخانة اللي فوق الأول.');
      } else if (r.error === 'timeout') {
        say('السيرفر مردش في ٦٠ ثانية. جرّب تاني بعد شوية — الخدمة المجانية بتنام.');
      } else {
        say(`مش قادر أتصل بالسيرفر (${r.error}). — ${base}`);
      }
    });
  }
  $('#setVoiceGender').addEventListener('change', (e) => {
    store.updateAgent(currentAgentId, { voiceGender: e.target.value });
  });
  $('#btnClearMemory').addEventListener('click', () => {
    store.clearAgentMemory(currentAgentId);
    renderFacts();
    showSubtitle('مسحت ذاكرة الوكيل.', 3000);
  });
  $('#btnDeleteAgent').addEventListener('click', () => {
    const agent = store.getAgent(currentAgentId);
    if (!agent) return;
    if (!window.confirm(`تحذف ${agent.name}؟ هتتمسح ذاكرته ومحادثته.`)) return;
    store.removeAgent(currentAgentId);
    closeSheet($('#sheetAgent'));
    goHome();
  });

  // global fields
  $('#setUserName').addEventListener('change', (e) => { store.userName = e.target.value; });
  $('#setVoice').addEventListener('change', (e) => {
    store.setSettings({ voice: e.target.checked });
    el.mute.classList.toggle('off', !e.target.checked);
    if (!e.target.checked) player.stop();
  });


  // add agent
  let pickedAvatar = AVATARS[0].id;
  const pickWrap = $('#avatarPick');
  AVATARS.forEach((av) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'avatar-opt' + (av.id === pickedAvatar ? ' selected' : '');
    b.dataset.avatar = av.id;
    b.innerHTML = `<img src="${av.thumb}" alt=""><span>${av.label}</span>`;
    b.addEventListener('click', () => {
      pickedAvatar = av.id;
      pickWrap.querySelectorAll('.avatar-opt').forEach(n => n.classList.toggle('selected', n.dataset.avatar === av.id));
    });
    pickWrap.appendChild(b);
  });

  $('#btnCreateAgent').addEventListener('click', () => {
    const name = $('#newName').value.trim();
    if (!name) { $('#newName').focus(); return; }
    const role = $('#newRole').value.trim() || 'مساعد';
    const tone = $('#newTone').value;
    const av = AVATARS.find(a => a.id === pickedAvatar) || AVATARS[0];
    const agent = store.addAgent({ name, role, tone, avatar: av.id, accent: '#7aa2ff' });
    $('#newName').value = '';
    $('#newRole').value = '';
    closeSheet($('#sheetAdd'));
    renderCards();
    openAgent(agent.id);
  });
}

/* --------------------------------------------------------------------- boot */

function boot() {
  renderCards();

  $('#btnAddAgent').addEventListener('click', () => openSheet($('#sheetAdd')));
  $('#btnBack').addEventListener('click', goHome);
  $('#btnChat').addEventListener('click', () => {
    renderLog();
    openSheet(el.chatSheet);
  });

  wireSettings();
  wireVoiceInput();
  wireTabs();

  // iOS only allows audio that starts inside a gesture, so every tap on the app
  // (the send button included) is a chance to unlock the player - not just the first.
  document.addEventListener('pointerdown', () => { player.unlock(); }, { capture: true });
  const sendBtn = $('#btnSend');
  if (sendBtn) sendBtn.addEventListener('pointerdown', () => { player.unlock(); }, { capture: true });
  warmUp();
  // Render sleeps after 15 idle minutes, and the first message after a sleep
  // used to come back 504 while the user read it as the agent being broken.
  setInterval(warmUp, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) warmUp(); });
  loadPhrases();

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      player.stop();
      voice.stopListening();
      el.mic.classList.remove('listening');
    }
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      // updateViaCache 'none': the worker script itself must not come from the
      // HTTP cache, or a new build waits behind an old one.
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          reg.update().catch(() => {});
          document.addEventListener('visibilitychange', () => {
            if (!document.hidden) reg.update().catch(() => {});
          });
          // A new build that takes over must not leave the person on the old one:
          // say it, and reload once, by itself.
          reg.addEventListener('updatefound', () => {
            const sw = reg.installing;
            if (!sw) return;
            sw.addEventListener('statechange', () => {
              if (sw.state === 'installed' && navigator.serviceWorker.controller) {
                showSubtitle('فيه تحديث — بحدّث التطبيق دلوقتي.', 4000);
                sw.postMessage({ type: 'skip-waiting' });
                setTimeout(() => location.reload(), 900);
              }
            });
          });
        })
        .catch((e) => console.warn('sw failed', e));
      // the worker took control of this page without a reload of its own
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (document.__swReloaded) return;
        document.__swReloaded = true;
        setTimeout(() => location.reload(), 300);
      });
    });
  }

  el.boot.classList.add('hide');
  setTimeout(() => { el.boot.style.display = 'none'; }, 500);
}

boot();
