// Characters, mailboxes, tokens and duty hours — one place the rest reads from.
//
// Nothing here decides anything about a message; it only answers three
// questions the bridge asks: who is this roster id, what is this character's
// mailbox token, and is that character on duty right now in Cairo.

import { CHARACTERS as FILE_CHARACTERS } from './characters.js';

const DEFAULT_TZ = 'Africa/Cairo';

/** The character table: the file, with an env override merged on top. */
export function roster(env) {
  if (env && env.CHARACTERS_JSON) {
    try {
      const patch = JSON.parse(env.CHARACTERS_JSON);
      return {
        timezone: patch.timezone || FILE_CHARACTERS.timezone || DEFAULT_TZ,
        characters: { ...FILE_CHARACTERS.characters, ...(patch.characters || {}) }
      };
    } catch (e) { /* a broken override must not take a route down */ }
  }
  return FILE_CHARACTERS;
}

export function characters(env) {
  return roster(env).characters || {};
}

export function characterSpec(slug, env) {
  return characters(env)[String(slug || '').toLowerCase()] || null;
}

/** Every id the phone app may send, mapped to the character slug. */
export function characterMap(env) {
  const map = {};
  for (const [slug, spec] of Object.entries(characters(env))) {
    map[slug] = slug;
    for (const id of spec.rosterIds || []) map[id] = slug;
  }
  return map;
}

/** {character: token} — one mailbox token per agent, from AGENT_TOKENS. */
export function agentTokens(env) {
  const out = {};
  let raw = (env && env.AGENT_TOKENS) || '';
  if (!raw) return out;
  try {
    const parsed = JSON.parse(raw);
    for (const [character, token] of Object.entries(parsed || {})) {
      if (typeof token === 'string' && token.length >= 12) out[String(character).toLowerCase()] = token;
    }
  } catch (e) { /* an unreadable map means no agent tokens, never a crash */ }
  return out;
}

const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Wall clock in the bridge timezone, without trusting the server's own TZ. */
export function localClock(now, timezone) {
  const tz = timezone || DEFAULT_TZ;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(now || new Date());
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || '';
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute')) || 0;
  return {
    weekday: String(get('weekday')).toLowerCase().slice(0, 3),
    hour, minute,
    minutes: hour * 60 + minute,
    label: String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
  };
}

function toMinutes(value, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  if (!m) return fallback;
  return Math.min(Number(m[1]) * 60 + Number(m[2]), 1440);
}

/**
 * Is this character on duty now? A window whose end is before its start runs
 * overnight, which is how a 24-hour agent is written as 00:00 -> 24:00.
 */
export function dutyFor(slug, env, now) {
  const spec = characterSpec(slug, env);
  const clock = localClock(now, roster(env).timezone);
  if (!spec) return { character: slug, known: false, onDuty: false, clock };
  const schedule = spec.schedule || {};
  const days = (schedule.days && schedule.days.length ? schedule.days : WEEK).map((d) => String(d).toLowerCase().slice(0, 3));
  const from = toMinutes(schedule.from, 0);
  const to = toMinutes(schedule.to, 1440);
  const overnight = to <= from;
  const inWindow = overnight
    ? (clock.minutes >= from || clock.minutes < to)
    : (clock.minutes >= from && clock.minutes < to);
  return {
    character: slug,
    name: spec.name || slug,
    known: true,
    onDuty: days.includes(clock.weekday) && inWindow,
    window: { days, from: schedule.from || '00:00', to: schedule.to || '24:00' },
    clock,
    timezone: roster(env).timezone
  };
}

/** Every character's duty state, for the app, the poller and the monitor. */
export function dutyTable(env, now) {
  return Object.keys(characters(env)).map((slug) => dutyFor(slug, env, now));
}
