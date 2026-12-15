// Duty hours that the user owns, not the deploy.
//
// The five agents' windows used to live in characters.js, so changing one meant
// a code change and a deploy. This module keeps the defaults from characters.js
// and layers the saved rows from the database on top: whatever is saved wins,
// and a character with no saved row keeps the default. The bridge reads through
// here when it answers "is this character on duty", so a saved change takes
// effect on the next call without a deploy.
//
// A schedule is {days: ['sun'..], from: 'HH:MM', to: 'HH:MM', always: bool}.

import { characters, characterSpec, localClock, roster, dutyFor } from './config.js';

export const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HHMM = /^([01][0-9]|2[0-4]):([0-5][0-9])$/;
const TWENTY_FOUR = { days: WEEK.slice(), from: '00:00', to: '24:00', always: true };

function cleanDay(value) {
  const day = String(value || '').trim().toLowerCase().slice(0, 3);
  return WEEK.includes(day) ? day : '';
}

function cleanTime(value, fallback) {
  const text = String(value || '').trim();
  if (!HHMM.test(text)) return fallback;
  return text === '24:00' ? '24:00' : text.padStart(5, '0');
}

/** What the code ships with, before anyone saved anything. */
export function defaultSchedule(slug, env) {
  const spec = characterSpec(slug, env);
  const schedule = (spec && spec.schedule) || {};
  const days = (schedule.days && schedule.days.length ? schedule.days : WEEK)
    .map(cleanDay)
    .filter(Boolean);
  return {
    days: days.length ? days : WEEK.slice(),
    from: cleanTime(schedule.from, '00:00'),
    to: cleanTime(schedule.to, '24:00'),
    always: false
  };
}

/** One saved row, or a default, made safe to use. */
export function normalizeSchedule(input, fallback) {
  const base = fallback || { days: WEEK.slice(), from: '00:00', to: '24:00', always: false };
  const always = input && (input.always === true || input.always === 'true' || input.always === 1);
  if (always) return { ...TWENTY_FOUR };
  const days = Array.isArray(input && input.days)
    ? input.days.map(cleanDay).filter(Boolean)
    : base.days;
  const unique = WEEK.filter((day) => days.includes(day));
  return {
    days: unique.length ? unique : base.days,
    from: cleanTime(input && input.from, base.from),
    to: cleanTime(input && input.to, base.to),
    always: false
  };
}

export function isAlways(schedule) {
  return Boolean(schedule && schedule.always);
}

function toMinutes(value, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return fallback;
  return Math.min(Number(match[1]) * 60 + Number(match[2]), 1440);
}

/** Is this schedule open right now, in the bridge timezone? */
export function isOnDuty(schedule, now, timezone) {
  const clock = localClock(now, timezone);
  if (!schedule) return false;
  if (schedule.always) return true;
  const from = toMinutes(schedule.from, 0);
  const to = toMinutes(schedule.to, 1440);
  const overnight = to <= from;
  const inWindow = overnight
    ? clock.minutes >= from || clock.minutes < to
    : clock.minutes >= from && clock.minutes < to;
  return schedule.days.includes(clock.weekday) && inWindow;
}

/** A duty state in the same shape the bridge already returns. */
export function dutyState(slug, schedule, env, now) {
  const clock = localClock(now, roster(env).timezone);
  const spec = characterSpec(slug, env);
  return {
    character: slug,
    name: (spec && spec.name) || slug,
    known: Boolean(spec),
    onDuty: isOnDuty(schedule, now, roster(env).timezone),
    window: { days: schedule.days, from: schedule.from, to: schedule.to },
    always: Boolean(schedule.always),
    clock,
    timezone: roster(env).timezone
  };
}

/** Every saved row, keyed by character. Missing rows fall back to characters.js. */
export async function savedSchedules(store) {
  if (!store || typeof store.listSchedules !== 'function') return {};
  try {
    const rows = await store.listSchedules();
    const out = {};
    for (const row of rows || []) out[row.character] = row;
    return out;
  } catch (e) {
    return {}; // a database hiccup must not take the schedule down
  }
}

/** The schedule in force for one character: saved row first, code default second. */
export async function scheduleFor(slug, env, store) {
  const saved = await savedSchedules(store);
  const fallback = defaultSchedule(slug, env);
  if (!saved[slug]) return fallback;
  return normalizeSchedule(saved[slug], fallback);
}

/** Every character's schedule and duty state, for the app and the status page. */
export async function scheduleTable(env, store, now) {
  const saved = await savedSchedules(store);
  return Object.keys(characters(env)).map((slug) => {
    const schedule = normalizeSchedule(saved[slug], defaultSchedule(slug, env));
    return { ...dutyState(slug, schedule, env, now), schedule };
  });
}

/** Save one character's window. Returns the state that is now in force. */
export async function saveSchedule(slug, input, env, store) {
  if (!characterSpec(slug, env)) return { error: 'unknown_character' };
  const schedule = normalizeSchedule(input, defaultSchedule(slug, env));
  if (typeof store.saveSchedule === 'function') {
    await store.saveSchedule({ character: slug, ...schedule, updatedAt: Date.now() });
  }
  return { ...dutyState(slug, schedule, env), schedule };
}

/** A code-default duty state, for callers that have no store. */
export function defaultDutyState(slug, env, now) {
  return dutyFor(slug, env, now);
}
