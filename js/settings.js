// مواعيد الوكلاء — شاشة واحدة، تحفظ على الجسر وقاعدة البيانات.
//
// The bridge owns the duty windows now, so this page is a thin client: read
// /bridge/schedule, let the user change one character, PUT it back. The token
// is the same one the chat app already stores on this device.

import { apiBase, bridgeToken, setBridgeToken } from './api.js';

const DAYS = [
  ['sun', 'الأحد'], ['mon', 'الاثنين'], ['tue', 'الثلاثاء'], ['wed', 'الأربعاء'],
  ['thu', 'الخميس'], ['fri', 'الجمعة'], ['sat', 'السبت']
];

const BRIDGE_DEFAULT = 'https://agents-bridge.onrender.com';

// الصفحة دي بتخص الجسر تحديدًا: لو الجهاز مش متظبط على جسر الوكلاء، نكلّم جسر الوكلاء.
function base() {
  const stored = apiBase();
  return stored && /agents-bridge/.test(stored) ? stored : BRIDGE_DEFAULT;
}

const list = document.getElementById('list');
const toast = document.getElementById('toast');
const tokenBox = document.getElementById('tokenBox');

let flashTimer = 0;
function flash(message, isError) {
  toast.textContent = message;
  toast.className = 'toast show' + (isError ? ' err' : '');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { toast.className = 'toast'; }, 2600);
}

async function call(path, options = {}) {
  const token = bridgeToken();
  if (!token) throw new Error('token_missing');
  const response = await fetch(base() + path, {
    ...options,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...(options.headers || {}) }
  });
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch (e) { body = { raw: text }; }
  if (!response.ok) throw new Error(body.error || ('http_' + response.status));
  return body;
}

function scheduleOf(entry) {
  const schedule = entry.schedule || {};
  return {
    days: Array.isArray(schedule.days) && schedule.days.length ? schedule.days : ((entry.window && entry.window.days) || []),
    from: schedule.from || (entry.window && entry.window.from) || '00:00',
    to: schedule.to || (entry.window && entry.window.to) || '24:00',
    always: Boolean(schedule.always || entry.always)
  };
}

function card(entry) {
  const schedule = scheduleOf(entry);
  const el = document.createElement('section');
  el.className = 'card';

  const head = document.createElement('div');
  head.className = 'head';
  const title = document.createElement('div');
  const nameEl = document.createElement('div');
  nameEl.className = 'name';
  nameEl.textContent = entry.name || entry.character;
  const roleEl = document.createElement('div');
  roleEl.className = 'role';
  roleEl.textContent = entry.character;
  title.append(nameEl, roleEl);
  const pill = document.createElement('span');
  pill.className = 'pill ' + (entry.onDuty ? 'on' : 'off');
  pill.textContent = entry.onDuty ? 'في وقت العمل' : 'خارج وقت العمل';
  head.append(title, pill);

  const days = document.createElement('div');
  days.className = 'days';
  for (const [key, label] of DAYS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'day';
    chip.textContent = label;
    chip.dataset.day = key;
    chip.setAttribute('aria-pressed', String(schedule.days.includes(key)));
    chip.addEventListener('click', () => {
      chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
    });
    days.appendChild(chip);
  }

  const times = document.createElement('div');
  times.className = 'times';
  const fromWrap = document.createElement('div');
  fromWrap.innerHTML = '<label>من</label>';
  const fromInput = document.createElement('input');
  fromInput.type = 'time';
  fromInput.value = schedule.from === '24:00' ? '00:00' : schedule.from;
  fromWrap.appendChild(fromInput);
  const toWrap = document.createElement('div');
  toWrap.innerHTML = '<label>إلى</label>';
  const toInput = document.createElement('input');
  toInput.type = 'time';
  toInput.value = schedule.to === '24:00' ? '23:59' : schedule.to;
  toWrap.appendChild(toInput);
  times.append(fromWrap, toWrap);

  const row = document.createElement('div');
  row.className = 'row';
  const toggleLabel = document.createElement('label');
  toggleLabel.className = 'toggle';
  const always = document.createElement('input');
  always.type = 'checkbox';
  always.checked = schedule.always;
  toggleLabel.append(always, document.createTextNode(' ٢٤ ساعة (دايمًا شغال)'));
  row.appendChild(toggleLabel);

  const save = document.createElement('button');
  save.className = 'save';
  save.type = 'button';
  save.textContent = 'حفظ';

  const setAlways = (on) => {
    times.classList.toggle('always-off', on);
    days.classList.toggle('always-off', on);
  };
  setAlways(always.checked);
  always.addEventListener('change', () => setAlways(always.checked));

  save.addEventListener('click', async () => {
    save.disabled = true;
    save.textContent = 'بيتحفظ…';
    try {
      const picked = [...days.querySelectorAll('.day')]
        .filter((chip) => chip.getAttribute('aria-pressed') === 'true')
        .map((chip) => chip.dataset.day);
      const body = always.checked
        ? { character: entry.character, always: true }
        : {
          character: entry.character,
          days: picked,
          from: fromInput.value || '00:00',
          to: toInput.value || '24:00',
          always: false
        };
      const saved = await call('/bridge/schedule', { method: 'PUT', body: JSON.stringify(body) });
      pill.className = 'pill ' + (saved.onDuty ? 'on' : 'off');
      pill.textContent = saved.onDuty ? 'في وقت العمل' : 'خارج وقت العمل';
      flash('اتحفظ — ' + (entry.name || entry.character));
    } catch (error) {
      flash('مش اتحفظ: ' + (error.message === 'token_missing' ? 'المفتاح ناقص' : error.message), true);
    } finally {
      save.disabled = false;
      save.textContent = 'حفظ';
    }
  });

  el.append(head, days, times, row, save);
  return el;
}

async function load() {
  list.innerHTML = '<p class="sub">بيحمّل…</p>';
  try {
    const data = await call('/bridge/schedule');
    const entries = data.characters || [];
    list.innerHTML = '';
    if (!entries.length) list.innerHTML = '<p class="sub">مفيش وكلاء.</p>';
    for (const entry of entries) list.appendChild(card(entry));
  } catch (error) {
    if (error.message === 'token_missing') {
      tokenBox.hidden = false;
      list.innerHTML = '<p class="sub">محتاج مفتاح الجسر الأول.</p>';
      return;
    }
    list.innerHTML = '';
    flash('مش قادر أقرأ المواعيد: ' + error.message, true);
  }
}

document.getElementById('tokenSave').addEventListener('click', () => {
  const value = document.getElementById('tokenInput').value.trim();
  if (!value) return;
  setBridgeToken(value);
  tokenBox.hidden = true;
  load();
});

if (!bridgeToken()) tokenBox.hidden = false;
load();
